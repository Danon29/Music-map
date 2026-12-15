// Package agent gives language models access to the music map: a set of
// tools, an MCP server that exposes them to outside agents, and a chat
// endpoint that runs an agent of its own for the assistant window.
package agent

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"sort"
	"strconv"
	"strings"
	"time"

	"musicmap/internal/store"
)

// The map shows one country for now.
const country = "RU"

// The same floors as the per-capita ranking in the sidebar: without them a
// small town with one famous native would lead the list.
const (
	minRankedArtists = 5
	shortlistSize    = 3
)

const placeMeaning = "Группы привязаны к городу основания, исполнители — к месту рождения; где артист живёт сейчас, в данных нет."

// Action is something the assistant window does in the browser as a result
// of a tool call. Outside agents (MCP) get a link to the same view instead.
type Action struct {
	Kind string `json:"kind"` // "view" or "tour"

	// view: every field is optional; a nil pointer leaves that setting as it is.
	Genre *string     `json:"genre,omitempty"` // "" clears the filter
	Year  *int        `json:"year,omitempty"`  // 0 turns the time machine off
	City  *ActionCity `json:"city,omitempty"`

	// tour
	Cities []store.City `json:"cities,omitempty"`
	Title  string       `json:"title,omitempty"`
	// Dates are the concert days (YYYY-MM-DD), one per city, when the tour has a schedule.
	Dates []string `json:"dates,omitempty"`
}

type ActionCity struct {
	ID   int64   `json:"id"`
	Name string  `json:"name"`
	Lat  float64 `json:"lat"`
	Lon  float64 `json:"lon"`
}

// Result is what a tool gives back: data for the model, and optionally an
// action for the browser and the foreign-agent footnotes its data carries.
type Result struct {
	Data   any
	Action *Action
	// Marked maps the plain name of every artist listed as a foreign agent
	// in Data to the footnote required next to it.
	Marked map[string]string
}

type Tool struct {
	Name string
	// Title is shown to the visitor while the tool runs.
	Title       string
	Description string
	// Schema is the JSON Schema of the arguments.
	Schema map[string]any
	Run    func(ctx context.Context, args json.RawMessage) (Result, error)
}

// Tools is the tool set over one database.
type Tools struct {
	st *store.Store
	// publicURL is the address of the site, for links given to outside agents.
	publicURL string
	list      []Tool
}

func (t *Tools) List() []Tool { return t.list }

func (t *Tools) Find(name string) (Tool, bool) {
	for _, tool := range t.list {
		if tool.Name == name {
			return tool, true
		}
	}
	return Tool{}, false
}

type schema = map[string]any

func object(required []string, props schema) schema {
	s := schema{"type": "object", "properties": props, "additionalProperties": false}
	if len(required) > 0 {
		s["required"] = required
	}
	return s
}

func str(desc string) schema  { return schema{"type": "string", "description": desc} }
func num(desc string) schema  { return schema{"type": "integer", "description": desc} }
func flag(desc string) schema { return schema{"type": "boolean", "description": desc} }

const genreArg = "Жанр: slug из list_genres (rock, metal, punk, pop, hiphop, electronic, jazz, folk, indie, classical, chanson, other) или его русское название."

