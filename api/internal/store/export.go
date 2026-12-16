package store

import "context"

// The whole public content of the map, for a copy of the site that works
// with no server behind it: the frontend then answers its own questions from
// these lists instead of asking the API.

type ExportGenre struct {
	Slug  string `json:"slug"`
	Name  string `json:"name"`
	Color string `json:"color"`
}

type ExportCity struct {
	ID         int64   `json:"id"`
	Country    string  `json:"country"`
	Name       string  `json:"name"`
	Lat        float64 `json:"lat"`
	Lon        float64 `json:"lon"`
	Population *int64  `json:"population"`
	// VenuesLoaded tells "no venues found" from "never looked".
	VenuesLoaded bool `json:"venues_loaded"`
}

type ExportArtist struct {
	Artist
	CityID     int64 `json:"city_id"`
	Popularity int   `json:"popularity"`
}

type ExportVenue struct {
	Venue
	CityID int64 `json:"city_id"`
}

// ExportGenres lists the genres in display order.
func (s *Store) ExportGenres(ctx context.Context) ([]ExportGenre, error) {
	rows, err := s.Pool.Query(ctx, `SELECT slug, name, color FROM genres ORDER BY sort`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ExportGenre{}
	for rows.Next() {
		var g ExportGenre
		if err := rows.Scan(&g.Slug, &g.Name, &g.Color); err != nil {
			return nil, err
		}
		out = append(out, g)
	}
	return out, rows.Err()
}

// ExportCities lists every city that has a published artist or is big
// enough to be offered as a tour stop, by name: the frontend breaks ties in
// its own lists by this order, so they come out as the database sorts them.
func (s *Store) ExportCities(ctx context.Context) ([]ExportCity, error) {
	rows, err := s.Pool.Query(ctx, `
		SELECT c.id, c.country_code, c.name, c.lat, c.lon, c.population, c.venues_loaded_at IS NOT NULL
		FROM cities c
		WHERE c.population >= $1
		   OR EXISTS (SELECT 1 FROM artists a WHERE a.city_id = c.id AND a.status = 'published')
		ORDER BY c.name, c.id`, MinPlacePopulation)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ExportCity{}
	for rows.Next() {
		var c ExportCity
		if err := rows.Scan(&c.ID, &c.Country, &c.Name, &c.Lat, &c.Lon, &c.Population, &c.VenuesLoaded); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

// ExportArtists lists the published artists, most popular first. Pending and
// hidden artists are left out, and so are the links the API never sends.
func (s *Store) ExportArtists(ctx context.Context) ([]ExportArtist, error) {
	rows, err := s.Pool.Query(ctx, `
		SELECT `+artistColumns+`, a.city_id, a.popularity
		FROM artists a
		WHERE a.status = 'published'
		ORDER BY a.popularity DESC, a.name, a.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ExportArtist{}
	for rows.Next() {
		var a ExportArtist
		if err := rows.Scan(append(a.scanTargets(), &a.CityID, &a.Popularity)...); err != nil {
			return nil, err
		}
		out = append(out, a)
	}
	return out, rows.Err()
}

// ExportVenues lists all venues in the order CityVenues gives them.
func (s *Store) ExportVenues(ctx context.Context) ([]ExportVenue, error) {
	rows, err := s.Pool.Query(ctx, `
		SELECT id, name, kind, COALESCE(address, ''), COALESCE(website, ''), COALESCE(phone, ''), capacity, lat, lon, city_id
		FROM venues
		ORDER BY city_id,
		         array_position(ARRAY['music_venue','concert_hall','nightclub','events_venue','bar','arts_centre','community_centre','theatre'], kind),
		         capacity DESC NULLS LAST, name, id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ExportVenue{}
	for rows.Next() {
		var v ExportVenue
		if err := rows.Scan(&v.ID, &v.Name, &v.Kind, &v.Address, &v.Website, &v.Phone, &v.Capacity, &v.Lat, &v.Lon, &v.CityID); err != nil {
			return nil, err
		}
		out = append(out, v)
	}
	return out, rows.Err()
}
