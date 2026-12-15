package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"testing"

	"github.com/jackc/pgx/v5"

	"musicmap/internal/agent"
	"musicmap/internal/store"
)

// testStore creates an empty database "musicmap_test" next to the dev one
// and fills it with a few rows. The test is skipped if Postgres is not running.
func testStore(t *testing.T) *store.Store {
	t.Helper()
	ctx := context.Background()
	adminURL := os.Getenv("DATABASE_URL")
	if adminURL == "" {
		adminURL = store.DefaultURL
	}
	admin, err := pgx.Connect(ctx, adminURL)
	if err != nil {
		t.Skipf("no database: %v", err)
	}
	defer admin.Close(ctx)
	if _, err := admin.Exec(ctx, `DROP DATABASE IF EXISTS musicmap_test`); err != nil {
		t.Fatal(err)
	}
	if _, err := admin.Exec(ctx, `CREATE DATABASE musicmap_test`); err != nil {
		t.Fatal(err)
	}

	u, err := url.Parse(adminURL)
	if err != nil {
		t.Fatal(err)
	}
	u.Path = "/musicmap_test"
	st, err := store.Open(ctx, u.String())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(st.Close)

	_, err = st.Pool.Exec(ctx, `
		INSERT INTO genres (id, slug, name, color, sort) VALUES
			(1, 'rock', 'Рок', '#ff0000', 0), (2, 'pop', 'Поп', '#00ff00', 1), (3, 'other', 'Другое', '#888888', 2);
		INSERT INTO cities (id, country_code, name, lat, lon) VALUES
			(1, 'RU', 'Москва', 55.75, 37.62), (2, 'RU', 'Казань', 55.79, 49.12), (3, 'UZ', 'Ташкент', 41.31, 69.28);
		INSERT INTO artists (id, name, kind, city_id, popularity, status) VALUES
			(1, 'Альфа', 'group', 1, 5, 'published'),
			(2, 'Бета', 'person', 1, 9, 'published'),
			(3, 'Гамма', 'group', 2, 1, 'published'),
			(4, 'Дельта из Ташкента', 'group', 3, 1, 'published'),
			(5, 'Черновик', 'group', 1, 99, 'pending'),
			(6, 'Скрытый', 'group', 1, 99, 'hidden');
		UPDATE artists SET foreign_agent = true WHERE id = 2;
		-- Гамма (3) has no year. The pending and the hidden artist are older
		-- than everyone published: counting either would move the earliest year.
		UPDATE artists SET year = v.year
		FROM (VALUES (1, 1985), (2, 2005), (4, 1990), (5, 1970), (6, 1960)) AS v(id, year)
		WHERE artists.id = v.id;
		INSERT INTO artist_genres (artist_id, genre_id) VALUES (1, 1), (2, 2), (3, 1), (4, 2), (5, 1), (6, 1);
		INSERT INTO artist_links (artist_id, kind, url) VALUES
			(1, 'yandex', 'https://music.yandex.ru/artist/1'), (1, 'instagram', 'https://www.instagram.com/alpha');`)
	if err != nil {
		t.Fatal(err)
	}
	return st
}

func get(t *testing.T, h http.Handler, path string, wantStatus int, into any) {
	t.Helper()
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
	if rec.Code != wantStatus {
		t.Fatalf("GET %s: status %d, want %d: %s", path, rec.Code, wantStatus, rec.Body)
	}
	if into != nil {
		if err := json.Unmarshal(rec.Body.Bytes(), into); err != nil {
			t.Fatalf("GET %s: %v: %s", path, err, rec.Body)
		}
	}
}