func NewTools(st *store.Store, publicURL string) *Tools {
	t := &Tools{st: st, publicURL: strings.TrimRight(publicURL, "/")}
	t.list = []Tool{
		{
			Name:        "list_genres",
			Title:       "Смотрю жанры",
			Description: "Жанры карты и число артистов в каждом по России. Вызывай, чтобы узнать допустимые жанры.",
			Schema:      object(nil, schema{}),
			Run:         t.listGenres,
		},
		{
			Name:  "top_cities",
			Title: "Сравниваю города",
			Description: "Города России с наибольшим числом артистов: всего или в одном жанре. " +
				"С per_capita=true — на 100 тысяч жителей (только города от 100 тыс. жителей и от 5 артистов). " +
				"С year — только артисты, начавшие не позже этого года.",
			Schema: object(nil, schema{
				"genre":      str(genreArg),
				"year":       num("Год: учитывать только артистов, начавших не позже него."),
				"per_capita": flag("Ранжировать по числу артистов на 100 тысяч жителей."),
				"limit":      num("Сколько городов вернуть, от 1 до 30. По умолчанию 10."),
			}),
			Run: t.topCities,
		},
		{
			Name:  "city_artists",
			Title: "Ищу артистов города",
			Description: "Артисты одного города, самые известные первыми, со ссылками на музыку и соцсети. " +
				"Для подбора разогрева передавай kind=group. " + placeMeaning,
			Schema: object([]string{"city"}, schema{
				"city":  str("Название города по-русски, например «Казань»."),
				"genre": str(genreArg),
				"kind":  schema{"type": "string", "enum": []string{"group", "person"}, "description": "Только группы или только сольные исполнители."},
				"limit": num("Сколько артистов вернуть, от 1 до 25. По умолчанию 10."),
			}),
			Run: t.cityArtists,
		},
		{
			Name:        "city_portrait",
			Title:       "Составляю портрет города",
			Description: "Жанровый портрет города: сколько артистов в каждом жанре и во сколько раз жанр встречается чаще или реже, чем в среднем по стране.",
			Schema:      object([]string{"city"}, schema{"city": str("Название города по-русски.")}),
			Run:         t.cityPortrait,
		},
		{
			Name:        "search_artists",
			Title:       "Ищу артиста",
			Description: "Поиск артиста или группы по части названия. Возвращает город, жанры и ссылки.",
			Schema:      object([]string{"query"}, schema{"query": str("Часть названия, не короче двух символов.")}),
			Run:         t.searchArtists,
		},
		{
			Name:  "suggest_tour",
			Title: "Строю маршрут",
			Description: "Строит короткий маршрут тура и показывает его на карте. Без cities берёт города, где больше всего артистов жанра. " +
				"Для каждого города возвращает расстояние от предыдущего и до трёх местных групп на разогрев. Расстояния — по прямой.",
			Schema: object(nil, schema{
				"genre":  str(genreArg),
				"stops":  num("Сколько городов, от 2 до 12. По умолчанию 6. Не нужен, если задан cities."),
				"cities": schema{"type": "array", "items": schema{"type": "string"}, "description": "Свой список городов по-русски вместо автоподбора."},
				"start":  str("Город, с которого начать. По умолчанию самый западный."),
				"title":  str("Название тура."),
			}),
			Run: t.suggestTour,
		},
		{
			Name:  "city_venues",
			Title: "Ищу площадки",
			Description: "Площадки для выступлений в городе по данным OpenStreetMap: концертные площадки, клубы, залы, дома культуры, театры — с адресом, сайтом и телефоном, где они указаны. " +
				"Цен аренды и, как правило, вместимости в данных нет: не называй их, если поля capacity нет.",
			Schema: object([]string{"city"}, schema{
				"city":  str("Название города по-русски."),
				"limit": num("Сколько площадок вернуть, от 1 до 25. По умолчанию 10."),
			}),
			Run: t.cityVenues,
		},
		{
			Name:  "schedule_tour",
			Title: "Составляю расписание",
			Description: "Расставляет даты концертов по городам маршрута в заданном порядке и показывает маршрут с датами на карте. " +
				"Между концертами оставляет дни на дорогу: по одному на каждые max_km_per_day километров. " +
				"Порядок городов не меняет: чтобы сначала подобрать порядок, вызови suggest_tour.",
			Schema: object([]string{"cities", "start_date"}, schema{
				"cities":         schema{"type": "array", "items": schema{"type": "string"}, "description": "Города маршрута по-русски, в порядке концертов."},
				"start_date":     str("Дата первого концерта, ГГГГ-ММ-ДД."),
				"end_date":       str("Последний допустимый день тура, ГГГГ-ММ-ДД. Если расписание не укладывается, инструмент скажет об этом."),
				"max_km_per_day": num("Сколько километров можно проехать за день, от 100 до 3000. По умолчанию 700."),
				"weekends_only":  flag("Ставить концерты только на пятницу, субботу и воскресенье."),
				"title":          str("Название тура."),
			}),
			Run: t.scheduleTour,
		},
		{
			Name:  "show_on_map",
			Title: "Показываю на карте",
			Description: "Меняет то, что показывает карта: жанровый фильтр, год «машины времени», открытый город. " +
				"Передавай только то, что нужно изменить.",
			Schema: object(nil, schema{
				"genre":            str(genreArg),
				"clear_genre":      flag("Снять жанровый фильтр."),
				"year":             num("Год «машины времени»: показать сцену на этот год."),
				"time_machine_off": flag("Выключить «машину времени»."),
				"city":             str("Город, который нужно открыть, по-русски."),
			}),
			Run: t.showOnMap,
		},
	}
	return t
}

