// Command seed fills the database with artists from Wikidata and from
// seed/manual.json. It is safe to run again: rows are matched by Wikidata id.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"musicmap/internal/osm"
	"musicmap/internal/store"
	"musicmap/seed"
)

// Wikidata ids of the supported countries.
var countryQID = map[string]string{
	"RU": "Q159",
	"UZ": "Q265",
}

// Wikidata cuts a query off after 60 s, so the import is done in steps: first
// only the ids of the artists with their city, then names, genres and links
// for 200 ids at a time.

// Active music groups formed in a city of the country.
const groupsQuery = `SELECT DISTINCT ?artist ?city ?coord WHERE {
  ?artist wdt:P31/wdt:P279* wd:Q2088357 ;
          wdt:P740 ?city .
  ?city wdt:P17 wd:%[1]s ; wdt:P625 ?coord .
  FILTER NOT EXISTS { ?artist wdt:P576 [] }
}`

// Living musicians of one occupation, citizens of the country born in one of
// its cities since 1950, with a known genre.
const personsQuery = `SELECT DISTINCT ?artist ?city ?coord WHERE {
  ?artist wdt:P106 wd:%[2]s ;
          wdt:P27 wd:%[1]s ;
          wdt:P136 ?genre ;
          wdt:P19 ?city ;
          wdt:P569 ?born .
  ?city wdt:P17 wd:%[1]s ; wdt:P625 ?coord .
  FILTER(YEAR(?born) >= 1950)
  FILTER NOT EXISTS { ?artist wdt:P570 [] }
}`

// Singer, musician, rapper, singer-songwriter, DJ, guitarist.
var occupations = []string{"Q177220", "Q639669", "Q2252262", "Q488205", "Q130857", "Q855091"}

// Which of the places are settlements. Wikidata also gives regions, islands
// and whole countries as a place of birth or formation; those are dropped.
const settlementsQuery = `SELECT ?item WHERE {
  VALUES ?item { %s }
  FILTER EXISTS { ?item wdt:P31/wdt:P279* wd:Q486972 }
}`

// Cities and towns of the country with at least 100 000 residents. They are
// imported even with no artists, so a tour can be routed through them.
const bigCitiesQuery = `SELECT ?city ?cityLabel ?coord (MAX(?pop) AS ?population) WHERE {
  ?city wdt:P31/wdt:P279* wd:Q7930989 ;
        wdt:P17 wd:%s ;
        wdt:P1082 ?pop ;
        wdt:P625 ?coord .
  FILTER(?pop >= 100000)
  SERVICE wikibase:label { bd:serviceParam wikibase:language "ru,en". }
}
GROUP BY ?city ?cityLabel ?coord`

// When an artist started: a group's founding date, or the start of a
// person's work period. Birth dates are deliberately not used: a year of
// birth says nothing about when the music began.
const yearsQuery = `SELECT ?item ?inception ?workStart WHERE {
  VALUES ?item { %s }
  OPTIONAL { ?item wdt:P571 ?inception }
  OPTIONAL { ?item wdt:P2031 ?workStart }
}`

// Every population figure of a place with its date, so the latest can be taken.
const populationQuery = `SELECT ?item ?population ?date WHERE {
  VALUES ?item { %s }
  ?item p:P1082 ?statement .
  ?statement ps:P1082 ?population .
  OPTIONAL { ?statement pq:P585 ?date }
}`

const labelsQuery = `SELECT ?item ?itemLabel ?itemDescription ?links ?image WHERE {
  VALUES ?item { %s }
  OPTIONAL { ?item wikibase:sitelinks ?links }
  OPTIONAL { ?item wdt:P18 ?image }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "ru,en". }
}`

const genresQuery = `SELECT ?item ?genreLabel WHERE {
  VALUES ?item { %s }
  ?item wdt:P136 ?genre .
  ?genre rdfs:label ?genreLabel . FILTER(LANG(?genreLabel) = "en")
}`

