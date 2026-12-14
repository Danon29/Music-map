// Package osm reads concert venues from OpenStreetMap through the Overpass API.
package osm

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Servers that answer Overpass queries, tried in order. The second is a
// mirror hosted in Russia.
var Servers = []string{
	"https://overpass-api.de/api/interpreter",
	"https://maps.mail.ru/osm/tools/overpass/api/interpreter",
}

// Kinds are the OpenStreetMap amenities taken as venues, best fit for a
// concert first. "bar" stands for any place tagged live_music=yes.
var Kinds = []string{"music_venue", "concert_hall", "nightclub", "events_venue", "bar", "arts_centre", "community_centre", "theatre"}

// Place is a point to search around.
type Place struct {
	ID       int64
	Lat, Lon float64
	// RadiusM is how far from the centre to look, in metres.
	RadiusM int
}

type Venue struct {
	// PlaceID is the Place the venue was found around (the nearest, if several).
	PlaceID  int64
	OSMID    string
	Name     string
	Kind     string
	Address  string
	Website  string
	Phone    string
	Capacity int // 0 when unknown
	Lat, Lon float64
}

var amenityFilter = `["amenity"~"^(music_venue|concert_hall|nightclub|events_venue|arts_centre|community_centre|theatre)$"]["name"]`

// Fetch returns the named venues around the places, in one query. A venue
// near two places goes to the nearer one.
func Fetch(ctx context.Context, places []Place) ([]Venue, error) {
	var q strings.Builder
	q.WriteString("[out:json][timeout:170];\n(\n")
	for _, p := range places {
		around := fmt.Sprintf("(around:%d,%.5f,%.5f)", p.RadiusM, p.Lat, p.Lon)
		q.WriteString("  nwr" + around + amenityFilter + ";\n")
		q.WriteString("  nwr" + around + `["live_music"="yes"]["name"];` + "\n")
	}
	q.WriteString(");\nout center tags;\n")

	var lastErr error
	for _, server := range Servers {
		body, err := post(ctx, server, q.String())
		if err != nil {
			lastErr = err
			continue
		}
		return parse(body, places)
	}
	return nil, lastErr
}

func post(ctx context.Context, server, query string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, server, strings.NewReader(url.Values{"data": {query}}.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("User-Agent", "music-map-seed/0.1")
	resp, err := (&http.Client{Timeout: 4 * time.Minute}).Do(req)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", server, err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", server, err)
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("%s: status %d: %.200s", server, resp.StatusCode, body)
	}
	return body, nil
}

var digits = regexp.MustCompile(`^\d{1,6}$`)

func parse(body []byte, places []Place) ([]Venue, error) {
	var res struct {
		Elements []struct {
			Type   string   `json:"type"`
			ID     int64    `json:"id"`
			Lat    *float64 `json:"lat"`
			Lon    *float64 `json:"lon"`
			Center *struct {
				Lat float64 `json:"lat"`
				Lon float64 `json:"lon"`
			} `json:"center"`
			Tags map[string]string `json:"tags"`
		} `json:"elements"`
		// Overpass reports a timeout or an overloaded server here, with status 200.
		Remark string `json:"remark"`
	}
	if err := json.Unmarshal(body, &res); err != nil {
		return nil, fmt.Errorf("overpass: answer not understood: %.200s", body)
	}
	if res.Remark != "" && len(res.Elements) == 0 {
		return nil, fmt.Errorf("overpass: %s", res.Remark)
	}

	out := make([]Venue, 0, len(res.Elements))
	for _, e := range res.Elements {
		v := Venue{OSMID: e.Type + "/" + strconv.FormatInt(e.ID, 10), Name: strings.TrimSpace(e.Tags["name"])}
		switch {
		case e.Lat != nil && e.Lon != nil:
			v.Lat, v.Lon = *e.Lat, *e.Lon
		case e.Center != nil:
			v.Lat, v.Lon = e.Center.Lat, e.Center.Lon
		default:
			continue
		}
		if v.Name == "" {
			continue
		}
		v.Kind = e.Tags["amenity"]
		if !known(v.Kind) {
			v.Kind = "bar" // matched by live_music=yes: a bar, pub or café with a stage
		}
		v.Address = strings.TrimSpace(e.Tags["addr:street"] + " " + e.Tags["addr:housenumber"])
		v.Website = website(first(e.Tags, "website", "contact:website"))
		v.Phone = first(e.Tags, "phone", "contact:phone")
		if c := e.Tags["capacity"]; digits.MatchString(c) {
			v.Capacity, _ = strconv.Atoi(c)
		}

		best, bestKm := -1, math.MaxFloat64
		for i, p := range places {
			if km := distanceKm(p.Lat, p.Lon, v.Lat, v.Lon); km < bestKm {
				best, bestKm = i, km
			}
		}
		if best < 0 {
			continue
		}
		v.PlaceID = places[best].ID
		out = append(out, v)
	}
	return out, nil
}

func known(kind string) bool {
	for _, k := range Kinds {
		if k == kind && k != "bar" {
			return true
		}
	}
	return false
}

func first(tags map[string]string, keys ...string) string {
	for _, k := range keys {
		if v := strings.TrimSpace(tags[k]); v != "" {
			return v
		}
	}
	return ""
}

// website keeps only http and https addresses, adding the scheme to a bare
// domain. Anything else a mapper typed there is dropped.
func website(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" || strings.ContainsAny(raw, " \t\n\"<>") {
		return ""
	}
	if !strings.Contains(raw, "://") {
		raw = "https://" + raw
	}
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || !strings.Contains(u.Host, ".") {
		return ""
	}
	return raw
}

func distanceKm(lat1, lon1, lat2, lon2 float64) float64 {
	rad := func(d float64) float64 { return d * math.Pi / 180 }
	dLat, dLon := rad(lat2-lat1), rad(lon2-lon1)
	h := math.Sin(dLat/2)*math.Sin(dLat/2) + math.Cos(rad(lat1))*math.Cos(rad(lat2))*math.Sin(dLon/2)*math.Sin(dLon/2)
	return 2 * 6371 * math.Asin(math.Min(1, math.Sqrt(h)))
}