// ---- helpers ----

func decode(args json.RawMessage, into any) error {
	if len(args) == 0 || string(args) == "null" {
		return nil
	}
	if err := json.Unmarshal(args, into); err != nil {
		return userError("аргументы не разобраны: %v", err)
	}
	return nil
}

// A UserError is the model's or the visitor's mistake: its text goes back to
// the model so it can correct the call. Other errors are ours and are logged.
type UserError struct{ msg string }

func (e *UserError) Error() string { return e.msg }

func userError(format string, a ...any) error { return &UserError{fmt.Sprintf(format, a...)} }

func clamp(v, def, lo, hi int) int {
	if v == 0 {
		return def
	}
	return max(lo, min(hi, v))
}

// genre resolves a slug or a Russian name to the slug; "" stays "".
func (t *Tools) genre(ctx context.Context, name string) (slug, title string, err error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return "", "", nil
	}
	genres, err := t.st.Genres(ctx, country, nil)
	if err != nil {
		return "", "", err
	}
	var slugs []string
	for _, g := range genres {
		if strings.EqualFold(g.Slug, name) || strings.EqualFold(g.Name, name) {
			return g.Slug, g.Name, nil
		}
		slugs = append(slugs, g.Slug)
	}
	return "", "", userError("жанра %q нет. Допустимые: %s", name, strings.Join(slugs, ", "))
}

func (t *Tools) city(ctx context.Context, name string) (store.City, error) {
	name = strings.TrimSpace(name)
	if name == "" {
		return store.City{}, userError("не указан город")
	}
	c, ok, err := t.st.FindCity(ctx, country, name)
	if err != nil {
		return store.City{}, err
	}
	if !ok {
		return store.City{}, userError("города %q нет на карте. Проверь написание по-русски", name)
	}
	return c, nil
}

func (t *Tools) genreNames(ctx context.Context) (map[string]string, error) {
	genres, err := t.st.Genres(ctx, country, nil)
	if err != nil {
		return nil, err
	}
	names := map[string]string{}
	for _, g := range genres {
		names[g.Slug] = g.Name
	}
	return names, nil
}

type artistOut struct {
	// Name carries an asterisk when the artist is listed as a foreign agent.
	Name   string            `json:"name"`
	Kind   string            `json:"kind"`
	City   string            `json:"city,omitempty"`
	Since  *int              `json:"since,omitempty"`
	Genres []string          `json:"genres,omitempty"`
	About  string            `json:"about,omitempty"`
	Links  map[string]string `json:"links,omitempty"`
	// Note is the footnote that must accompany the asterisk.
	Note string `json:"note,omitempty"`
	// Support is set for artists who applied to the map themselves and said
	// they would open for a touring act.
	Support string `json:"support,omitempty"`
	Contact string `json:"contact,omitempty"`
}

const standardNote = "Внесён Минюстом России в реестр иностранных агентов."

func artistView(a store.Artist, city string, genres map[string]string, marked map[string]string) artistOut {
	out := artistOut{Name: a.Name, Kind: "группа", City: city, Since: a.Year, About: a.Description, Contact: a.Contact}
	if a.OpenToSupport {
		out.Support = "готовы играть на разогреве"
	}
	if a.Kind == "person" {
		out.Kind = "исполнитель"
	}
	var slugs []string
	_ = json.Unmarshal(a.Genres, &slugs)
	for _, s := range slugs {
		if n, ok := genres[s]; ok {
			out.Genres = append(out.Genres, n)
		}
	}
	var links []struct{ Kind, URL string }
	_ = json.Unmarshal(a.Links, &links)
	if len(links) > 0 {
		out.Links = map[string]string{}
		for _, l := range links {
			out.Links[l.Kind] = l.URL
		}
	}
	if a.ForeignAgent {
		out.Note = a.LegalNote
		if out.Note == "" {
			out.Note = standardNote
		}
		marked[a.Name] = out.Note
		out.Name += "*"
	}
	return out
}