const linksQuery = `SELECT ?item ?spotify ?youtube ?vk ?instagram ?yandex ?bandcamp ?telegram ?site WHERE {
  VALUES ?item { %s }
  OPTIONAL { ?item wdt:P1902 ?spotify }
  OPTIONAL { ?item wdt:P2397 ?youtube }
  OPTIONAL { ?item wdt:P3185 ?vk }
  OPTIONAL { ?item wdt:P2003 ?instagram }
  OPTIONAL { ?item wdt:P1553 ?yandex }
  OPTIONAL { ?item wdt:P3283 ?bandcamp }
  OPTIONAL { ?item wdt:P3789 ?telegram }
  OPTIONAL { ?item wdt:P856 ?site }
}`

// SPARQL variable name -> URL format for the identifier it holds.
var linkFormats = map[string]string{
	"spotify":   "https://open.spotify.com/artist/%s",
	"youtube":   "https://www.youtube.com/channel/%s",
	"vk":        "https://vk.com/%s",
	"instagram": "https://www.instagram.com/%s",
	"yandex":    "https://music.yandex.ru/artist/%s",
	"bandcamp":  "https://%s.bandcamp.com",
	"telegram":  "https://t.me/%s",
	"site":      "%s",
}

type artist struct {
	qid, name, desc, kind string
	cityQID, cityName     string
	lat, lon              float64
	popularity            int
	year                  int   // 0 when unknown
	cityPopulation        int64 // 0 when unknown
	image                 string
	rawGenres             map[string]bool
	links                 map[string]string
}

func main() {
	countries := flag.String("countries", "RU,UZ", "comma-separated country codes to import")
	reset := flag.Bool("reset", false, "delete all cities and artists before importing")
	venuesOnly := flag.Bool("venues-only", false, "only load concert venues from OpenStreetMap for the big cities")
	citiesOnly := flag.Bool("cities-only", false, "only import the big cities of each country, without touching artists")
	legalOnly := flag.Bool("legal-only", false, "only apply seed/legal.json to the artists already in the database")
	flag.Parse()

	ctx := context.Background()
	dbURL := os.Getenv("DATABASE_URL")
	if dbURL == "" {
		dbURL = store.DefaultURL
	}
	st, err := store.Open(ctx, dbURL)
	if err != nil {
		log.Fatal(err)
	}
	defer st.Close()

	if *legalOnly {
		if err := applyLegal(ctx, st); err != nil {
			log.Fatalf("legal: %v", err)
		}
		return
	}

	if *venuesOnly {
		for _, code := range strings.Split(*countries, ",") {
			if err := importVenues(ctx, st, strings.ToUpper(strings.TrimSpace(code))); err != nil {
				log.Fatalf("venues: %v", err)
			}
		}
		return
	}
	if *citiesOnly {
		for _, code := range strings.Split(*countries, ",") {
			if err := importBigCities(ctx, st, strings.ToUpper(strings.TrimSpace(code))); err != nil {
				log.Fatalf("big cities: %v", err)
			}
		}
		return
	}

	genres, err := seed.Genres()
	if err != nil {
		log.Fatalf("genres.json: %v", err)
	}
	genreID, err := upsertGenres(ctx, st, genres)
	if err != nil {
		log.Fatalf("genres: %v", err)
	}

	type batch struct {
		country, kind string
		artists       []*artist
	}
	var batches []batch
	for _, code := range strings.Split(*countries, ",") {
		code = strings.ToUpper(strings.TrimSpace(code))
		qid, ok := countryQID[code]
		if !ok {
			log.Fatalf("unknown country %q", code)
		}
		personQueries := make([]string, len(occupations))
		for i, occ := range occupations {
			personQueries[i] = fmt.Sprintf(personsQuery, qid, occ)
		}
		for _, q := range []struct {
			kind    string
			queries []string
		}{
			{"group", []string{fmt.Sprintf(groupsQuery, qid)}},
			{"person", personQueries},
		} {
			log.Printf("%s: fetching %ss from Wikidata...", code, q.kind)
			artists, err := fetch(ctx, q.kind, q.queries)
			if err != nil {
				log.Fatalf("%s %s: %v", code, q.kind, err)
			}
			log.Printf("%s: fetched %d %ss", code, len(artists), q.kind)
			batches = append(batches, batch{code, q.kind, artists})
		}
	}

	// Old rows are deleted only now, when all the new data is in memory.
	if *reset {
		if _, err := st.Pool.Exec(ctx, `TRUNCATE artist_links, artist_genres, artists, cities RESTART IDENTITY`); err != nil {
			log.Fatalf("reset: %v", err)
		}
		log.Print("reset: deleted all cities and artists")
	}
	for _, b := range batches {
		if err := save(ctx, st, b.country, b.artists, genres, genreID); err != nil {
			log.Fatalf("%s %s: save: %v", b.country, b.kind, err)
		}
	}

	for _, b := range batches {
		if b.kind == "group" { // once per country
			if err := importBigCities(ctx, st, b.country); err != nil {
				log.Fatalf("big cities: %v", err)
			}
		}
	}

	manual, err := seed.Manual()
	if err != nil {
		log.Fatalf("manual.json: %v", err)
	}
	if err := saveManual(ctx, st, manual, genreID); err != nil {
		log.Fatalf("manual: %v", err)
	}
	log.Printf("manual: saved %d artists", len(manual))

	if err := applyLegal(ctx, st); err != nil {
		log.Fatalf("legal: %v", err)
	}

	rows, err := st.Pool.Query(ctx, `
		SELECT c.country_code, count(DISTINCT c.id), count(a.id)
		FROM cities c JOIN artists a ON a.city_id = c.id
		GROUP BY c.country_code ORDER BY 1`)
	if err != nil {
		log.Fatal(err)
	}
	defer rows.Close()
	for rows.Next() {
		var code string
		var cities, artists int
		if err := rows.Scan(&code, &cities, &artists); err != nil {
			log.Fatal(err)
		}
		log.Printf("total %s: %d cities, %d artists", code, cities, artists)
	}
}

