// Package httpapi exposes the store over HTTP.
package httpapi

import (
	"encoding/json"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"

	"musicmap/internal/agent"
	"musicmap/internal/store"
)

// New builds the router. If staticDir is not empty, the built frontend is
// served from it, with index.html as the fallback for client-side routes.
// adminToken guards the moderation of applications; empty turns moderation off.
func New(st *store.Store, staticDir string, ai agent.Config, adminToken string) http.Handler {
	r := chi.NewRouter()
	r.Use(middleware.Recoverer)
	r.Use(cors)
	r.Use(middleware.Compress(5))

	r.Route("/api", func(r chi.Router) {
		r.Get("/countries", func(w http.ResponseWriter, r *http.Request) {
			v, err := st.Countries(r.Context())
			respond(w, v, err)
		})
		r.Get("/genres", func(w http.ResponseWriter, r *http.Request) {
			year, ok := yearParam(w, r)
			if !ok {
				return
			}
			v, err := st.Genres(r.Context(), country(r), year)
			respond(w, v, err)
		})
		r.Get("/years", func(w http.ResponseWriter, r *http.Request) {
			v, err := st.Years(r.Context(), country(r), r.URL.Query().Get("genre"))
			respond(w, v, err)
		})
		r.Get("/cities", func(w http.ResponseWriter, r *http.Request) {
			year, ok := yearParam(w, r)
			if !ok {
				return
			}
			v, err := st.Cities(r.Context(), country(r), r.URL.Query().Get("genre"), year)
			respond(w, v, err)
		})
		r.Get("/cities/{id}/artists", func(w http.ResponseWriter, r *http.Request) {
			id, err := strconv.ParseInt(chi.URLParam(r, "id"), 10, 64)
			if err != nil {
				http.Error(w, `{"error":"bad city id"}`, http.StatusBadRequest)
				return
			}
			year, ok := yearParam(w, r)
			if !ok {
				return
			}
			v, err := st.CityArtists(r.Context(), id, r.URL.Query().Get("genre"), year)
			respond(w, v, err)
		})
		r.Get("/cities/{id}/genres", func(w http.ResponseWriter, r *http.Request) {
			id, err := strconv.ParseInt(chi.URLParam(r, "id"), 10, 64)
			if err != nil {
				http.Error(w, `{"error":"bad city id"}`, http.StatusBadRequest)
				return
			}
			year, ok := yearParam(w, r)
			if !ok {
				return
			}
			v, err := st.CityGenres(r.Context(), id, year)
			respond(w, v, err)
		})
		r.Get("/cities/{id}/venues", func(w http.ResponseWriter, r *http.Request) {
			id, err := strconv.ParseInt(chi.URLParam(r, "id"), 10, 64)
			if err != nil {
				http.Error(w, `{"error":"bad city id"}`, http.StatusBadRequest)
				return
			}
			v, err := st.CityVenues(r.Context(), id)
			respond(w, v, err)
		})
		r.Get("/places", func(w http.ResponseWriter, r *http.Request) {
			v, err := st.Places(r.Context(), country(r))
			respond(w, v, err)
		})
		r.Get("/artists", func(w http.ResponseWriter, r *http.Request) {
			q := strings.TrimSpace(r.URL.Query().Get("q"))
			if len([]rune(q)) < 2 {
				respond(w, []store.SearchHit{}, nil)
				return
			}
			v, err := st.SearchArtists(r.Context(), country(r), q)
			respond(w, v, err)
		})
	})

	// The AI side: the tools as an MCP server for outside agents, and the
	// assistant behind the chat window.
	tools := agent.NewTools(st, ai.PublicURL)
	chat := agent.NewChat(ai, tools)
	// Artists' own applications to the map, and their moderation.
	apps := &applications{st: st, adminToken: adminToken, hits: map[string][]time.Time{}}
	r.Post("/api/applications", apps.create)
	r.Get("/api/admin/applications", apps.moderator(apps.list))
	r.Post("/api/admin/applications/{id}/approve", apps.moderator(apps.decide(true)))
	r.Post("/api/admin/applications/{id}/reject", apps.moderator(apps.decide(false)))

	r.HandleFunc("/mcp", tools.MCP)
	r.Get("/api/chat/status", chat.Status)
	r.Post("/api/chat", chat.Handle)

	if staticDir != "" {
		r.NotFound(spa(staticDir))
	}
	return r
}

// cors lets a copy of the site served from another address call the API:
// the frontend may live on a static hosting while this server runs
// elsewhere. Nothing here depends on cookies, so any origin is allowed; the
// moderation routes are guarded by their token, and /mcp checks the origin
// itself.
func cors(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			w.Header().Set("Access-Control-Allow-Origin", "*")
			if r.Method == http.MethodOptions {
				w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
				w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
				w.Header().Set("Access-Control-Max-Age", "600")
				w.WriteHeader(http.StatusNoContent)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func country(r *http.Request) string {
	c := strings.ToUpper(r.URL.Query().Get("country"))
	if c == "" {
		return "RU"
	}
	return c
}

// yearParam reads the optional "year" of the time machine. Nil means no year
// was given and every artist counts. A year that is not an integer is
// answered with 400 here, and ok is false.
func yearParam(w http.ResponseWriter, r *http.Request) (year *int, ok bool) {
	s := r.URL.Query().Get("year")
	if s == "" {
		return nil, true
	}
	// 32 bits: the column is a Postgres int.
	n, err := strconv.ParseInt(s, 10, 32)
	if err != nil {
		http.Error(w, `{"error":"bad year"}`, http.StatusBadRequest)
		return nil, false
	}
	y := int(n)
	return &y, true
}

func respond(w http.ResponseWriter, v any, err error) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if err != nil {
		log.Printf("api error: %v", err)
		w.WriteHeader(http.StatusInternalServerError)
		w.Write([]byte(`{"error":"internal error"}`))
		return
	}
	json.NewEncoder(w).Encode(v)
}

func spa(dir string) http.HandlerFunc {
	files := http.FileServer(http.Dir(dir))
	return func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			http.NotFound(w, r)
			return
		}
		p := filepath.Join(dir, filepath.Clean("/"+r.URL.Path))
		if st, err := os.Stat(p); err != nil || st.IsDir() {
			http.ServeFile(w, r, filepath.Join(dir, "index.html"))
			return
		}
		files.ServeHTTP(w, r)
	}
}