func (t *Tools) link(q url.Values) string {
	if len(q) == 0 {
		return t.publicURL + "/"
	}
	return t.publicURL + "/?" + q.Encode()
}

func round1(v float64) float64 { return math.Round(v*10) / 10 }

// ---- tools ----

func (t *Tools) listGenres(ctx context.Context, _ json.RawMessage) (Result, error) {
	genres, err := t.st.Genres(ctx, country, nil)
	if err != nil {
		return Result{}, err
	}
	type row struct {
		Slug    string `json:"slug"`
		Name    string `json:"name"`
		Artists int    `json:"artists"`
	}
	out := make([]row, 0, len(genres))
	for _, g := range genres {
		out = append(out, row{g.Slug, g.Name, g.Count})
	}
	return Result{Data: schema{"genres": out, "note": "У одного артиста может быть несколько жанров."}}, nil
}

func (t *Tools) topCities(ctx context.Context, args json.RawMessage) (Result, error) {
	var in struct {
		Genre     string `json:"genre"`
		Year      *int   `json:"year"`
		PerCapita bool   `json:"per_capita"`
		Limit     int    `json:"limit"`
	}
	if err := decode(args, &in); err != nil {
		return Result{}, err
	}
	slug, title, err := t.genre(ctx, in.Genre)
	if err != nil {
		return Result{}, err
	}
	cities, err := t.st.Cities(ctx, country, slug, in.Year)
	if err != nil {
		return Result{}, err
	}
	type row struct {
		Place      int      `json:"place"`
		City       string   `json:"city"`
		Artists    int      `json:"artists"`
		Population *int64   `json:"population,omitempty"`
		Per100k    *float64 `json:"per_100k,omitempty"`
	}
	rows := make([]row, 0, len(cities))
	for _, c := range cities {
		r := row{City: c.Name, Artists: c.ArtistCount, Population: c.Population}
		if c.Population != nil && *c.Population > 0 {
			v := round1(float64(c.ArtistCount) / float64(*c.Population) * 100000)
			r.Per100k = &v
		}
		if in.PerCapita && (c.Population == nil || *c.Population < store.MinPlacePopulation || c.ArtistCount < minRankedArtists) {
			continue
		}
		rows = append(rows, r)
	}
	if in.PerCapita {
		sort.SliceStable(rows, func(i, j int) bool { return *rows[i].Per100k > *rows[j].Per100k })
	}
	if limit := clamp(in.Limit, 10, 1, 30); len(rows) > limit {
		rows = rows[:limit]
	}
	for i := range rows {
		rows[i].Place = i + 1
	}
	out := schema{"cities": rows, "cities_with_artists": len(cities)}
	if title != "" {
		out["genre"] = title
	}
	if in.PerCapita {
		out["rule"] = "В рейтинге только города от 100 тысяч жителей, где артистов не меньше 5."
	}
	return Result{Data: out}, nil
}

func (t *Tools) cityArtists(ctx context.Context, args json.RawMessage) (Result, error) {
	var in struct {
		City  string `json:"city"`
		Genre string `json:"genre"`
		Kind  string `json:"kind"`
		Limit int    `json:"limit"`
	}
	if err := decode(args, &in); err != nil {
		return Result{}, err
	}
	city, err := t.city(ctx, in.City)
	if err != nil {
		return Result{}, err
	}
	slug, title, err := t.genre(ctx, in.Genre)
	if err != nil {
		return Result{}, err
	}
	artists, err := t.st.CityArtists(ctx, city.ID, slug, nil)
	if err != nil {
		return Result{}, err
	}
	names, err := t.genreNames(ctx)
	if err != nil {
		return Result{}, err
	}
	marked := map[string]string{}
	limit := clamp(in.Limit, 10, 1, 25)
	out := []artistOut{}
	matching := 0
	for _, a := range artists {
		if in.Kind != "" && a.Kind != in.Kind {
			continue
		}
		matching++
		if len(out) < limit {
			out = append(out, artistView(a, "", names, marked))
		}
	}
	data := schema{"city": city.Name, "found": matching, "artists": out, "about_places": placeMeaning}
	if title != "" {
		data["genre"] = title
	}
	if matching == 0 {
		if city.ArtistCount == 0 {
			data["note"] = "Информации о музыкантах в этом городе нет."
		} else {
			data["note"] = "Под эти условия в городе никто не подходит. Попробуй без жанра или без kind."
		}
	}
	return Result{Data: data, Marked: marked}, nil
}