// importBigCities adds the country's big cities that are not in the database
// yet and sets the population of those that are.
func importBigCities(ctx context.Context, st *store.Store, country string) error {
	qid, ok := countryQID[country]
	if !ok {
		return fmt.Errorf("unknown country %q", country)
	}
	rows, err := query(ctx, fmt.Sprintf(bigCitiesQuery, qid))
	if err != nil {
		return err
	}
	tx, err := st.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	seen := map[string]bool{}
	for _, b := range rows {
		cityQID, name := lastSegment(b["city"].Value), b["cityLabel"].Value
		lon, lat, ok := parsePoint(b["coord"].Value)
		population, convErr := strconv.ParseFloat(b["population"].Value, 64)
		// A city with two coordinates comes twice: the first row is enough.
		if seen[cityQID] || !ok || convErr != nil || name == "" || qidOnly.MatchString(name) {
			continue
		}
		seen[cityQID] = true
		// A city already imported with artists keeps its name and place.
		_, err := tx.Exec(ctx, `
			INSERT INTO cities (country_code, name, lat, lon, wikidata_id, population) VALUES ($1, $2, $3, $4, $5, $6)
			ON CONFLICT (wikidata_id) DO UPDATE SET population = EXCLUDED.population`,
			country, name, lat, lon, cityQID, int64(population))
		if err != nil {
			return fmt.Errorf("city %s: %w", name, err)
		}
	}
	log.Printf("%s: %d big cities", country, len(seen))
	return tx.Commit(ctx)
}

// How many venues are kept per city. Moscow has hundreds of theatres and
// community centres; the list is for choosing a stage, not a directory.
const venuesPerCity = 60