func TestAPI(t *testing.T) {
	st := testStore(t)
	h := New(st, "", agent.Config{PublicURL: "http://map.test"}, "")

	t.Run("countries start with Russia", func(t *testing.T) {
		var got []store.Country
		get(t, h, "/api/countries", 200, &got)
		if len(got) != 2 || got[0].Code != "RU" {
			t.Fatalf("got %+v", got)
		}
	})

	t.Run("cities are counted without pending artists", func(t *testing.T) {
		var got []store.City
		get(t, h, "/api/cities?country=RU", 200, &got)
		if len(got) != 2 || got[0].Name != "Москва" || got[0].ArtistCount != 2 || got[1].ArtistCount != 1 {
			t.Fatalf("got %+v", got)
		}
		// One rock and one pop artist: the tie goes to the genre listed first.
		if got[0].TopGenre != "rock" {
			t.Errorf("top genre %q, want rock", got[0].TopGenre)
		}
	})

	t.Run("genre filter leaves only cities with that genre", func(t *testing.T) {
		var got []store.City
		get(t, h, "/api/cities?country=RU&genre=pop", 200, &got)
		if len(got) != 1 || got[0].Name != "Москва" || got[0].ArtistCount != 1 || got[0].TopGenre != "pop" {
			t.Fatalf("got %+v", got)
		}
	})

	t.Run("several genres: an artist of any of them counts", func(t *testing.T) {
		var got []store.City
		// Moscow has one rock and one pop artist, Kazan one rock artist.
		get(t, h, "/api/cities?country=RU&genre=rock,pop", 200, &got)
		if len(got) != 2 || got[0].Name != "Москва" || got[0].ArtistCount != 2 || got[1].ArtistCount != 1 || got[1].TopGenre != "rock" {
			t.Fatalf("got %+v", got)
		}
		var artists []struct{ Name string }
		get(t, h, "/api/cities/1/artists?genre=rock,pop", 200, &artists)
		if len(artists) != 2 {
			t.Fatalf("got %+v", artists)
		}
		get(t, h, "/api/cities/1/artists?genre=pop,nosuch", 200, &artists)
		if len(artists) != 1 || artists[0].Name != "Бета" {
			t.Fatalf("got %+v", artists)
		}
	})

	t.Run("country defaults to Russia", func(t *testing.T) {
		var got []store.City
		get(t, h, "/api/cities", 200, &got)
		if len(got) != 2 {
			t.Fatalf("got %+v", got)
		}
	})

	t.Run("genre counts", func(t *testing.T) {
		var got []store.Genre
		get(t, h, "/api/genres?country=RU", 200, &got)
		counts := map[string]int{}
		for _, g := range got {
			counts[g.Slug] = g.Count
		}
		if counts["rock"] != 2 || counts["pop"] != 1 || counts["other"] != 0 {
			t.Fatalf("got %v", counts)
		}
	})

	t.Run("city artists with genres and links", func(t *testing.T) {
		var got []struct {
			Name         string
			ForeignAgent bool `json:"foreign_agent"`
			Genres       []string
			Links        []struct{ Kind, URL string }
		}
		get(t, h, "/api/cities/1/artists", 200, &got)
		// The more popular artist comes first; pending and hidden ones are not shown.
		if len(got) != 2 || got[0].Name != "Бета" || got[1].Name != "Альфа" || !got[0].ForeignAgent || got[1].ForeignAgent {
			t.Fatalf("got %+v", got)
		}
		get(t, h, "/api/cities/1/artists?genre=rock", 200, &got)
		if len(got) != 1 || got[0].Name != "Альфа" || len(got[0].Genres) != 1 || got[0].Genres[0] != "rock" ||
			// The Instagram link is stored but must not be sent out.
			len(got[0].Links) != 1 || got[0].Links[0].Kind != "yandex" {
			t.Fatalf("got %+v", got)
		}
	})

	t.Run("bad city id", func(t *testing.T) {
		get(t, h, "/api/cities/abc/artists", 400, nil)
	})

	t.Run("city genres", func(t *testing.T) {
		near := func(a, b float64) bool { return math.Abs(a-b) < 1e-9 }

		var got store.CityGenres
		get(t, h, "/api/cities/1/genres", 200, &got)
		// Moscow has one published rock and one published pop artist. The
		// pending and the hidden one are both rock: counting either would
		// raise the total and the rock count.
		if got.Artists != 2 || len(got.Genres) != 2 {
			t.Fatalf("got %+v", got)
		}
		rock, pop := got.Genres[0], got.Genres[1]
		// Equal counts: the genre listed first comes first.
		if rock.Slug != "rock" || rock.Name != "Рок" || rock.Color != "#ff0000" || pop.Slug != "pop" {
			t.Fatalf("got %+v", got)
		}
		if rock.Count != 1 || pop.Count != 1 || !near(rock.Share, 0.5) || !near(pop.Share, 0.5) {
			t.Errorf("city counts and shares: %+v", got.Genres)
		}
		// Russia has three published artists: two rock, one pop.
		if !near(rock.CountryShare, 2.0/3) || !near(pop.CountryShare, 1.0/3) {
			t.Errorf("country shares: %+v", got.Genres)
		}

		// Kazan has rock only; genres without artists in the city are left out.
		got = store.CityGenres{}
		get(t, h, "/api/cities/2/genres", 200, &got)
		if got.Artists != 1 || len(got.Genres) != 1 || got.Genres[0].Slug != "rock" ||
			!near(got.Genres[0].Share, 1) || !near(got.Genres[0].CountryShare, 2.0/3) {
			t.Errorf("got %+v", got)
		}

		// The country share is taken from the city's own country, not from Russia.
		got = store.CityGenres{}
		get(t, h, "/api/cities/3/genres", 200, &got)
		if got.Artists != 1 || len(got.Genres) != 1 || got.Genres[0].Slug != "pop" || !near(got.Genres[0].CountryShare, 1) {
			t.Errorf("got %+v", got)
		}

		// A city without artists: an empty list, not null.
		var raw struct {
			Artists int
			Genres  json.RawMessage
		}
		get(t, h, "/api/cities/999/genres", 200, &raw)
		if raw.Artists != 0 || string(raw.Genres) != "[]" {
			t.Errorf("got %d artists, genres %s", raw.Artists, raw.Genres)
		}

		get(t, h, "/api/cities/abc/genres", 400, nil)
	})

	// Fixture years: Альфа (Moscow, rock) 1985, Бета (Moscow, pop) 2005,
	// Гамма (Kazan, rock) unknown.
	t.Run("year: cities", func(t *testing.T) {
		var got []store.City
		get(t, h, "/api/cities?country=RU&year=1990", 200, &got)
		// Kazan's only artist has no year, so the city is gone.
		if len(got) != 1 || got[0].Name != "Москва" || got[0].ArtistCount != 1 || got[0].TopGenre != "rock" {
			t.Fatalf("1990: got %+v", got)
		}
		get(t, h, "/api/cities?country=RU&year=2005", 200, &got)
		if len(got) != 1 || got[0].ArtistCount != 2 {
			t.Fatalf("2005 (the year itself counts): got %+v", got)
		}
		get(t, h, "/api/cities?country=RU&year=2005&genre=pop", 200, &got)
		if len(got) != 1 || got[0].ArtistCount != 1 || got[0].TopGenre != "pop" {
			t.Fatalf("2005 pop: got %+v", got)
		}
		// Before anyone published started: the hidden (1960) and the pending
		// (1970) artist must not bring Moscow back. An empty list, not null.
		var raw json.RawMessage
		get(t, h, "/api/cities?country=RU&year=1980", 200, &raw)
		if string(bytes.TrimSpace(raw)) != "[]" {
			t.Fatalf("1980: got %s", raw)
		}
		// An empty value is the same as no parameter.
		get(t, h, "/api/cities?country=RU&year=", 200, &got)
		if len(got) != 2 {
			t.Fatalf("empty year: got %+v", got)
		}
	})

	t.Run("year: genre counts", func(t *testing.T) {
		var got []store.Genre
		get(t, h, "/api/genres?country=RU&year=1990", 200, &got)
		counts := map[string]int{}
		for _, g := range got {
			counts[g.Slug] = g.Count
		}
		// Genres without artists stay in the list with a zero.
		if len(got) != 3 || counts["rock"] != 1 || counts["pop"] != 0 || counts["other"] != 0 {
			t.Fatalf("got %v", counts)
		}
	})

	t.Run("year: city artists", func(t *testing.T) {
		var got []struct {
			Name string
			Year *int
		}
		get(t, h, "/api/cities/1/artists", 200, &got)
		if len(got) != 2 || got[0].Year == nil || *got[0].Year != 2005 || got[1].Year == nil || *got[1].Year != 1985 {
			t.Fatalf("no year: got %+v", got)
		}
		got = nil
		get(t, h, "/api/cities/1/artists?year=1990", 200, &got)
		if len(got) != 1 || got[0].Name != "Альфа" {
			t.Fatalf("1990: got %+v", got)
		}
		got = nil
		get(t, h, "/api/cities/1/artists?year=2024&genre=pop", 200, &got)
		if len(got) != 1 || got[0].Name != "Бета" {
			t.Fatalf("2024 pop: got %+v", got)
		}
		// An unknown year is sent as null and never passes a year cut.
		got = nil
		get(t, h, "/api/cities/2/artists", 200, &got)
		if len(got) != 1 || got[0].Name != "Гамма" || got[0].Year != nil {
			t.Fatalf("Kazan: got %+v", got)
		}
		var raw json.RawMessage
		get(t, h, "/api/cities/2/artists?year=2024", 200, &raw)
		if string(bytes.TrimSpace(raw)) != "[]" {
			t.Fatalf("Kazan 2024: got %s", raw)
		}
	})

	t.Run("year: city genres", func(t *testing.T) {
		near := func(a, b float64) bool { return math.Abs(a-b) < 1e-9 }

		var got store.CityGenres
		get(t, h, "/api/cities/1/genres?year=1990", 200, &got)
		// Only Альфа had started, in Moscow and in the whole country.
		if got.Artists != 1 || len(got.Genres) != 1 || got.Genres[0].Slug != "rock" ||
			!near(got.Genres[0].Share, 1) || !near(got.Genres[0].CountryShare, 1) {
			t.Fatalf("1990: got %+v", got)
		}
		got = store.CityGenres{}
		get(t, h, "/api/cities/1/genres?year=2010", 200, &got)
		if got.Artists != 2 || len(got.Genres) != 2 || got.Genres[0].Slug != "rock" {
			t.Fatalf("2010: got %+v", got)
		}
		// Without a year rock is 2 of 3 in the country; with one, the undated
		// Гамма is out of the country too, which leaves 1 of 2.
		if !near(got.Genres[0].CountryShare, 0.5) || !near(got.Genres[1].CountryShare, 0.5) {
			t.Errorf("2010 country shares: %+v", got.Genres)
		}
		// Kazan has nobody with a year: the same answer as for an empty city.
		got = store.CityGenres{}
		get(t, h, "/api/cities/2/genres?year=2010", 200, &got)
		if got.Artists != 0 || len(got.Genres) != 0 {
			t.Errorf("Kazan 2010: got %+v", got)
		}
	})

	t.Run("bad year", func(t *testing.T) {
		for _, path := range []string{
			"/api/cities?year=abc",
			"/api/cities?year=1985.5",
			"/api/genres?year=abc",
			"/api/cities/1/artists?year=abc",
			"/api/cities/1/genres?year=abc",
		} {
			var got struct{ Error string }
			get(t, h, path, 400, &got)
			if got.Error == "" {
				t.Errorf("GET %s: no error text", path)
			}
		}
	})

	t.Run("years", func(t *testing.T) {
		type years struct {
			Min, Max       *int
			Known, Unknown int
		}
		var got years
		get(t, h, "/api/years?country=RU", 200, &got)
		// The hidden (1960) and the pending (1970) artist are not counted.
		if got.Min == nil || *got.Min != 1985 || got.Max == nil || *got.Max != 2005 || got.Known != 2 || got.Unknown != 1 {
			t.Fatalf("RU: got %+v", got)
		}
		// With a genre the span is that of the genre alone: the only dated pop artist started in 2005.
		got = years{}
		get(t, h, "/api/years?country=RU&genre=pop", 200, &got)
		if got.Min == nil || *got.Min != 2005 || *got.Max != 2005 || got.Known != 1 || got.Unknown != 0 {
			t.Fatalf("RU pop: got %+v", got)
		}
		// Rock: one dated artist (1985) and one without a year.
		got = years{}
		get(t, h, "/api/years?country=RU&genre=rock", 200, &got)
		if got.Min == nil || *got.Min != 1985 || *got.Max != 1985 || got.Known != 1 || got.Unknown != 1 {
			t.Fatalf("RU rock: got %+v", got)
		}
		// Several genres: the span covers them all.
		got = years{}
		get(t, h, "/api/years?country=RU&genre=rock,pop", 200, &got)
		if got.Min == nil || *got.Min != 1985 || *got.Max != 2005 || got.Known != 2 {
			t.Fatalf("RU rock,pop: got %+v", got)
		}
		got = years{}
		get(t, h, "/api/years?country=UZ", 200, &got)
		if got.Min == nil || *got.Min != 1990 || *got.Max != 1990 || got.Known != 1 || got.Unknown != 0 {
			t.Fatalf("UZ: got %+v", got)
		}
		// A country without dated artists: explicit nulls, not missing keys.
		var raw map[string]json.RawMessage
		get(t, h, "/api/years?country=KZ", 200, &raw)
		if string(raw["min"]) != "null" || string(raw["max"]) != "null" || string(raw["known"]) != "0" || string(raw["unknown"]) != "0" {
			t.Fatalf("KZ: got %v", raw)
		}
	})

	t.Run("places include big cities without artists", func(t *testing.T) {
		ctx := context.Background()
		_, err := st.Pool.Exec(ctx, `
			UPDATE cities SET population = 13000000 WHERE id = 1;
			UPDATE cities SET population = 50000 WHERE id = 2;
			INSERT INTO cities (id, country_code, name, lat, lon, population) VALUES (40, 'RU', 'Тихий', 60, 60, 200000);`)
		if err != nil {
			t.Fatal(err)
		}
		var got []store.City
		get(t, h, "/api/places?country=RU", 200, &got)
		// Biggest first; the small city is left out; pending and hidden artists are not counted.
		if len(got) != 2 || got[0].Name != "Москва" || got[0].ArtistCount != 2 || got[1].Name != "Тихий" || got[1].ArtistCount != 0 {
			t.Fatalf("got %+v", got)
		}
		// A city without artists still does not appear in the ordinary list.
		var cities []store.City
		get(t, h, "/api/cities?country=RU", 200, &cities)
		for _, c := range cities {
			if c.Name == "Тихий" {
				t.Fatalf("empty city in /api/cities: %+v", cities)
			}
		}
	})

	t.Run("search", func(t *testing.T) {
		var got []store.SearchHit
		get(t, h, "/api/artists?country=UZ&q=%D1%82%D0%B0%D1%88%D0%BA", 200, &got) // "ташк"
		if len(got) != 1 || got[0].CityName != "Ташкент" {
			t.Fatalf("got %+v", got)
		}
		get(t, h, "/api/artists?country=RU&q=%D1%87%D0%B5%D1%80%D0%BD", 200, &got) // "черн": pending only
		if len(got) != 0 {
			t.Fatalf("pending artist found: %+v", got)
		}
		get(t, h, "/api/artists?country=RU&q=%25%25", 200, &got) // "%%" is text, not a wildcard
		if len(got) != 0 {
			t.Fatalf("wildcard matched: %+v", got)
		}
		get(t, h, "/api/artists?country=RU&q=a", 200, &got) // too short
		if len(got) != 0 {
			t.Fatalf("got %+v", got)
		}
	})
}