func (t *Tools) cityPortrait(ctx context.Context, args json.RawMessage) (Result, error) {
	var in struct {
		City string `json:"city"`
	}
	if err := decode(args, &in); err != nil {
		return Result{}, err
	}
	city, err := t.city(ctx, in.City)
	if err != nil {
		return Result{}, err
	}
	portrait, err := t.st.CityGenres(ctx, city.ID, nil)
	if err != nil {
		return Result{}, err
	}
	type row struct {
		Genre          string   `json:"genre"`
		Artists        int      `json:"artists"`
		SharePercent   float64  `json:"share_percent"`
		CountryPercent float64  `json:"country_share_percent"`
		TimesCountry   *float64 `json:"times_country_average,omitempty"`
	}
	rows := make([]row, 0, len(portrait.Genres))
	for _, g := range portrait.Genres {
		r := row{Genre: g.Name, Artists: g.Count, SharePercent: round1(g.Share * 100), CountryPercent: round1(g.CountryShare * 100)}
		if g.CountryShare > 0 {
			v := round1(g.Share / g.CountryShare)
			r.TimesCountry = &v
		}
		rows = append(rows, r)
	}
	data := schema{"city": city.Name, "artists": portrait.Artists, "population": city.Population, "genres": rows}
	if portrait.Artists < 8 {
		data["caution"] = "Артистов меньше восьми: для сравнения со страной выборка слишком мала."
	}
	return Result{Data: data}, nil
}

func (t *Tools) searchArtists(ctx context.Context, args json.RawMessage) (Result, error) {
	var in struct {
		Query string `json:"query"`
	}
	if err := decode(args, &in); err != nil {
		return Result{}, err
	}
	q := strings.TrimSpace(in.Query)
	if len([]rune(q)) < 2 {
		return Result{}, userError("запрос должен быть не короче двух символов")
	}
	hits, err := t.st.SearchArtists(ctx, country, q)
	if err != nil {
		return Result{}, err
	}
	names, err := t.genreNames(ctx)
	if err != nil {
		return Result{}, err
	}
	marked := map[string]string{}
	out := make([]artistOut, 0, len(hits))
	for _, h := range hits {
		if len(out) == 10 {
			break
		}
		out = append(out, artistView(h.Artist, h.CityName, names, marked))
	}
	return Result{Data: schema{"found": len(hits), "artists": out, "about_places": placeMeaning}, Marked: marked}, nil
}