// importVenues loads concert venues from OpenStreetMap for the big cities of
// a country, a few cities per request. A batch that fails is reported and
// skipped: its cities stay "not loaded" and a later run picks them up.
func importVenues(ctx context.Context, st *store.Store, country string) error {
	rows, err := st.Pool.Query(ctx, `
		SELECT id, name, lat, lon, population FROM cities
		WHERE country_code = $1 AND population >= $2 AND venues_loaded_at IS NULL
		ORDER BY population DESC`, country, store.MinPlacePopulation)
	if err != nil {
		return err
	}
	type city struct {
		osm.Place
		name string
	}
	var cities []city
	for rows.Next() {
		var c city
		var population int64
		if err := rows.Scan(&c.ID, &c.name, &c.Lat, &c.Lon, &population); err != nil {
			return err
		}
		// A bigger city spreads further from its centre.
		switch {
		case population >= 1_000_000:
			c.RadiusM = 15000
		case population >= 300_000:
			c.RadiusM = 10000
		default:
			c.RadiusM = 7000
		}
		cities = append(cities, c)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	log.Printf("%s: venues to load for %d cities", country, len(cities))

	priority := map[string]int{}
	for i, k := range osm.Kinds {
		priority[k] = i
	}
	const batchSize = 6
	failed := 0
	for i := 0; i < len(cities); i += batchSize {
		batch := cities[i:min(i+batchSize, len(cities))]
		places := make([]osm.Place, len(batch))
		ids := make([]int64, len(batch))
		for j, c := range batch {
			places[j], ids[j] = c.Place, c.ID
		}
		venues, err := osm.Fetch(ctx, places)
		if err != nil {
			failed += len(batch)
			log.Printf("venues: batch from %s skipped: %.200v", batch[0].name, err)
			time.Sleep(10 * time.Second)
			continue
		}
		// The best kinds first, then bigger halls, so the cut keeps the useful ones.
		sort.SliceStable(venues, func(a, b int) bool {
			if priority[venues[a].Kind] != priority[venues[b].Kind] {
				return priority[venues[a].Kind] < priority[venues[b].Kind]
			}
			return venues[a].Capacity > venues[b].Capacity
		})
		tx, err := st.Pool.Begin(ctx)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM venues WHERE city_id = ANY($1)`, ids); err != nil {
			tx.Rollback(ctx)
			return err
		}
		kept := map[int64]int{}
		for _, v := range venues {
			if kept[v.PlaceID] >= venuesPerCity {
				continue
			}
			tag, err := tx.Exec(ctx, `
				INSERT INTO venues (city_id, osm_id, name, kind, address, website, phone, capacity, lat, lon)
				VALUES ($1, $2, $3, $4, NULLIF($5, ''), NULLIF($6, ''), NULLIF($7, ''), NULLIF($8, 0), $9, $10)
				ON CONFLICT (osm_id) DO NOTHING`,
				v.PlaceID, v.OSMID, v.Name, v.Kind, v.Address, v.Website, v.Phone, v.Capacity, v.Lat, v.Lon)
			if err != nil {
				tx.Rollback(ctx)
				return fmt.Errorf("venue %s: %w", v.Name, err)
			}
			kept[v.PlaceID] += int(tag.RowsAffected())
		}
		if _, err := tx.Exec(ctx, `UPDATE cities SET venues_loaded_at = now() WHERE id = ANY($1)`, ids); err != nil {
			tx.Rollback(ctx)
			return err
		}
		if err := tx.Commit(ctx); err != nil {
			return err
		}
		log.Printf("venues: %d/%d cities, last batch from %s: %d found", min(i+batchSize, len(cities)), len(cities), batch[0].name, len(venues))
		time.Sleep(3 * time.Second) // be polite to the public server
	}
	if failed > 0 {
		log.Printf("venues: %d cities not loaded; run again to retry them", failed)
	}
	return nil
}

// applyLegal sets the statuses from seed/legal.json: hidden artists stop
// being shown, foreign agents get their mark. Statuses set earlier are
// cleared first, so removing a name from the file removes its status.
func applyLegal(ctx context.Context, st *store.Store) error {
	list, err := seed.LegalList()
	if err != nil {
		return fmt.Errorf("legal.json: %w", err)
	}
	tx, err := st.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	if _, err := tx.Exec(ctx, `UPDATE artists SET status = 'published' WHERE status = 'hidden'`); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE artists SET foreign_agent = false, legal_note = NULL WHERE foreign_agent`); err != nil {
		return err
	}
	for _, h := range list.Hidden {
		tag, err := tx.Exec(ctx, `UPDATE artists SET status = 'hidden' WHERE lower(name) = lower($1)`, h.Name)
		if err != nil {
			return err
		}
		log.Printf("legal: hidden %q: %d artists", h.Name, tag.RowsAffected())
	}
	for _, a := range list.ForeignAgents {
		tag, err := tx.Exec(ctx, `UPDATE artists SET foreign_agent = true, legal_note = NULLIF($2, '') WHERE lower(name) = lower($1)`, a.Name, a.Note)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			log.Printf("legal: foreign agent %q is not in the database", a.Name)
		}
	}
	log.Printf("legal: %d hidden, %d foreign agents in the list", len(list.Hidden), len(list.ForeignAgents))
	return tx.Commit(ctx)
}

