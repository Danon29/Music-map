// Command export writes the public content of the map into JSON files that
// the frontend ships with. With them the site works as plain static files,
// with no API behind it: on a static hosting, or when the server is down.
//
//	go run ./cmd/export -out ../web/public/data
package main

import (
	"context"
	"encoding/json"
	"flag"
	"log"
	"os"
	"path/filepath"

	"musicmap/internal/store"
)

func main() {
	out := flag.String("out", "../web/public/data", "directory to write the files into")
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

	countries, err := st.Countries(ctx)
	check(err)
	genres, err := st.ExportGenres(ctx)
	check(err)
	cities, err := st.ExportCities(ctx)
	check(err)
	artists, err := st.ExportArtists(ctx)
	check(err)
	venues, err := st.ExportVenues(ctx)
	check(err)

	check(os.MkdirAll(*out, 0o755))
	// The map itself: everything but the venues, which only the tour planner needs.
	write(filepath.Join(*out, "map.json"), map[string]any{
		"countries": countries, "genres": genres, "cities": cities, "artists": artists,
	})
	byCity := map[int64][]store.Venue{}
	for _, v := range venues {
		byCity[v.CityID] = append(byCity[v.CityID], v.Venue)
	}
	write(filepath.Join(*out, "venues.json"), byCity)
	log.Printf("exported %d cities, %d artists, %d venues", len(cities), len(artists), len(venues))
}

func write(path string, v any) {
	data, err := json.Marshal(v)
	check(err)
	check(os.WriteFile(path, data, 0o644))
	log.Printf("%s: %d KB", path, len(data)/1024)
}

func check(err error) {
	if err != nil {
		log.Fatal(err)
	}
}
