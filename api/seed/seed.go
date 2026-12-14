// Package seed embeds the genre mapping and manually curated artists.
package seed

import (
	_ "embed"
	"encoding/json"
	"strings"
)

//go:embed genres.json
var genresJSON []byte

//go:embed manual.json
var manualJSON []byte

//go:embed legal.json
var legalJSON []byte

// Legal lists artists with a special status under Russian law, by the name
// they have in the database.
type Legal struct {
	// Hidden artists are never shown.
	Hidden []struct {
		Name string `json:"name"`
	} `json:"hidden"`
	// ForeignAgents are shown with an asterisk and a footnote. Note replaces
	// the standard footnote text.
	ForeignAgents []struct {
		Name string `json:"name"`
		Note string `json:"note"`
	} `json:"foreign_agents"`
}

// LegalList returns the hand-kept list of legal statuses.
func LegalList() (Legal, error) {
	var l Legal
	err := json.Unmarshal(legalJSON, &l)
	return l, err
}

// Genre is one of the top-level genres shown on the map.
type Genre struct {
	Slug     string   `json:"slug"`
	Name     string   `json:"name"`
	Color    string   `json:"color"`
	Keywords []string `json:"keywords"`
}

// ManualArtist is an artist added by hand in manual.json.
type ManualArtist struct {
	Name        string            `json:"name"`
	Kind        string            `json:"kind"` // "group" or "person"
	Country     string            `json:"country"`
	City        string            `json:"city"`
	Lat         float64           `json:"lat"`
	Lon         float64           `json:"lon"`
	Genres      []string          `json:"genres"` // genre slugs
	Description string            `json:"description"`
	Contact     string            `json:"contact"`
	ImageURL    string            `json:"image_url"`
	Links       map[string]string `json:"links"` // kind -> url
}

// Genres returns the genre list in display order.
func Genres() ([]Genre, error) {
	var gs []Genre
	err := json.Unmarshal(genresJSON, &gs)
	return gs, err
}

// Manual returns the hand-written artists.
func Manual() ([]ManualArtist, error) {
	var ms []ManualArtist
	err := json.Unmarshal(manualJSON, &ms)
	return ms, err
}

// MapGenres turns raw genre labels (English, as in Wikidata) into top-level
// genre slugs. One label can map to several genres ("folk metal"). Labels
// that match nothing, or an empty list, give "other".
func MapGenres(genres []Genre, raw []string) []string {
	hit := map[string]bool{}
	for _, label := range raw {
		l := strings.ToLower(label)
		for _, g := range genres {
			for _, kw := range g.Keywords {
				if strings.Contains(l, kw) {
					hit[g.Slug] = true
					break
				}
			}
		}
	}
	var out []string
	for _, g := range genres {
		if hit[g.Slug] {
			out = append(out, g.Slug)
		}
	}
	if len(out) == 0 {
		out = []string{"other"}
	}
	return out
}