func upsertGenres(ctx context.Context, st *store.Store, genres []seed.Genre) (map[string]int, error) {
	ids := map[string]int{}
	for i, g := range genres {
		var id int
		err := st.Pool.QueryRow(ctx, `
			INSERT INTO genres (slug, name, color, sort) VALUES ($1, $2, $3, $4)
			ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, color = EXCLUDED.color, sort = EXCLUDED.sort
			RETURNING id`, g.Slug, g.Name, g.Color, i).Scan(&id)
		if err != nil {
			return nil, err
		}
		ids[g.Slug] = id
	}
	return ids, nil
}

var (
	qidOnly     = regexp.MustCompile(`^Q\d+$`)
	trailingPar = regexp.MustCompile(`\s*\([^)]*\)$`)
	pointRe     = regexp.MustCompile(`^Point\(([-0-9.eE]+) ([-0-9.eE]+)\)$`)
)

type binding = map[string]struct {
	Value string `json:"value"`
}

func query(ctx context.Context, q string) ([]binding, error) {
	body, err := sparql(ctx, q)
	if err != nil {
		return nil, err
	}
	var res struct {
		Results struct {
			Bindings []binding `json:"bindings"`
		} `json:"results"`
	}
	if err := json.Unmarshal(body, &res); err != nil {
		return nil, fmt.Errorf("decode: %w", err)
	}
	return res.Results.Bindings, nil
}

