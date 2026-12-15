package httpapi

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	"musicmap/internal/store"
)

// Which sites a link of each kind may point to. An application is written by
// a stranger, and a "ВКонтакте" button must not lead somewhere else. Instagram
// and Facebook are not accepted at all. "site" may be any http(s) address.
var linkHosts = map[string][]string{
	"yandex":   {"music.yandex.ru", "music.yandex.com"},
	"vk":       {"vk.com", "vk.ru"},
	"telegram": {"t.me"},
	"youtube":  {"youtube.com", "youtu.be"},
	"spotify":  {"open.spotify.com"},
	"bandcamp": {"bandcamp.com"},
	"site":     nil,
}

const (
	applicationsPerHour = 5
	maxLinkLen          = 300
)

// applications takes artists' own requests to be put on the map and lets a
// moderator publish or reject them.
type applications struct {
	st *store.Store
	// adminToken guards moderation; empty turns moderation off.
	adminToken string

	mu   sync.Mutex
	hits map[string][]time.Time
}

type fieldError struct{ field, message string }

func (e *fieldError) Error() string { return e.message }

func invalid(field, format string, a ...any) error {
	return &fieldError{field, fmt.Sprintf(format, a...)}
}

func (h *applications) create(w http.ResponseWriter, r *http.Request) {
	ip := clientIP(r)
	if h.limited(ip) {
		writeJSON(w, http.StatusTooManyRequests, map[string]string{
			"error": "rate_limited", "message": "Слишком много заявок с одного адреса. Попробуйте через час.",
		})
		return
	}
	var in struct {
		Name          string            `json:"name"`
		Kind          string            `json:"kind"`
		CityID        int64             `json:"city_id"`
		Genres        []string          `json:"genres"`
		Year          *int              `json:"year"`
		Description   string            `json:"description"`
		Contact       string            `json:"contact"`
		Links         map[string]string `json:"links"`
		OpenToSupport bool              `json:"open_to_support"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32<<10)).Decode(&in); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid", "message": "Заявка не разобрана."})
		return
	}
	app := store.Application{
		Name: clean(in.Name), Kind: in.Kind, CityID: in.CityID, Year: in.Year,
		Description: clean(in.Description), Contact: clean(in.Contact),
		Links: map[string]string{}, OpenToSupport: in.OpenToSupport,
	}
	err := func() error {
		if n := utf8.RuneCountInString(app.Name); n < 2 || n > 80 {
			return invalid("name", "Название должно быть от 2 до 80 символов.")
		}
		if app.Kind != "group" && app.Kind != "person" {
			return invalid("kind", "Укажите, группа это или сольный исполнитель.")
		}
		if app.CityID <= 0 {
			return invalid("city_id", "Выберите город из списка.")
		}
		seen := map[string]bool{}
		for _, slug := range in.Genres {
			if slug = strings.TrimSpace(slug); slug != "" && !seen[slug] {
				seen[slug] = true
				app.Genres = append(app.Genres, slug)
			}
		}
		if len(app.Genres) < 1 || len(app.Genres) > 4 {
			return invalid("genres", "Выберите от одного до четырёх жанров.")
		}
		if app.Year != nil && (*app.Year < 1900 || *app.Year > time.Now().Year()) {
			return invalid("year", "Год должен быть от 1900 до текущего.")
		}
		if utf8.RuneCountInString(app.Description) > 300 {
			return invalid("description", "Описание должно быть не длиннее 300 символов.")
		}
		if n := utf8.RuneCountInString(app.Contact); n < 3 || n > 120 {
			return invalid("contact", "Укажите, как с вами связаться: от 3 до 120 символов.")
		}
		for kind, raw := range in.Links {
			raw = strings.TrimSpace(raw)
			if raw == "" {
				continue
			}
			hosts, known := linkHosts[kind]
			if !known {
				return invalid("links."+kind, "Такие ссылки не принимаются.")
			}
			u, err := url.Parse(raw)
			if err != nil || len(raw) > maxLinkLen || (u.Scheme != "https" && u.Scheme != "http") || !strings.Contains(u.Host, ".") {
				return invalid("links."+kind, "Нужен полный адрес, начиная с https://")
			}
			if hosts != nil && !hostAllowed(u.Hostname(), hosts) {
				return invalid("links."+kind, "Ссылка должна вести на %s.", hosts[0])
			}
			app.Links[kind] = raw
		}
		return nil
	}()
	var fe *fieldError
	if errors.As(err, &fe) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid", "message": fe.message, "field": fe.field})
		return
	}

	id, err := h.st.CreateApplication(r.Context(), app)
	switch {
	case errors.Is(err, store.ErrNoCity):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid", "field": "city_id", "message": "Такого города нет на карте. Выберите город из списка."})
	case errors.Is(err, store.ErrBadGenre):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "invalid", "field": "genres", "message": "Одного из выбранных жанров нет на карте."})
	case errors.Is(err, store.ErrDuplicate):
		writeJSON(w, http.StatusConflict, map[string]string{"error": "duplicate", "message": "Артист с таким названием в этом городе уже есть на карте или ждёт проверки."})
	case err != nil:
		respond(w, nil, err)
	default:
		h.record(ip)
		writeJSON(w, http.StatusCreated, map[string]int64{"id": id})
	}
}

// clean trims the text and drops control characters, line breaks included:
// every field of an application is a single line or a short paragraph.
func clean(s string) string {
	s = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return ' '
		}
		return r
	}, s)
	return strings.Join(strings.Fields(s), " ")
}

func hostAllowed(host string, allowed []string) bool {
	host = strings.ToLower(strings.TrimPrefix(strings.ToLower(host), "www."))
	for _, a := range allowed {
		if host == a || strings.HasSuffix(host, "."+a) {
			return true
		}
	}
	return false
}

// moderator wraps a handler that only the holder of the admin token may call.
func (h *applications) moderator(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if h.adminToken == "" {
			// Moderation is off: the routes do not exist as far as anyone can tell.
			http.NotFound(w, r)
			return
		}
		token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if !ok || subtle.ConstantTimeCompare([]byte(token), []byte(h.adminToken)) != 1 {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
			return
		}
		next(w, r)
	}
}

func (h *applications) list(w http.ResponseWriter, r *http.Request) {
	v, err := h.st.PendingApplications(r.Context())
	respond(w, v, err)
}

func (h *applications) decide(approve bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, err := strconv.ParseInt(chi.URLParam(r, "id"), 10, 64)
		if err != nil {
			http.Error(w, `{"error":"bad id"}`, http.StatusBadRequest)
			return
		}
		var found bool
		status := "rejected"
		if approve {
			status = "published"
			found, err = h.st.ApproveApplication(r.Context(), id)
		} else {
			found, err = h.st.RejectApplication(r.Context(), id)
		}
		switch {
		case err != nil:
			respond(w, nil, err)
		case !found:
			writeJSON(w, http.StatusNotFound, map[string]string{"error": "not_found"})
		default:
			writeJSON(w, http.StatusOK, map[string]string{"status": status})
		}
	}
}

// The form is open to anyone, so one address may leave only a few
// applications an hour. Only accepted applications count: someone correcting
// mistakes in the form must not lock themselves out.

func (h *applications) limited(ip string) bool {
	now := time.Now()
	h.mu.Lock()
	defer h.mu.Unlock()
	recent := h.hits[ip][:0]
	for _, t := range h.hits[ip] {
		if now.Sub(t) < time.Hour {
			recent = append(recent, t)
		}
	}
	h.hits[ip] = recent
	return len(recent) >= applicationsPerHour
}

func (h *applications) record(ip string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.hits[ip] = append(h.hits[ip], time.Now())
}

func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
