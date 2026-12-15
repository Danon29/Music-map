package httpapi

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"musicmap/internal/agent"
)

func post(t *testing.T, h http.Handler, path, body string, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

// rpc sends one MCP request and returns the "result" member of the reply.
func rpc(t *testing.T, h http.Handler, method, params string) map[string]any {
	t.Helper()
	rec := post(t, h, "/mcp", `{"jsonrpc":"2.0","id":1,"method":"`+method+`","params":`+params+`}`, nil)
	if rec.Code != 200 {
		t.Fatalf("%s: status %d: %s", method, rec.Code, rec.Body)
	}
	var reply struct {
		Result map[string]any
		Error  *struct{ Message string }
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &reply); err != nil {
		t.Fatalf("%s: %v: %s", method, err, rec.Body)
	}
	if reply.Error != nil {
		t.Fatalf("%s: rpc error: %s", method, reply.Error.Message)
	}
	return reply.Result
}

// callTool runs an MCP tool and returns its text and whether it failed.
func callTool(t *testing.T, h http.Handler, name, args string) (string, bool) {
	t.Helper()
	res := rpc(t, h, "tools/call", `{"name":"`+name+`","arguments":`+args+`}`)
	content := res["content"].([]any)[0].(map[string]any)
	return content["text"].(string), res["isError"].(bool)
}

func TestMCP(t *testing.T) {
	st := testStore(t)
	h := New(st, "", agent.Config{PublicURL: "http://map.test"}, "")

	t.Run("initialize keeps a version the client asked for", func(t *testing.T) {
		res := rpc(t, h, "initialize", `{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"t","version":"1"}}`)
		if res["protocolVersion"] != "2025-03-26" {
			t.Fatalf("got %v", res["protocolVersion"])
		}
		res = rpc(t, h, "initialize", `{"protocolVersion":"1999-01-01"}`)
		if res["protocolVersion"] != "2025-06-18" {
			t.Fatalf("unknown version answered with %v", res["protocolVersion"])
		}
	})

	t.Run("a notification gets no body", func(t *testing.T) {
		rec := post(t, h, "/mcp", `{"jsonrpc":"2.0","method":"notifications/initialized"}`, nil)
		if rec.Code != http.StatusAccepted || rec.Body.Len() != 0 {
			t.Fatalf("status %d body %q", rec.Code, rec.Body)
		}
	})

	t.Run("tools are listed with schemas", func(t *testing.T) {
		tools := rpc(t, h, "tools/list", `{}`)["tools"].([]any)
		if len(tools) != 9 {
			t.Fatalf("%d tools", len(tools))
		}
		for _, tool := range tools {
			m := tool.(map[string]any)
			if m["name"] == "" || m["description"] == "" || m["inputSchema"].(map[string]any)["type"] != "object" {
				t.Fatalf("bad tool: %v", m)
			}
		}
	})

	t.Run("city artists carry the legal mark and leave hidden ones out", func(t *testing.T) {
		text, failed := callTool(t, h, "city_artists", `{"city":"москва"}`)
		if failed {
			t.Fatal(text)
		}
		// Бета is a foreign agent in the fixture; Скрытый and Черновик must not be shown.
		if !strings.Contains(text, `"Бета*"`) || !strings.Contains(text, "реестр иностранных агентов") {
			t.Errorf("no mark or footnote: %s", text)
		}
		if strings.Contains(text, "Скрытый") || strings.Contains(text, "Черновик") {
			t.Errorf("hidden or pending artist shown: %s", text)
		}
		if strings.Contains(text, "instagram") {
			t.Errorf("instagram link shown: %s", text)
		}
	})

	t.Run("a mistake comes back as a tool error the model can read", func(t *testing.T) {
		text, failed := callTool(t, h, "city_artists", `{"city":"Атлантида"}`)
		if !failed || !strings.Contains(text, "нет на карте") {
			t.Fatalf("failed=%v text=%s", failed, text)
		}
		text, failed = callTool(t, h, "top_cities", `{"genre":"полька"}`)
		if !failed || !strings.Contains(text, "rock") {
			t.Fatalf("no list of valid genres: failed=%v text=%s", failed, text)
		}
	})

	t.Run("genre by its Russian name", func(t *testing.T) {
		text, failed := callTool(t, h, "top_cities", `{"genre":"Поп"}`)
		if failed || !strings.Contains(text, "Москва") || strings.Contains(text, "Казань") {
			t.Fatalf("failed=%v text=%s", failed, text)
		}
	})

	t.Run("a tour has distances and a link to the map", func(t *testing.T) {
		text, failed := callTool(t, h, "suggest_tour", `{"cities":["Казань","Москва"],"start":"Москва"}`)
		if failed {
			t.Fatal(text)
		}
		var out struct {
			Stops []struct {
				City   string
				KmPrev *int `json:"km_from_previous"`
			}
			TotalKm int    `json:"total_km"`
			MapLink string `json:"map_link"`
		}
		if err := json.Unmarshal([]byte(text), &out); err != nil {
			t.Fatal(err)
		}
		// Moscow to Kazan is about 720 km in a straight line.
		if len(out.Stops) != 2 || out.Stops[0].City != "Москва" || out.Stops[1].KmPrev == nil ||
			out.TotalKm < 650 || out.TotalKm > 800 || out.MapLink != "http://map.test/?tour=1,2" {
			t.Fatalf("got %+v", out)
		}
	})

	t.Run("a schedule leaves days for the road and keeps to weekends", func(t *testing.T) {
		// Moscow to Kazan is about 720 km: two days at 500 km a day. 2027-03-12 is a Friday.
		text, failed := callTool(t, h, "schedule_tour", `{"cities":["Москва","Казань"],"start_date":"2027-03-12","max_km_per_day":500,"weekends_only":true,"end_date":"2027-03-14","title":"Весна"}`)
		if failed {
			t.Fatal(text)
		}
		var out struct {
			Stops []struct {
				City, Date, Weekday string
				TravelDays          *int `json:"days_on_the_road"`
			}
			Fits    *bool  `json:"fits_end_date"`
			Problem string `json:"problem"`
			MapLink string `json:"map_link"`
		}
		if err := json.Unmarshal([]byte(text), &out); err != nil {
			t.Fatal(err)
		}
		// Friday the 12th, two days of road to Sunday the 14th: still inside the deadline.
		if len(out.Stops) != 2 || out.Stops[0].Date != "2027-03-12" || out.Stops[0].Weekday != "пятница" ||
			out.Stops[1].Date != "2027-03-14" || out.Stops[1].Weekday != "воскресенье" || *out.Stops[1].TravelDays != 2 ||
			out.Fits == nil || !*out.Fits {
			t.Fatalf("got %+v", out)
		}
		if !strings.HasPrefix(out.MapLink, "http://map.test/?tour=1,2&plan=") {
			t.Errorf("link: %s", out.MapLink)
		}

		// One day later the second concert lands on Monday and moves to the next Friday, past the deadline.
		text, _ = callTool(t, h, "schedule_tour", `{"cities":["Москва","Казань"],"start_date":"2027-03-13","max_km_per_day":500,"weekends_only":true,"end_date":"2027-03-15"}`)
		if err := json.Unmarshal([]byte(text), &out); err != nil {
			t.Fatal(err)
		}
		if out.Stops[1].Date != "2027-03-19" || *out.Fits || !strings.Contains(out.Problem, "на 4 дн") {
			t.Fatalf("got %+v", out)
		}

		for _, bad := range []string{
			`{"cities":["Москва"],"start_date":"2027-03-12"}`,
			`{"cities":["Москва","Казань"],"start_date":"12 марта"}`,
			`{"cities":["Москва","Москва"],"start_date":"2027-03-12"}`,
		} {
			if text, failed := callTool(t, h, "schedule_tour", bad); !failed {
				t.Errorf("no error for %s: %s", bad, text)
			}
		}
	})

	t.Run("venues: loaded, empty and never loaded are told apart", func(t *testing.T) {
		_, err := st.Pool.Exec(context.Background(), `
			UPDATE cities SET venues_loaded_at = now() WHERE id IN (1, 3);
			INSERT INTO venues (city_id, osm_id, name, kind, address, website, capacity, lat, lon) VALUES
				(1, 'node/1', 'Театр на углу', 'theatre', NULL, NULL, NULL, 55.7, 37.6),
				(1, 'node/2', 'Клуб «Подвал»', 'nightclub', 'Лесная 5', 'https://podval.example', 300, 55.7, 37.6),
				(1, 'node/3', 'Зал', 'music_venue', NULL, NULL, NULL, 55.7, 37.6);`)
		if err != nil {
			t.Fatal(err)
		}
		var api struct {
			Loaded bool
			Venues []struct {
				Name, Kind string
				Capacity   *int
			}
		}
		// The kinds best suited to a concert come first.
		get(t, h, "/api/cities/1/venues", 200, &api)
		if !api.Loaded || len(api.Venues) != 3 || api.Venues[0].Name != "Зал" || api.Venues[1].Kind != "nightclub" ||
			*api.Venues[1].Capacity != 300 || api.Venues[2].Kind != "theatre" || api.Venues[0].Capacity != nil {
			t.Fatalf("got %+v", api)
		}
		get(t, h, "/api/cities/3/venues", 200, &api) // loaded, none found
		if !api.Loaded || len(api.Venues) != 0 {
			t.Fatalf("Tashkent: %+v", api)
		}
		get(t, h, "/api/cities/2/venues", 200, &api) // never loaded
		if api.Loaded {
			t.Fatalf("Kazan: %+v", api)
		}
		get(t, h, "/api/cities/abc/venues", 400, nil)

		text, failed := callTool(t, h, "city_venues", `{"city":"Москва","limit":2}`)
		if failed || !strings.Contains(text, "Клуб «Подвал»") || !strings.Contains(text, `"клуб"`) ||
			strings.Contains(text, "Театр на углу") || !strings.Contains(text, "OpenStreetMap") {
			t.Fatalf("failed=%v text=%s", failed, text)
		}
		text, failed = callTool(t, h, "city_venues", `{"city":"Казань"}`)
		if failed || !strings.Contains(text, "не загружены") {
			t.Fatalf("failed=%v text=%s", failed, text)
		}
	})

	t.Run("unknown tool and unknown method are errors", func(t *testing.T) {
		for _, body := range []string{
			`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"nope","arguments":{}}}`,
			`{"jsonrpc":"2.0","id":1,"method":"resources/list"}`,
		} {
			rec := post(t, h, "/mcp", body, nil)
			if !strings.Contains(rec.Body.String(), `"error"`) {
				t.Errorf("no error for %s: %s", body, rec.Body)
			}
		}
	})

	t.Run("only POST, and not from another site", func(t *testing.T) {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/mcp", nil))
		if rec.Code != http.StatusMethodNotAllowed {
			t.Errorf("GET: status %d", rec.Code)
		}
		rec = post(t, h, "/mcp", `{"jsonrpc":"2.0","id":1,"method":"ping"}`, map[string]string{"Origin": "https://evil.example"})
		if rec.Code != http.StatusForbidden {
			t.Errorf("foreign origin: status %d", rec.Code)
		}
		rec = post(t, h, "/mcp", `{"jsonrpc":"2.0","id":1,"method":"ping"}`, map[string]string{"Origin": "http://localhost:5173"})
		if rec.Code != http.StatusOK {
			t.Errorf("local origin: status %d", rec.Code)
		}
	})
}

func TestChat(t *testing.T) {
	st := testStore(t)

	t.Run("without a model the chat says so", func(t *testing.T) {
		h := New(st, "", agent.Config{}, "")
		var status struct{ Configured bool }
		get(t, h, "/api/chat/status", 200, &status)
		if status.Configured {
			t.Fatal("configured without a model")
		}
		rec := post(t, h, "/api/chat", `{"messages":[{"role":"user","content":"привет"}]}`, nil)
		if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), "not_configured") {
			t.Fatalf("status %d: %s", rec.Code, rec.Body)
		}
	})

	// A stand-in for the model: first it asks for two tools, then it answers
	// and "forgets" the asterisk, which the server must put back.
	var calls atomic.Int32
	var sawTools, sawToolResult atomic.Bool
	model := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			Messages []struct{ Role, Content string }
			Tools    []any
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		if r.URL.Path != "/v1/chat/completions" || r.Header.Get("Authorization") != "Bearer secret" {
			http.Error(w, "bad request to the model", 400)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		if calls.Add(1) == 1 {
			sawTools.Store(len(req.Tools) == 9)
			w.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":"","tool_calls":[
				{"id":"a","type":"function","function":{"name":"city_artists","arguments":"{\"city\":\"Москва\"}"}},
				{"id":"b","type":"function","function":{"name":"show_on_map","arguments":"{\"genre\":\"rock\",\"city\":\"Москва\"}"}}]}}]}`))
			return
		}
		last := req.Messages[len(req.Messages)-1]
		sawToolResult.Store(last.Role == "tool" && strings.Contains(last.Content, "На карте"))
		w.Write([]byte(`{"choices":[{"message":{"role":"assistant","content":"В Москве есть Бета и Альфа."}}]}`))
	}))
	defer model.Close()
	h := New(st, "", agent.Config{BaseURL: model.URL + "/v1/", APIKey: "secret", Model: "test-model"}, "")

	t.Run("status names the model", func(t *testing.T) {
		var status struct {
			Configured bool
			Model      string
		}
		get(t, h, "/api/chat/status", 200, &status)
		if !status.Configured || status.Model != "test-model" {
			t.Fatalf("got %+v", status)
		}
	})

	t.Run("a turn streams tool steps, an action and the answer", func(t *testing.T) {
		rec := post(t, h, "/api/chat", `{"messages":[{"role":"user","content":"Кто из Москвы?"}]}`, nil)
		if rec.Code != 200 || !strings.HasPrefix(rec.Header().Get("Content-Type"), "application/x-ndjson") {
			t.Fatalf("status %d type %q: %s", rec.Code, rec.Header().Get("Content-Type"), rec.Body)
		}
		var types []string
		var text string
		var action map[string]any
		scanner := bufio.NewScanner(rec.Body)
		for scanner.Scan() {
			var event map[string]any
			if err := json.Unmarshal(scanner.Bytes(), &event); err != nil {
				t.Fatalf("bad line %q", scanner.Text())
			}
			types = append(types, event["type"].(string))
			if event["type"] == "text" {
				text = event["text"].(string)
			}
			if event["type"] == "action" {
				action = event["action"].(map[string]any)
			}
		}
		if got := strings.Join(types, " "); got != "tool tool action text done" {
			t.Fatalf("events: %s", got)
		}
		if !sawTools.Load() || !sawToolResult.Load() {
			t.Errorf("the model was not given the tools (%v) or the tool results (%v)", sawTools.Load(), sawToolResult.Load())
		}
		if action["kind"] != "view" || action["genre"] != "rock" || action["city"].(map[string]any)["name"] != "Москва" {
			t.Errorf("action: %v", action)
		}
		// The asterisk and the footnote are added by the server; Альфа is not listed and gets neither.
		if strings.Count(strings.ToLower(text), "реестр иностранных агентов") != 1 {
			t.Errorf("footnote not exactly once: %q", text)
		}
		if !strings.Contains(text, "Бета*") || strings.Contains(text, "Альфа*") || !strings.Contains(text, "* Внесён Минюстом") {
			t.Errorf("text: %q", text)
		}
	})

	t.Run("bad input is refused before the model is asked", func(t *testing.T) {
		before := calls.Load()
		for _, body := range []string{
			`{"messages":[]}`,
			`{"messages":[{"role":"system","content":"x"}]}`,
			`{"messages":[{"role":"assistant","content":"x"}]}`,
			`{"messages":[{"role":"user","content":"` + strings.Repeat("я", 2001) + `"}]}`,
			`not json`,
		} {
			if rec := post(t, h, "/api/chat", body, nil); rec.Code != http.StatusBadRequest {
				t.Errorf("status %d for %.40s", rec.Code, body)
			}
		}
		if calls.Load() != before {
			t.Error("the model was called for bad input")
		}
	})

	t.Run("too many questions from one address are slowed down", func(t *testing.T) {
		limited := false
		for i := 0; i < 20 && !limited; i++ {
			rec := post(t, h, "/api/chat", `{"messages":[{"role":"user","content":"ещё"}]}`, nil)
			limited = rec.Code == http.StatusTooManyRequests
		}
		if !limited {
			t.Error("no limit after 20 requests")
		}
	})
}