// fetch runs the id queries, then reads names, genres and links of the
// artists found and returns one record per artist.
func fetch(ctx context.Context, kind string, idQueries []string) ([]*artist, error) {
	byQID := map[string]*artist{}
	var order []string
	cityName := map[string]string{}
	for _, q := range idQueries {
		rows, err := query(ctx, q)
		if err != nil {
			return nil, fmt.Errorf("ids: %w", err)
		}
		for _, b := range rows {
			qid := lastSegment(b["artist"].Value)
			lon, lat, ok := parsePoint(b["coord"].Value)
			if byQID[qid] != nil || !ok {
				continue // a second birthplace or coordinate: keep the first row
			}
			a := &artist{
				qid: qid, kind: kind, cityQID: lastSegment(b["city"].Value), lat: lat, lon: lon,
				rawGenres: map[string]bool{}, links: map[string]string{},
			}
			byQID[qid] = a
			order = append(order, qid)
			cityName[a.cityQID] = ""
		}
	}

	cityQIDs := make([]string, 0, len(cityName))
	for qid := range cityName {
		cityQIDs = append(cityQIDs, qid)
	}
	sort.Strings(cityQIDs)
	settlement := map[string]bool{}
	err := inBatches(ctx, settlementsQuery, cityQIDs, func(b binding) {
		settlement[lastSegment(b["item"].Value)] = true
	})
	if err != nil {
		return nil, fmt.Errorf("settlements: %w", err)
	}
	kept := order[:0]
	for _, qid := range order {
		if settlement[byQID[qid].cityQID] {
			kept = append(kept, qid)
		}
	}
	order = kept
	cityQIDs = cityQIDs[:0]
	for qid := range settlement {
		cityQIDs = append(cityQIDs, qid)
	}
	sort.Strings(cityQIDs)

	err = inBatches(ctx, labelsQuery, cityQIDs, func(b binding) {
		cityName[lastSegment(b["item"].Value)] = b["itemLabel"].Value
	})
	if err != nil {
		return nil, fmt.Errorf("city names: %w", err)
	}

	err = inBatches(ctx, labelsQuery, order, func(b binding) {
		a := byQID[lastSegment(b["item"].Value)]
		if a.name != "" {
			return // a second image: keep the first row
		}
		a.name = trailingPar.ReplaceAllString(b["itemLabel"].Value, "")
		if kind == "person" {
			a.name = personName(a.name)
		}
		a.desc = b["itemDescription"].Value
		a.popularity, _ = strconv.Atoi(b["links"].Value)
		if img := b["image"].Value; img != "" && a.image == "" {
			a.image = strings.Replace(img, "http://", "https://", 1) + "?width=300"
		}
	})
	if err != nil {
		return nil, fmt.Errorf("names: %w", err)
	}

	err = inBatches(ctx, yearsQuery, order, func(b binding) {
		a := byQID[lastSegment(b["item"].Value)]
		// The earliest date wins when Wikidata has several.
		for _, field := range []string{"inception", "workStart"} {
			if y := yearOf(b[field].Value); y != 0 && (a.year == 0 || y < a.year) {
				a.year = y
			}
		}
	})
	if err != nil {
		return nil, fmt.Errorf("years: %w", err)
	}

	type figure struct {
		date  string
		value int64
	}
	population := map[string]figure{}
	err = inBatches(ctx, populationQuery, cityQIDs, func(b binding) {
		value, convErr := strconv.ParseFloat(b["population"].Value, 64)
		if convErr != nil || value <= 0 {
			return
		}
		qid, date := lastSegment(b["item"].Value), b["date"].Value
		// ISO dates compare as text; an undated figure loses to any dated one.
		if old, ok := population[qid]; !ok || date > old.date {
			population[qid] = figure{date, int64(value)}
		}
	})
	if err != nil {
		return nil, fmt.Errorf("population: %w", err)
	}

	err = inBatches(ctx, genresQuery, order, func(b binding) {
		byQID[lastSegment(b["item"].Value)].rawGenres[b["genreLabel"].Value] = true
	})
	if err != nil {
		return nil, fmt.Errorf("genres: %w", err)
	}

	err = inBatches(ctx, linksQuery, order, func(b binding) {
		a := byQID[lastSegment(b["item"].Value)]
		for kind, format := range linkFormats {
			if v := b[kind].Value; v != "" && a.links[kind] == "" {
				a.links[kind] = fmt.Sprintf(format, v)
			}
		}
	})
	if err != nil {
		return nil, fmt.Errorf("links: %w", err)
	}

	out := make([]*artist, 0, len(order))
	for _, qid := range order {
		a := byQID[qid]
		a.cityName = cityName[a.cityQID]
		a.cityPopulation = population[a.cityQID].value
		// No label in Russian or English: the label service returns the id.
		if a.name == "" || qidOnly.MatchString(a.name) || a.cityName == "" || qidOnly.MatchString(a.cityName) {
			continue
		}
		out = append(out, a)
	}
	return out, nil
}

// personName turns the Russian Wikipedia form "Фамилия, Имя Отчество" into
// "Имя Фамилия". Other names are returned as they are.
func personName(label string) string {
	surname, rest, ok := strings.Cut(label, ", ")
	if !ok || strings.Contains(rest, ",") {
		return label
	}
	first, _, _ := strings.Cut(rest, " ")
	return first + " " + surname
}

// inBatches runs a query with a VALUES placeholder for 200 ids at a time.
func inBatches(ctx context.Context, queryFormat string, qids []string, each func(binding)) error {
	const size = 200
	for i := 0; i < len(qids); i += size {
		batch := qids[i:min(i+size, len(qids))]
		rows, err := query(ctx, fmt.Sprintf(queryFormat, "wd:"+strings.Join(batch, " wd:")))
		if err != nil {
			return err
		}
		for _, b := range rows {
			each(b)
		}
		time.Sleep(500 * time.Millisecond)
	}
	return nil
}

