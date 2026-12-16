// Package store holds all SQL access.
package store

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"

	"musicmap/migrations"
)

const DefaultURL = "postgres://musicmap:musicmap@localhost:5433/musicmap?sslmode=disable"

type Store struct {
	Pool *pgxpool.Pool
}

// Open connects to the database and applies pending migrations.
func Open(ctx context.Context, url string) (*Store, error) {
	pool, err := pgxpool.New(ctx, url)
	if err != nil {
		return nil, err
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, fmt.Errorf("connect to database: %w", err)
	}

	goose.SetBaseFS(migrations.FS)
	goose.SetLogger(goose.NopLogger())
	if err := goose.SetDialect("postgres"); err != nil {
		return nil, err
	}
	db := stdlib.OpenDBFromPool(pool)
	if err := goose.UpContext(ctx, db, "."); err != nil {
		pool.Close()
		return nil, fmt.Errorf("migrate: %w", err)
	}
	return &Store{Pool: pool}, nil
}

func (s *Store) Close() { s.Pool.Close() }

type Country struct {
	Code string  `json:"code"`
	Name string  `json:"name"`
	Lon  float64 `json:"lon"`
	Lat  float64 `json:"lat"`
	Zoom float64 `json:"zoom"`
}

func (s *Store) Countries(ctx context.Context) ([]Country, error) {
	rows, err := s.Pool.Query(ctx, `SELECT code, name, lon, lat, zoom::numeric::float8 FROM countries ORDER BY (code <> 'RU'), name`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Country{}
	for rows.Next() {
		var c Country
		if err := rows.Scan(&c.Code, &c.Name, &c.Lon, &c.Lat, &c.Zoom); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

type Genre struct {
	Slug  string `json:"slug"`
	Name  string `json:"name"`
	Color string `json:"color"`
	Count int    `json:"count"`
}

// The year cut used by every query that takes a year: with a year given
// (not NULL) only artists who had started by then pass. An artist whose year
// is unknown fails the comparison and is left out, because nobody can say
// whether they belong to that moment. %s is the parameter placeholder.
const yearCut = `(%[1]s::int IS NULL OR a.year <= %[1]s::int)`

// Genres lists all genres with the number of published artists in the
// country. With a year, only artists who had started by then are counted.
func (s *Store) Genres(ctx context.Context, country string, year *int) ([]Genre, error) {
	rows, err := s.Pool.Query(ctx, `
		SELECT g.slug, g.name, g.color, count(a.id)
		FROM genres g
		LEFT JOIN artist_genres ag ON ag.genre_id = g.id
		LEFT JOIN artists a ON a.id = ag.artist_id AND a.status = 'published'
			AND a.city_id IN (SELECT id FROM cities WHERE country_code = $1)
			AND `+fmt.Sprintf(yearCut, "$2")+`
		GROUP BY g.id
		ORDER BY g.sort`, country, year)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Genre{}
	for rows.Next() {
		var g Genre
		if err := rows.Scan(&g.Slug, &g.Name, &g.Color, &g.Count); err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

type City struct {
	ID          int64   `json:"id"`
	Name        string  `json:"name"`
	Lat         float64 `json:"lat"`
	Lon         float64 `json:"lon"`
	ArtistCount int     `json:"artist_count"`
	TopGenre    string  `json:"top_genre"`
	// Population is nil when unknown.
	Population *int64 `json:"population"`
}

// Cities lists cities of a country that have published artists, most artists
// first. With a genre, only artists of that genre are counted and cities
// without any are left out. With a year, the same goes for artists who had
// not started by then.
func (s *Store) Cities(ctx context.Context, country, genre string, year *int) ([]City, error) {
	rows, err := s.Pool.Query(ctx, `
		WITH a AS (
			SELECT a.id, a.city_id
			FROM artists a
			JOIN cities c ON c.id = a.city_id
			WHERE c.country_code = $1 AND a.status = 'published'
			  AND `+fmt.Sprintf(yearCut, "$3")+`
			  AND ($2 = '' OR EXISTS (
					SELECT 1 FROM artist_genres ag
					JOIN genres g ON g.id = ag.genre_id
					WHERE ag.artist_id = a.id AND g.slug = ANY(string_to_array($2, ','))))
		), cnt AS (
			SELECT city_id, count(*) AS n FROM a GROUP BY city_id
		), top AS (
			SELECT DISTINCT ON (a.city_id) a.city_id, g.slug
			FROM a
			JOIN artist_genres ag ON ag.artist_id = a.id
			JOIN genres g ON g.id = ag.genre_id
			-- With a filter, the colour of a city is the commonest of the chosen genres there.
			WHERE $2 = '' OR g.slug = ANY(string_to_array($2, ','))
			GROUP BY a.city_id, g.slug, g.sort
			ORDER BY a.city_id, (g.slug = 'other'), count(*) DESC, g.sort
		)
		SELECT c.id, c.name, c.lat, c.lon, cnt.n,
		       COALESCE(top.slug, 'other'), c.population
		FROM cnt
		JOIN cities c ON c.id = cnt.city_id
		LEFT JOIN top ON top.city_id = c.id
		ORDER BY cnt.n DESC, c.name, c.id`, country, genre, year)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []City{}
	for rows.Next() {
		var c City
		if err := rows.Scan(&c.ID, &c.Name, &c.Lat, &c.Lon, &c.ArtistCount, &c.TopGenre, &c.Population); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// MinPlacePopulation is how big a city must be to be offered as a tour stop
// even when the database has no artists from it.
const MinPlacePopulation = 100_000

// Places lists the big cities of a country, biggest first, each with the
// number of its published artists whatever their genre or year. Unlike
// Cities it includes cities with no artists at all, so a tour can be routed
// through them.
func (s *Store) Places(ctx context.Context, country string) ([]City, error) {
	rows, err := s.Pool.Query(ctx, `
		SELECT c.id, c.name, c.lat, c.lon,
		       (SELECT count(*) FROM artists a WHERE a.city_id = c.id AND a.status = 'published'),
		       c.population
		FROM cities c
		WHERE c.country_code = $1 AND c.population >= $2
		ORDER BY c.population DESC, c.name, c.id`, country, MinPlacePopulation)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []City{}
	for rows.Next() {
		var c City
		if err := rows.Scan(&c.ID, &c.Name, &c.Lat, &c.Lon, &c.ArtistCount, &c.Population); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// FindCity looks a city up by its name, ignoring case. An exact match wins
// over a name that only starts with the text; among equals, the city with
// more artists. ArtistCount is the city's total of published artists.
func (s *Store) FindCity(ctx context.Context, country, name string) (City, bool, error) {
	var c City
	err := s.Pool.QueryRow(ctx, `
		SELECT c.id, c.name, c.lat, c.lon, n.count, c.population
		FROM cities c
		CROSS JOIN LATERAL (
			SELECT count(*) FROM artists a WHERE a.city_id = c.id AND a.status = 'published'
		) n
		WHERE c.country_code = $1 AND c.name ILIKE $2 || '%'
		ORDER BY (lower(c.name) = lower($3)) DESC, n.count DESC, c.population DESC NULLS LAST, c.id
		LIMIT 1`, country, escapeLike(name), name).Scan(&c.ID, &c.Name, &c.Lat, &c.Lon, &c.ArtistCount, &c.Population)
	if errors.Is(err, pgx.ErrNoRows) {
		return City{}, false, nil
	}
	if err != nil {
		return City{}, false, err
	}
	return c, true, nil
}

// CitiesByID returns the cities with the given ids, in the order of the ids;
// ids that do not exist are left out. ArtistCount is the city's total of
// published artists.
func (s *Store) CitiesByID(ctx context.Context, ids []int64) ([]City, error) {
	rows, err := s.Pool.Query(ctx, `
		SELECT c.id, c.name, c.lat, c.lon,
		       (SELECT count(*) FROM artists a WHERE a.city_id = c.id AND a.status = 'published'),
		       c.population
		FROM cities c
		WHERE c.id = ANY($1)`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	byID := map[int64]City{}
	for rows.Next() {
		var c City
		if err := rows.Scan(&c.ID, &c.Name, &c.Lat, &c.Lon, &c.ArtistCount, &c.Population); err != nil {
			return nil, err
		}
		byID[c.ID] = c
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := make([]City, 0, len(ids))
	for _, id := range ids {
		if c, ok := byID[id]; ok {
			out = append(out, c)
			delete(byID, id) // an id given twice is used once
		}
	}
	return out, nil
}

// Venue is a place to play, from OpenStreetMap.
type Venue struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
	// Kind is the OpenStreetMap amenity, or "bar" for a place with live music.
	Kind    string `json:"kind"`
	Address string `json:"address"`
	Website string `json:"website"`
	Phone   string `json:"phone"`
	// Capacity is nil when OpenStreetMap does not give it, which is the usual case.
	Capacity *int    `json:"capacity"`
	Lat      float64 `json:"lat"`
	Lon      float64 `json:"lon"`
}

// CityVenues is the venues of a city. Loaded is false when they were never
// fetched for it, which is different from fetched and none found.
type CityVenues struct {
	Loaded bool    `json:"loaded"`
	Venues []Venue `json:"venues"`
}

// CityVenues lists the venues of a city, the kinds best suited to a concert
// first, bigger halls before smaller where the size is known.
func (s *Store) CityVenues(ctx context.Context, cityID int64) (CityVenues, error) {
	out := CityVenues{Venues: []Venue{}}
	err := s.Pool.QueryRow(ctx, `SELECT venues_loaded_at IS NOT NULL FROM cities WHERE id = $1`, cityID).Scan(&out.Loaded)
	if errors.Is(err, pgx.ErrNoRows) {
		return out, nil
	}
	if err != nil {
		return out, err
	}
	rows, err := s.Pool.Query(ctx, `
		SELECT id, name, kind, COALESCE(address, ''), COALESCE(website, ''), COALESCE(phone, ''), capacity, lat, lon
		FROM venues
		WHERE city_id = $1
		ORDER BY array_position(ARRAY['music_venue','concert_hall','nightclub','events_venue','bar','arts_centre','community_centre','theatre'], kind),
		         capacity DESC NULLS LAST, name, id`, cityID)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var v Venue
		if err := rows.Scan(&v.ID, &v.Name, &v.Kind, &v.Address, &v.Website, &v.Phone, &v.Capacity, &v.Lat, &v.Lon); err != nil {
			return out, err
		}
		out.Venues = append(out.Venues, v)
	}
	return out, rows.Err()
}

type Artist struct {
	ID          int64  `json:"id"`
	Name        string `json:"name"`
	Kind        string `json:"kind"`
	Description string `json:"description"`
	ImageURL    string `json:"image_url"`
	Contact     string `json:"contact"`
	WikidataID  string `json:"wikidata_id"`
	// ForeignAgent artists are shown with an asterisk and a footnote;
	// LegalNote, if set, is the footnote text to use instead of the standard one.
	ForeignAgent bool            `json:"foreign_agent"`
	LegalNote    string          `json:"legal_note"`
	Genres       json.RawMessage `json:"genres"` // ["rock", ...]
	Links        json.RawMessage `json:"links"`  // [{"kind": "...", "url": "..."}]
	// Year the artist started: a group's founding year, a solo artist's
	// first year of work. Nil when unknown.
	Year *int `json:"year"`
	// OpenToSupport is set by artists who applied themselves and are willing
	// to open for a touring act.
	OpenToSupport bool `json:"open_to_support"`
}

// scanTargets lists the fields in the order of artistColumns, so the two
// queries that select an artist cannot drift apart.
func (a *Artist) scanTargets() []any {
	return []any{&a.ID, &a.Name, &a.Kind, &a.Description, &a.ImageURL, &a.Contact, &a.WikidataID,
		&a.ForeignAgent, &a.LegalNote, &a.Genres, &a.Links, &a.Year, &a.OpenToSupport}
}

// Links to Instagram and Facebook are kept in the database but never sent
// out: their owner, Meta, is banned in Russia as an extremist organisation,
// and the service is shown to a Russian audience.
const artistColumns = `
	a.id, a.name, a.kind, COALESCE(a.description, ''), COALESCE(a.image_url, ''), COALESCE(a.contact, ''), COALESCE(a.wikidata_id, ''),
	a.foreign_agent, COALESCE(a.legal_note, ''),
	COALESCE((SELECT json_agg(g.slug ORDER BY g.sort)
	          FROM artist_genres ag JOIN genres g ON g.id = ag.genre_id
	          WHERE ag.artist_id = a.id), '[]'::json),
	COALESCE((SELECT json_agg(json_build_object('kind', l.kind, 'url', l.url) ORDER BY l.kind)
	          FROM artist_links l
	          WHERE l.artist_id = a.id AND l.kind NOT IN ('instagram', 'facebook')), '[]'::json),
	a.year, a.open_to_support`

// CityArtists lists published artists of a city, most popular first. With a
// year, only those who had started by then.
func (s *Store) CityArtists(ctx context.Context, cityID int64, genre string, year *int) ([]Artist, error) {
	rows, err := s.Pool.Query(ctx, `
		SELECT `+artistColumns+`
		FROM artists a
		WHERE a.city_id = $1 AND a.status = 'published'
		  AND `+fmt.Sprintf(yearCut, "$3")+`
		  AND ($2 = '' OR EXISTS (
				SELECT 1 FROM artist_genres ag
				JOIN genres g ON g.id = ag.genre_id
				WHERE ag.artist_id = a.id AND g.slug = ANY(string_to_array($2, ','))))
		ORDER BY a.popularity DESC, a.name, a.id`, cityID, genre, year)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Artist{}
	for rows.Next() {
		var a Artist
		if err := rows.Scan(a.scanTargets()...); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

type CityGenre struct {
	Slug  string `json:"slug"`
	Name  string `json:"name"`
	Color string `json:"color"`
	// Count is the number of published artists of the genre in the city.
	Count int `json:"count"`
	// Share is Count divided by all published artists of the city;
	// CountryShare is the same for the whole country of the city. An artist
	// can have several genres, so the shares do not sum to 1.
	Share        float64 `json:"share"`
	CountryShare float64 `json:"country_share"`
}

type CityGenres struct {
	// Artists is the number of published artists in the city: the client
	// uses it to decide whether the sample is big enough to compare.
	Artists int         `json:"artists"`
	Genres  []CityGenre `json:"genres"`
}

// CityGenres tells which genres are played in a city and how their shares
// compare with the country. Only published artists are counted; genres
// without artists in the city are left out. With a year, the city and the
// country it is compared with are both cut to artists who had started by then.
func (s *Store) CityGenres(ctx context.Context, cityID int64, year *int) (CityGenres, error) {
	out := CityGenres{Genres: []CityGenre{}}
	// Counted separately from the genre rows: artists without any genre
	// still belong to the total.
	err := s.Pool.QueryRow(ctx,
		`SELECT count(*) FROM artists a WHERE a.city_id = $1 AND a.status = 'published' AND `+fmt.Sprintf(yearCut, "$2"),
		cityID, year).Scan(&out.Artists)
	if err != nil {
		return out, err
	}
	if out.Artists == 0 {
		return out, nil
	}
	rows, err := s.Pool.Query(ctx, `
		WITH country AS (
			SELECT a.id, a.city_id
			FROM artists a
			JOIN cities c ON c.id = a.city_id
			WHERE a.status = 'published'
			  AND `+fmt.Sprintf(yearCut, "$2")+`
			  AND c.country_code = (SELECT country_code FROM cities WHERE id = $1)
		), per_genre AS (
			SELECT ag.genre_id,
			       count(*) FILTER (WHERE country.city_id = $1) AS in_city,
			       count(*) AS in_country
			FROM country
			JOIN artist_genres ag ON ag.artist_id = country.id
			GROUP BY ag.genre_id
		), total AS (
			SELECT count(*) FILTER (WHERE city_id = $1) AS in_city, count(*) AS in_country FROM country
		)
		SELECT g.slug, g.name, g.color, p.in_city,
		       p.in_city::float8 / total.in_city,
		       p.in_country::float8 / total.in_country
		FROM per_genre p
		JOIN genres g ON g.id = p.genre_id
		CROSS JOIN total
		WHERE p.in_city > 0
		ORDER BY p.in_city DESC, g.sort`, cityID, year)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var g CityGenre
		if err := rows.Scan(&g.Slug, &g.Name, &g.Color, &g.Count, &g.Share, &g.CountryShare); err != nil {
			return out, err
		}
		out.Genres = append(out.Genres, g)
	}
	return out, rows.Err()
}

type Years struct {
	// Min and Max are the earliest and the latest known year; nil when no
	// artist of the country has one.
	Min *int `json:"min"`
	Max *int `json:"max"`
	// Known and Unknown count published artists with and without a year.
	Known   int `json:"known"`
	Unknown int `json:"unknown"`
}

// Years tells what span of years the published artists of a country cover
// and how many of them have no year at all.
// With a genre filter (one slug or several joined with commas) only artists
// of those genres are looked at, so the range starts where the chosen music
// does and not at the oldest artist of the whole country.
func (s *Store) Years(ctx context.Context, country, genre string) (Years, error) {
	var y Years
	err := s.Pool.QueryRow(ctx, `
		SELECT min(a.year), max(a.year), count(a.year), count(*) - count(a.year)
		FROM artists a
		JOIN cities c ON c.id = a.city_id
		WHERE c.country_code = $1 AND a.status = 'published'
		  AND ($2 = '' OR EXISTS (
				SELECT 1 FROM artist_genres ag
				JOIN genres g ON g.id = ag.genre_id
				WHERE ag.artist_id = a.id AND g.slug = ANY(string_to_array($2, ','))))`, country, genre).Scan(&y.Min, &y.Max, &y.Known, &y.Unknown)
	return y, err
}

type SearchHit struct {
	Artist
	CityID   int64   `json:"city_id"`
	CityName string  `json:"city_name"`
	Lat      float64 `json:"lat"`
	Lon      float64 `json:"lon"`
}

// SearchArtists finds published artists of a country by a part of the name.
func (s *Store) SearchArtists(ctx context.Context, country, q string) ([]SearchHit, error) {
	rows, err := s.Pool.Query(ctx, `
		SELECT `+artistColumns+`, c.id, c.name, c.lat, c.lon
		FROM artists a
		JOIN cities c ON c.id = a.city_id
		WHERE c.country_code = $1 AND a.status = 'published'
		  AND a.name ILIKE '%' || $2 || '%'
		ORDER BY (a.name ILIKE $2 || '%') DESC, a.popularity DESC, a.name, a.id
		LIMIT 20`, country, escapeLike(q))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SearchHit{}
	for rows.Next() {
		var h SearchHit
		if err := rows.Scan(append(h.scanTargets(), &h.CityID, &h.CityName, &h.Lat, &h.Lon)...); err != nil {
			return nil, err
		}
		out = append(out, h)
	}
	return out, rows.Err()
}

func escapeLike(s string) string {
	out := make([]rune, 0, len(s))
	for _, r := range s {
		if r == '%' || r == '_' || r == '\\' {
			out = append(out, '\\')
		}
		out = append(out, r)
	}
	return string(out)
}