func (t *Tools) suggestTour(ctx context.Context, args json.RawMessage) (Result, error) {
	var in struct {
		Genre  string   `json:"genre"`
		Stops  int      `json:"stops"`
		Cities []string `json:"cities"`
		Start  string   `json:"start"`
		Title  string   `json:"title"`
	}
	if err := decode(args, &in); err != nil {
		return Result{}, err
	}
	slug, title, err := t.genre(ctx, in.Genre)
	if err != nil {
		return Result{}, err
	}

	var cities []store.City
	if len(in.Cities) > 0 {
		if len(in.Cities) > 12 {
			return Result{}, userError("в маршруте может быть не больше 12 городов")
		}
		seen := map[int64]bool{}
		for _, name := range in.Cities {
			c, err := t.city(ctx, name)
			if err != nil {
				return Result{}, err
			}
			if !seen[c.ID] {
				seen[c.ID] = true
				cities = append(cities, c)
			}
		}
	} else {
		top, err := t.st.Cities(ctx, country, slug, nil)
		if err != nil {
			return Result{}, err
		}
		cities = top[:min(len(top), clamp(in.Stops, 6, 2, 12))]
	}

	start := -1
	if in.Start != "" {
		c, err := t.city(ctx, in.Start)
		if err != nil {
			return Result{}, err
		}
		for i := range cities {
			if cities[i].ID == c.ID {
				start = i
			}
		}
		if start < 0 { // the start city joins the route even if it was not among the picks
			cities = append(cities, c)
			start = len(cities) - 1
		}
	}
	if len(cities) < 2 {
		return Result{}, userError("для маршрута нужно хотя бы два города, а подходящих нашлось %d", len(cities))
	}
	if start < 0 {
		start = westernmost(cities)
	}
	route := shortRoute(cities, start)

	names, err := t.genreNames(ctx)
	if err != nil {
		return Result{}, err
	}
	marked := map[string]string{}
	type stop struct {
		Order  int         `json:"order"`
		City   string      `json:"city"`
		KmPrev *int        `json:"km_from_previous,omitempty"`
		Groups []artistOut `json:"support_groups"`
		Note   string      `json:"note,omitempty"`
	}
	stops := make([]stop, 0, len(route))
	ids := make([]string, 0, len(route))
	for i, c := range route {
		s := stop{Order: i + 1, City: c.Name, Groups: []artistOut{}}
		if i > 0 {
			km := int(math.Round(distanceKm(route[i-1], c)))
			s.KmPrev = &km
		}
		artists, err := t.st.CityArtists(ctx, c.ID, slug, nil)
		if err != nil {
			return Result{}, err
		}
		// Groups that asked to open come first: they are the ones to write to.
		sort.SliceStable(artists, func(a, b int) bool { return artists[a].OpenToSupport && !artists[b].OpenToSupport })
		for _, a := range artists {
			// Only groups: a group is tied to the city it was formed in, a solo
			// artist only to a birthplace.
			if a.Kind == "group" && len(s.Groups) < shortlistSize {
				g := artistView(a, "", names, marked)
				g.About = "" // keep the result short
				s.Groups = append(s.Groups, g)
			}
		}
		if len(s.Groups) == 0 {
			if len(artists) == 0 && slug == "" {
				s.Note = "Информации о музыкантах в этом городе нет."
			} else {
				s.Note = "Подходящих групп в этом городе нет."
			}
		}
		stops = append(stops, s)
		ids = append(ids, strconv.FormatInt(c.ID, 10))
	}

	q := url.Values{"tour": {strings.Join(ids, ",")}}
	action := &Action{Kind: "tour", Cities: route, Title: strings.TrimSpace(in.Title)}
	if slug != "" {
		q.Set("genre", slug)
		action.Genre = &slug
	}
	data := schema{
		"stops":      stops,
		"total_km":   int(math.Round(routeKm(route))),
		"map_link":   strings.ReplaceAll(t.link(q), "%2C", ","),
		"shown":      "Маршрут показан на карте.",
		"about_data": "Расстояния посчитаны по прямой. Группы указаны по городу основания.",
	}
	if title != "" {
		data["genre"] = title
	}
	return Result{Data: data, Action: action, Marked: marked}, nil
}

var venueKinds = map[string]string{
	"music_venue":      "концертная площадка",
	"concert_hall":     "концертный зал",
	"nightclub":        "клуб",
	"events_venue":     "зал для мероприятий",
	"bar":              "бар с живой музыкой",
	"arts_centre":      "арт-центр",
	"community_centre": "дом культуры",
	"theatre":          "театр",
}