func sparql(ctx context.Context, query string) ([]byte, error) {
	client := &http.Client{Timeout: 3 * time.Minute}
	var lastErr error
	for attempt := 1; attempt <= 5; attempt++ {
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://query.wikidata.org/sparql",
			strings.NewReader(url.Values{"query": {query}}.Encode()))
		if err != nil {
			return nil, err
		}
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		req.Header.Set("Accept", "application/sparql-results+json")
		req.Header.Set("User-Agent", "music-map-seed/0.1")

		resp, err := client.Do(req)
		if err == nil {
			body, readErr := io.ReadAll(resp.Body)
			resp.Body.Close()
			switch {
			case readErr != nil:
				err = readErr
			case resp.StatusCode != http.StatusOK:
				err = fmt.Errorf("wikidata: status %d: %.200s", resp.StatusCode, body)
			case !json.Valid(body):
				// A timeout comes back as HTTP 200 with a cut-off body.
				err = fmt.Errorf("wikidata: incomplete response (query timed out)")
			default:
				return body, nil
			}
		}
		lastErr = err
		wait := time.Duration(attempt) * 5 * time.Second
		if resp != nil {
			// Too many requests: Wikidata says how long to stay away.
			if s, convErr := strconv.Atoi(resp.Header.Get("Retry-After")); convErr == nil && s > 0 && s <= 300 {
				wait = time.Duration(s+1) * time.Second
			}
		}
		log.Printf("attempt %d failed, next in %s: %.160v", attempt, wait, err)
		time.Sleep(wait)
	}
	return nil, lastErr
}

// yearOf reads the year from a Wikidata date such as "1985-01-01T00:00:00Z".
// It returns 0 for an empty, malformed or implausible value.
func yearOf(date string) int {
	if len(date) < 4 {
		return 0
	}
	y, err := strconv.Atoi(date[:4])
	if err != nil || y < 1900 || y > time.Now().Year() {
		return 0
	}
	return y
}

func parsePoint(s string) (lon, lat float64, ok bool) {
	m := pointRe.FindStringSubmatch(s)
	if m == nil {
		return 0, 0, false
	}
	lon, err1 := strconv.ParseFloat(m[1], 64)
	lat, err2 := strconv.ParseFloat(m[2], 64)
	return lon, lat, err1 == nil && err2 == nil
}

func lastSegment(uri string) string {
	return uri[strings.LastIndex(uri, "/")+1:]
}

func save(ctx context.Context, st *store.Store, country string, artists []*artist, genres []seed.Genre, genreID map[string]int) error {
	tx, err := st.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	cityID := map[string]int64{}
	for _, a := range artists {
		cid, ok := cityID[a.cityQID]
		if !ok {
			err := tx.QueryRow(ctx, `
				INSERT INTO cities (country_code, name, lat, lon, wikidata_id, population)
				VALUES ($1, $2, $3, $4, $5, NULLIF($6, 0))
				ON CONFLICT (wikidata_id) DO UPDATE SET
					name = EXCLUDED.name, lat = EXCLUDED.lat, lon = EXCLUDED.lon, population = EXCLUDED.population
				RETURNING id`, country, a.cityName, a.lat, a.lon, a.cityQID, a.cityPopulation).Scan(&cid)
			if err != nil {
				return fmt.Errorf("city %s: %w", a.cityName, err)
			}
			cityID[a.cityQID] = cid
		}

		var id int64
		err := tx.QueryRow(ctx, `
			INSERT INTO artists (name, kind, city_id, description, image_url, popularity, wikidata_id, year)
			VALUES ($1, $2, $3, NULLIF($4, ''), NULLIF($5, ''), $6, $7, NULLIF($8, 0))
			ON CONFLICT (wikidata_id) DO UPDATE SET
				name = EXCLUDED.name, kind = EXCLUDED.kind, city_id = EXCLUDED.city_id,
				description = EXCLUDED.description, image_url = EXCLUDED.image_url, popularity = EXCLUDED.popularity,
				year = EXCLUDED.year
			RETURNING id`, a.name, a.kind, cid, a.desc, a.image, a.popularity, a.qid, a.year).Scan(&id)
		if err != nil {
			return fmt.Errorf("artist %s: %w", a.name, err)
		}

		raw := make([]string, 0, len(a.rawGenres))
		for g := range a.rawGenres {
			raw = append(raw, g)
		}
		sort.Strings(raw)
		if err := replaceGenresAndLinks(ctx, tx, id, seed.MapGenres(genres, raw), a.links, genreID); err != nil {
			return fmt.Errorf("artist %s: %w", a.name, err)
		}
	}
	return tx.Commit(ctx)
}

