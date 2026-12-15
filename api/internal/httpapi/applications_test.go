package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"musicmap/internal/agent"
	"musicmap/internal/store"
)

func TestApplications(t *testing.T) {
	st := testStore(t)
	h := New(st, "", agent.Config{PublicURL: "http://map.test"}, "s3cret-token")
	// The fixture gives its artists fixed ids; new ones must not collide with them.
	if _, err := st.Pool.Exec(context.Background(), `SELECT setval('artists_id_seq', 100)`); err != nil {
		t.Fatal(err)
	}

	apply := func(body string) (int, map[string]any) {
		t.Helper()
		rec := post(t, h, "/api/applications", body, nil)
		var out map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Code, out
	}
	admin := func(method, path, token string) (int, string) {
		t.Helper()
		req := httptest.NewRequest(method, path, nil)
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec.Code, rec.Body.String()
	}
	const good = `{"name":"  Новые  Люди ","kind":"group","city_id":2,"genres":["rock","pop","rock"],"year":2021,
		"description":"Играем\nгромко","contact":"band@example.com",
		"links":{"vk":"https://vk.com/newpeople","telegram":"","site":"http://newpeople.example"},"open_to_support":true}`

	t.Run("bad applications are refused with the field named", func(t *testing.T) {
		for field, body := range map[string]string{
			"name":        `{"name":"Я","kind":"group","city_id":2,"genres":["rock"],"contact":"a@b.c"}`,
			"kind":        `{"name":"Имя","kind":"robot","city_id":2,"genres":["rock"],"contact":"a@b.c"}`,
			"city_id":     `{"name":"Имя","kind":"group","city_id":999,"genres":["rock"],"contact":"a@b.c"}`,
			"genres":      `{"name":"Имя","kind":"group","city_id":2,"genres":[],"contact":"a@b.c"}`,
			"year":        `{"name":"Имя","kind":"group","city_id":2,"genres":["rock"],"year":1500,"contact":"a@b.c"}`,
			"contact":     `{"name":"Имя","kind":"group","city_id":2,"genres":["rock"],"contact":""}`,
			"description": `{"name":"Имя","kind":"group","city_id":2,"genres":["rock"],"contact":"a@b.c","description":"` + strings.Repeat("я", 301) + `"}`,
			// A "ВКонтакте" link must lead to ВКонтакте, and Instagram is not taken at all.
			"links.vk":        `{"name":"Имя","kind":"group","city_id":2,"genres":["rock"],"contact":"a@b.c","links":{"vk":"https://evil.example/vk.com"}}`,
			"links.site":      `{"name":"Имя","kind":"group","city_id":2,"genres":["rock"],"contact":"a@b.c","links":{"site":"javascript:alert(1)"}}`,
			"links.instagram": `{"name":"Имя","kind":"group","city_id":2,"genres":["rock"],"contact":"a@b.c","links":{"instagram":"https://instagram.com/x"}}`,
		} {
			code, out := apply(body)
			if code != http.StatusBadRequest || out["field"] != field || out["message"] == "" {
				t.Errorf("%s: status %d, %v", field, code, out)
			}
		}
		if code, out := apply(`{"name":"Имя","kind":"group","city_id":2,"genres":["nosuch"],"contact":"a@b.c"}`); code != 400 || out["field"] != "genres" {
			t.Errorf("unknown genre: %d %v", code, out)
		}
	})

	var id string
	t.Run("a good application waits for moderation, unseen", func(t *testing.T) {
		code, out := apply(good)
		if code != http.StatusCreated {
			t.Fatalf("status %d: %v", code, out)
		}
		var cities []store.City
		get(t, h, "/api/cities?country=RU", 200, &cities)
		for _, c := range cities {
			if c.Name == "Казань" && c.ArtistCount != 1 {
				t.Errorf("a pending artist is counted: %+v", c)
			}
		}
		var hits []store.SearchHit
		get(t, h, "/api/artists?country=RU&q=%D0%BD%D0%BE%D0%B2%D1%8B%D0%B5", 200, &hits) // "новые"
		if len(hits) != 0 {
			t.Errorf("a pending artist is found: %+v", hits)
		}
		// The same name in the same city again is a duplicate, whatever the case.
		if code, out := apply(strings.Replace(good, "Новые  Люди", "НОВЫЕ ЛЮДИ", 1)); code != http.StatusConflict || out["error"] != "duplicate" {
			t.Errorf("duplicate: %d %v", code, out)
		}
	})

	t.Run("moderation needs the token", func(t *testing.T) {
		for _, token := range []string{"", "wrong", "s3cret-toke"} {
			if code, _ := admin(http.MethodGet, "/api/admin/applications", token); code != http.StatusUnauthorized {
				t.Errorf("token %q: status %d", token, code)
			}
			if code, _ := admin(http.MethodPost, "/api/admin/applications/1/approve", token); code != http.StatusUnauthorized {
				t.Errorf("approve with token %q: status %d", token, code)
			}
		}
		// With no token configured the routes do not exist.
		off := New(st, "", agent.Config{}, "")
		req := httptest.NewRequest(http.MethodGet, "/api/admin/applications", nil)
		req.Header.Set("Authorization", "Bearer ")
		rec := httptest.NewRecorder()
		off.ServeHTTP(rec, req)
		if rec.Code != http.StatusNotFound {
			t.Errorf("moderation off: status %d", rec.Code)
		}
	})

	t.Run("the moderator sees the application cleaned up", func(t *testing.T) {
		code, body := admin(http.MethodGet, "/api/admin/applications", "s3cret-token")
		if code != 200 {
			t.Fatalf("status %d: %s", code, body)
		}
		var list []struct {
			ID            int64
			Name, Kind    string
			CityName      string `json:"city_name"`
			Genres        []string
			Year          *int
			Description   string
			Contact       string
			Links         []struct{ Kind, URL string }
			OpenToSupport bool `json:"open_to_support"`
		}
		if err := json.Unmarshal([]byte(body), &list); err != nil {
			t.Fatal(err)
		}
		// The fixture's own pending artist (Черновик) is listed too, first: it is older.
		if len(list) != 2 {
			t.Fatalf("got %s", body)
		}
		a := list[1]
		if a.Name != "Новые Люди" || a.CityName != "Казань" || len(a.Genres) != 2 || *a.Year != 2021 ||
			a.Description != "Играем громко" || a.Contact != "band@example.com" || !a.OpenToSupport || len(a.Links) != 2 {
			t.Fatalf("got %+v", a)
		}
		id = jsonNumber(a.ID)
	})

	t.Run("approval puts the artist on the map", func(t *testing.T) {
		if code, body := admin(http.MethodPost, "/api/admin/applications/"+id+"/approve", "s3cret-token"); code != 200 || !strings.Contains(body, "published") {
			t.Fatalf("status %d: %s", code, body)
		}
		var artists []struct {
			Name          string
			OpenToSupport bool `json:"open_to_support"`
		}
		get(t, h, "/api/cities/2/artists", 200, &artists)
		if len(artists) != 2 || artists[1].Name != "Новые Люди" || !artists[1].OpenToSupport {
			t.Fatalf("got %+v", artists)
		}
		// Approving twice, or an artist that is not pending, finds nothing.
		if code, _ := admin(http.MethodPost, "/api/admin/applications/"+id+"/approve", "s3cret-token"); code != http.StatusNotFound {
			t.Errorf("second approval: status %d", code)
		}
	})

	t.Run("a willing group comes first as a support act", func(t *testing.T) {
		// Гамма is the older, better known group of Kazan; Новые Люди asked to open.
		text, failed := callTool(t, h, "suggest_tour", `{"cities":["Москва","Казань"]}`)
		if failed {
			t.Fatal(text)
		}
		if i, j := strings.Index(text, "Новые Люди"), strings.Index(text, "Гамма"); i < 0 || j < 0 || i > j || !strings.Contains(text, "готовы играть на разогреве") {
			t.Fatalf("order or mark wrong: %s", text)
		}
	})

	t.Run("rejection deletes only a pending application", func(t *testing.T) {
		// Альфа (id 1) is published: it cannot be removed through moderation.
		if code, _ := admin(http.MethodPost, "/api/admin/applications/1/reject", "s3cret-token"); code != http.StatusNotFound {
			t.Errorf("rejecting a published artist: status %d", code)
		}
		// Черновик (id 5) is the fixture's pending artist.
		if code, body := admin(http.MethodPost, "/api/admin/applications/5/reject", "s3cret-token"); code != 200 || !strings.Contains(body, "rejected") {
			t.Fatalf("status %d: %s", code, body)
		}
		if _, body := admin(http.MethodGet, "/api/admin/applications", "s3cret-token"); strings.TrimSpace(body) != "[]" {
			t.Errorf("still pending: %s", body)
		}
		var artists []struct{ Name string }
		get(t, h, "/api/cities/1/artists", 200, &artists)
		if len(artists) != 2 {
			t.Errorf("Moscow changed: %+v", artists)
		}
	})

	t.Run("too many applications from one address are refused", func(t *testing.T) {
		// One was accepted above; four more fit into the hour, the next does not.
		// The refused ones earlier in this test did not count.
		for i, want := range []int{201, 201, 201, 201, 429, 429} {
			code, out := apply(fmt.Sprintf(`{"name":"Группа %d","kind":"group","city_id":2,"genres":["rock"],"contact":"a@b.c"}`, i))
			if code != want {
				t.Fatalf("application %d: status %d, want %d: %v", i, code, want, out)
			}
		}
	})
}

func jsonNumber(n int64) string {
	b, _ := json.Marshal(n)
	return string(b)
}