func (t *Tools) cityVenues(ctx context.Context, args json.RawMessage) (Result, error) {
	var in struct {
		City  string `json:"city"`
		Limit int    `json:"limit"`
	}
	if err := decode(args, &in); err != nil {
		return Result{}, err
	}
	city, err := t.city(ctx, in.City)
	if err != nil {
		return Result{}, err
	}
	found, err := t.st.CityVenues(ctx, city.ID)
	if err != nil {
		return Result{}, err
	}
	if !found.Loaded {
		return Result{Data: schema{"city": city.Name, "venues": []any{}, "note": "Площадки для этого города не загружены: они есть только для городов от 100 тысяч жителей."}}, nil
	}
	type row struct {
		Name     string `json:"name"`
		Kind     string `json:"kind"`
		Address  string `json:"address,omitempty"`
		Website  string `json:"website,omitempty"`
		Phone    string `json:"phone,omitempty"`
		Capacity *int   `json:"capacity,omitempty"`
	}
	limit := clamp(in.Limit, 10, 1, 25)
	rows := make([]row, 0, limit)
	for _, v := range found.Venues {
		if len(rows) == limit {
			break
		}
		kind := venueKinds[v.Kind]
		if kind == "" {
			kind = v.Kind
		}
		rows = append(rows, row{v.Name, kind, v.Address, v.Website, v.Phone, v.Capacity})
	}
	return Result{Data: schema{
		"city":   city.Name,
		"found":  len(found.Venues),
		"venues": rows,
		"source": "OpenStreetMap. Данные вносят добровольцы: список может быть неполным, а часть мест — не концертными площадками. Цены и условия уточняйте у площадки.",
	}}, nil
}

var weekdays = [...]string{"воскресенье", "понедельник", "вторник", "среда", "четверг", "пятница", "суббота"}

// planParam packs the tour's title and dates the way the site reads them
// from a link: base64 (URL alphabet, no padding) of a JSON object.
func planParam(title string, cities []store.City, dates []string) string {
	plans := map[string]schema{}
	for i, c := range cities {
		plans[strconv.FormatInt(c.ID, 10)] = schema{"date": dates[i], "venue": "", "note": "", "groupId": nil, "status": ""}
	}
	raw, _ := json.Marshal(schema{"title": title, "plans": plans})
	return base64.RawURLEncoding.EncodeToString(raw)
}

func (t *Tools) scheduleTour(ctx context.Context, args json.RawMessage) (Result, error) {
	var in struct {
		Cities       []string `json:"cities"`
		StartDate    string   `json:"start_date"`
		EndDate      string   `json:"end_date"`
		MaxKmPerDay  int      `json:"max_km_per_day"`
		WeekendsOnly bool     `json:"weekends_only"`
		Title        string   `json:"title"`
	}
	if err := decode(args, &in); err != nil {
		return Result{}, err
	}
	if len(in.Cities) < 2 || len(in.Cities) > 12 {
		return Result{}, userError("в расписании должно быть от 2 до 12 городов, а передано %d", len(in.Cities))
	}
	const layout = "2006-01-02"
	day, err := time.Parse(layout, in.StartDate)
	if err != nil {
		return Result{}, userError("start_date должна быть в виде ГГГГ-ММ-ДД, например 2027-03-12")
	}
	var deadline time.Time
	if in.EndDate != "" {
		if deadline, err = time.Parse(layout, in.EndDate); err != nil {
			return Result{}, userError("end_date должна быть в виде ГГГГ-ММ-ДД")
		}
		if deadline.Before(day) {
			return Result{}, userError("end_date раньше, чем start_date")
		}
	}
	perDay := clamp(in.MaxKmPerDay, 700, 100, 3000)

	var route []store.City
	seen := map[int64]bool{}
	for _, name := range in.Cities {
		c, err := t.city(ctx, name)
		if err != nil {
			return Result{}, err
		}
		if seen[c.ID] {
			return Result{}, userError("город %s указан дважды", c.Name)
		}
		seen[c.ID] = true
		route = append(route, c)
	}

	isConcertDay := func(d time.Time) bool {
		wd := d.Weekday()
		return !in.WeekendsOnly || wd == time.Friday || wd == time.Saturday || wd == time.Sunday
	}
	type stop struct {
		Order      int    `json:"order"`
		City       string `json:"city"`
		Date       string `json:"date"`
		Weekday    string `json:"weekday"`
		KmPrev     *int   `json:"km_from_previous,omitempty"`
		TravelDays *int   `json:"days_on_the_road,omitempty"`
	}
	stops := make([]stop, 0, len(route))
	dates := make([]string, 0, len(route))
	ids := make([]string, 0, len(route))
	for i, c := range route {
		s := stop{Order: i + 1, City: c.Name}
		if i > 0 {
			km := distanceKm(route[i-1], c)
			// At least a day between two concerts, more for a long leg.
			travel := max(1, int(math.Ceil(km/float64(perDay))))
			day = day.AddDate(0, 0, travel)
			rounded := int(math.Round(km))
			s.KmPrev, s.TravelDays = &rounded, &travel
		}
		for !isConcertDay(day) {
			day = day.AddDate(0, 0, 1)
		}
		s.Date, s.Weekday = day.Format(layout), weekdays[day.Weekday()]
		stops = append(stops, s)
		dates = append(dates, s.Date)
		ids = append(ids, strconv.FormatInt(c.ID, 10))
	}

	title := strings.TrimSpace(in.Title)
	q := "tour=" + strings.Join(ids, ",") + "&plan=" + planParam(title, route, dates)
	first, _ := time.Parse(layout, dates[0])
	data := schema{
		"stops":       stops,
		"first_date":  dates[0],
		"last_date":   dates[len(dates)-1],
		"days_total":  int(day.Sub(first).Hours()/24) + 1,
		"map_link":    t.publicURL + "/?" + q,
		"shown":       "Маршрут с датами показан на карте, даты записаны в план тура.",
		"assumptions": fmt.Sprintf("Расстояния посчитаны по прямой; на дорогу отведён день на каждые %d км, но не меньше дня между концертами.", perDay),
	}
	if !deadline.IsZero() {
		fits := !day.After(deadline)
		data["fits_end_date"] = fits
		if !fits {
			over := int(day.Sub(deadline).Hours() / 24)
			data["problem"] = fmt.Sprintf("Расписание выходит за %s на %d дн. Варианты: убрать город, увеличить max_km_per_day или сдвинуть сроки.", in.EndDate, over)
		}
	}
	return Result{Data: data, Action: &Action{Kind: "tour", Cities: route, Title: title, Dates: dates}}, nil
}