func replaceGenresAndLinks(ctx context.Context, tx pgx.Tx, artistID int64, slugs []string, links map[string]string, genreID map[string]int) error {
	if _, err := tx.Exec(ctx, `DELETE FROM artist_genres WHERE artist_id = $1`, artistID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM artist_links WHERE artist_id = $1`, artistID); err != nil {
		return err
	}
	for _, slug := range slugs {
		gid, ok := genreID[slug]
		if !ok {
			return fmt.Errorf("unknown genre %q", slug)
		}
		if _, err := tx.Exec(ctx, `INSERT INTO artist_genres (artist_id, genre_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, artistID, gid); err != nil {
			return err
		}
	}
	for kind, u := range links {
		if _, err := tx.Exec(ctx, `INSERT INTO artist_links (artist_id, kind, url) VALUES ($1, $2, $3)`, artistID, kind, u); err != nil {
			return err
		}
	}
	return nil
}

// saveManual adds hand-written artists. A city is matched by country and
// name, an artist by name within the city.
func saveManual(ctx context.Context, st *store.Store, manual []seed.ManualArtist, genreID map[string]int) error {
	tx, err := st.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	for _, m := range manual {
		country := strings.ToUpper(m.Country)
		var cid int64
		err := tx.QueryRow(ctx, `SELECT id FROM cities WHERE country_code = $1 AND lower(name) = lower($2) ORDER BY id LIMIT 1`,
			country, m.City).Scan(&cid)
		if err == pgx.ErrNoRows {
			err = tx.QueryRow(ctx, `INSERT INTO cities (country_code, name, lat, lon) VALUES ($1, $2, $3, $4) RETURNING id`,
				country, m.City, m.Lat, m.Lon).Scan(&cid)
		}
		if err != nil {
			return fmt.Errorf("city %s: %w", m.City, err)
		}

		kind := m.Kind
		if kind == "" {
			kind = "group"
		}
		var id int64
		err = tx.QueryRow(ctx, `SELECT id FROM artists WHERE city_id = $1 AND lower(name) = lower($2) ORDER BY id LIMIT 1`,
			cid, m.Name).Scan(&id)
		switch err {
		case nil:
			_, err = tx.Exec(ctx, `
				UPDATE artists SET kind = $2,
					description = COALESCE(NULLIF($3, ''), description),
					image_url = COALESCE(NULLIF($4, ''), image_url),
					contact = COALESCE(NULLIF($5, ''), contact)
				WHERE id = $1`, id, kind, m.Description, m.ImageURL, m.Contact)
		case pgx.ErrNoRows:
			err = tx.QueryRow(ctx, `
				INSERT INTO artists (name, kind, city_id, description, image_url, contact)
				VALUES ($1, $2, $3, NULLIF($4, ''), NULLIF($5, ''), NULLIF($6, '')) RETURNING id`,
				m.Name, kind, cid, m.Description, m.ImageURL, m.Contact).Scan(&id)
		}
		if err != nil {
			return fmt.Errorf("artist %s: %w", m.Name, err)
		}

		// Manual genres replace imported ones; manual links are added on top.
		if len(m.Genres) > 0 {
			if _, err := tx.Exec(ctx, `DELETE FROM artist_genres WHERE artist_id = $1`, id); err != nil {
				return err
			}
			for _, slug := range m.Genres {
				gid, ok := genreID[slug]
				if !ok {
					return fmt.Errorf("artist %s: unknown genre %q", m.Name, slug)
				}
				if _, err := tx.Exec(ctx, `INSERT INTO artist_genres (artist_id, genre_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, id, gid); err != nil {
					return err
				}
			}
		}
		for kind, u := range m.Links {
			if _, err := tx.Exec(ctx, `
				INSERT INTO artist_links (artist_id, kind, url) VALUES ($1, $2, $3)
				ON CONFLICT (artist_id, kind) DO UPDATE SET url = EXCLUDED.url`, id, kind, u); err != nil {
				return err
			}
		}
	}
	return tx.Commit(ctx)
}