func (t *Tools) showOnMap(ctx context.Context, args json.RawMessage) (Result, error) {
	var in struct {
		Genre          string `json:"genre"`
		ClearGenre     bool   `json:"clear_genre"`
		Year           *int   `json:"year"`
		TimeMachineOff bool   `json:"time_machine_off"`
		City           string `json:"city"`
	}
	if err := decode(args, &in); err != nil {
		return Result{}, err
	}
	action := &Action{Kind: "view"}
	q := url.Values{}
	var shown []string

	slug, title, err := t.genre(ctx, in.Genre)
	if err != nil {
		return Result{}, err
	}
	switch {
	case slug != "":
		action.Genre = &slug
		q.Set("genre", slug)
		shown = append(shown, "жанр «"+title+"»")
	case in.ClearGenre:
		empty := ""
		action.Genre = &empty
		shown = append(shown, "все жанры")
	}

	switch {
	case in.Year != nil && *in.Year > 0:
		years, err := t.st.Years(ctx, country, "")
		if err != nil {
			return Result{}, err
		}
		if years.Min == nil || years.Max == nil {
			return Result{}, userError("в данных нет годов, «машина времени» не работает")
		}
		year := max(*years.Min, min(*years.Max, *in.Year))
		action.Year = &year
		q.Set("year", strconv.Itoa(year))
		shown = append(shown, strconv.Itoa(year)+" год")
	case in.TimeMachineOff:
		zero := 0
		action.Year = &zero
		shown = append(shown, "все годы")
	}

	if in.City != "" {
		c, err := t.city(ctx, in.City)
		if err != nil {
			return Result{}, err
		}
		action.City = &ActionCity{c.ID, c.Name, c.Lat, c.Lon}
		q.Set("city", strconv.FormatInt(c.ID, 10))
		shown = append(shown, "город "+c.Name)
	}
	if len(shown) == 0 {
		return Result{}, userError("не указано, что показать: передай genre, year или city")
	}
	return Result{
		Data:   schema{"shown": "На карте: " + strings.Join(shown, ", ") + ".", "map_link": t.link(q)},
		Action: action,
	}, nil
}
