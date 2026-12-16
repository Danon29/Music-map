package agent

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// Config says which language model the assistant uses. Any service with an
// OpenAI-compatible chat-completions API and tool calling fits: a hosted
// one, or a local model behind Ollama.
type Config struct {
	// BaseURL ends before "/chat/completions", e.g. "https://openrouter.ai/api/v1".
	BaseURL string
	// APIKey may be empty for a local model.
	APIKey string
	Model  string
	// PublicURL is the address of the site, for links given to outside agents.
	PublicURL string
}

func (c Config) configured() bool { return c.BaseURL != "" && c.Model != "" }

const (
	maxMessages   = 20
	maxMessageLen = 2000
	// How many times the model may call tools before it must answer.
	maxRounds = 6
	// A tool result longer than this is cut: small models lose the thread in long inputs.
	maxToolResult = 6000

	// Per address. Behind a tunnel every visitor arrives from the same local
	// address, so the limit is shared and has to leave room for several people.
	requestsPerWindow = 60
	rateWindow        = 5 * time.Minute
)

const systemPrompt = `Ты — ассистент сайта «Музыкальная карта России». На карте артисты и группы по городам России, их жанры и ссылки на музыку; есть планировщик тура.

Правила:
- Любые факты об артистах, городах, жанрах и расстояниях бери только из инструментов. Не называй артистов, которых инструменты не вернули, и не придумывай ссылки.
- Если просят маршрут или тур — вызови suggest_tour: он строит маршрут и сразу показывает его на карте.
- Если спрашивают, где выступить, про площадки, клубы или залы — вызови city_venues. Цены аренды и вместимость не называй, если их нет в данных: скажи, что их нужно уточнить у площадки.
- Если просят расписание, даты или календарь тура — вызови schedule_tour с городами в нужном порядке. Если порядок ещё не выбран, сначала suggest_tour, затем schedule_tour с его городами. Сегодняшнюю дату не выдумывай: если год или дата начала не названы, спроси. Если просят что-то показать на карте — вызови show_on_map.
- Если в имени артиста стоит звёздочка (например «Земфира*»), обязательно сохрани её и в конце ответа приведи сноску из поля note.
- ` + placeMeaning + ` Не утверждай, что артист живёт или сейчас работает в городе.
- Отвечай по-русски, коротко и по делу: несколько предложений или короткий список. Можно выделять **жирным**, делать списки через «- » и давать ссылки в виде [текст](адрес). Таблицы и заголовки не используй.
- Сноску к звёздочке пиши один раз в самом конце, отдельной строкой, начиная с «* ». Курсив не используй.
- На вопросы не о музыке, городах и турах отвечай одной фразой, что помогаешь только с музыкальной картой.
- Если инструмент вернул ошибку, исправь вызов. Если данных нет — так и скажи.`

type chatMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

// The wire format of an OpenAI-compatible chat-completions API.
type llmMessage struct {
	Role       string        `json:"role"`
	Content    string        `json:"content"`
	ToolCalls  []llmToolCall `json:"tool_calls,omitempty"`
	ToolCallID string        `json:"tool_call_id,omitempty"`
}

type llmToolCall struct {
	ID       string `json:"id"`
	Type     string `json:"type"`
	Function struct {
		Name      string `json:"name"`
		Arguments string `json:"arguments"`
	} `json:"function"`
}

// Chat is the assistant behind the chat window.
type Chat struct {
	cfg    Config
	tools  *Tools
	client *http.Client

	mu   sync.Mutex
	hits map[string][]time.Time // recent requests per visitor address
}

func NewChat(cfg Config, tools *Tools) *Chat {
	cfg.BaseURL = strings.TrimRight(cfg.BaseURL, "/")
	return &Chat{cfg: cfg, tools: tools, client: &http.Client{Timeout: 90 * time.Second}, hits: map[string][]time.Time{}}
}

// Status tells the chat window whether a model is set up.
func (c *Chat) Status(w http.ResponseWriter, _ *http.Request) {
	model := ""
	if c.cfg.configured() {
		model = c.cfg.Model
	}
	writeJSON(w, http.StatusOK, schema{"configured": c.cfg.configured(), "model": model})
}

// Handle answers one turn of the conversation as a stream of JSON lines.
func (c *Chat) Handle(w http.ResponseWriter, r *http.Request) {
	if !c.cfg.configured() {
		writeJSON(w, http.StatusServiceUnavailable, schema{
			"error":   "not_configured",
			"message": "Ассистент не настроен: на сервере не задана языковая модель.",
		})
		return
	}
	if !c.allow(clientIP(r)) {
		writeJSON(w, http.StatusTooManyRequests, schema{
			"error":   "rate_limited",
			"message": "Слишком много вопросов подряд. Подождите пару минут и попробуйте снова.",
		})
		return
	}
	var in struct {
		Messages []chatMessage `json:"messages"`
		Context  screenContext `json:"context"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&in); err != nil {
		writeJSON(w, http.StatusBadRequest, schema{"error": "bad_request", "message": "Запрос не разобран."})
		return
	}
	if problem := checkMessages(in.Messages); problem != "" {
		writeJSON(w, http.StatusBadRequest, schema{"error": "bad_request", "message": problem})
		return
	}

	w.Header().Set("Content-Type", "application/x-ndjson")
	w.Header().Set("Cache-Control", "no-store")
	// Without this a proxy in front may hold the lines back until the end.
	w.Header().Set("X-Accel-Buffering", "no")
	flusher, _ := w.(http.Flusher)
	emit := func(event schema) {
		if err := json.NewEncoder(w).Encode(event); err == nil && flusher != nil {
			flusher.Flush()
		}
	}

	if err := c.run(r.Context(), in.Messages, c.describe(r.Context(), in.Context), emit); err != nil {
		if r.Context().Err() != nil {
			return // the visitor pressed stop or left
		}
		log.Printf("chat: %v", err)
		emit(schema{"type": "error", "message": "Не удалось получить ответ от модели. Попробуйте ещё раз чуть позже."})
	}
	emit(schema{"type": "done"})
}

// screenContext is what the visitor has on screen when asking, so that
// "поставь даты на мой маршрут" can refer to it. Only ids and codes come
// from the browser; the names put before the model are read from the database.
type screenContext struct {
	TourCityIDs []int64 `json:"tour_city_ids"`
	Genre       string  `json:"genre"`
	Year        int     `json:"year"`
}

// describe turns the screen context into a note for the system prompt.
// Anything it cannot confirm in the database is left out.
func (c *Chat) describe(ctx context.Context, sc screenContext) string {
	var lines []string
	// The filter may hold several genres, joined with commas.
	var titles []string
	for _, slug := range strings.Split(sc.Genre, ",") {
		if _, title, err := c.tools.genre(ctx, slug); err == nil && title != "" && len(titles) < 12 {
			titles = append(titles, "«"+title+"»")
		}
	}
	if len(titles) == 1 {
		lines = append(lines, "выбран жанр "+titles[0])
	} else if len(titles) > 1 {
		lines = append(lines, "выбраны жанры "+strings.Join(titles, ", "))
	}
	if sc.Year > 0 && sc.Year < 3000 {
		lines = append(lines, fmt.Sprintf("«машина времени» стоит на %d годе", sc.Year))
	}
	if n := len(sc.TourCityIDs); n > 0 && n <= 12 {
		if cities, err := c.tools.st.CitiesByID(ctx, sc.TourCityIDs); err == nil && len(cities) > 0 {
			names := make([]string, len(cities))
			for i, city := range cities {
				names[i] = city.Name
			}
			lines = append(lines, "в планировщике тура маршрут по порядку: "+strings.Join(names, ", "))
		}
	}
	if len(lines) == 0 {
		return ""
	}
	return "\n\nСейчас у пользователя на экране: " + strings.Join(lines, "; ") + ". Если он говорит «мой маршрут» или «этот тур», речь об этих городах."
}

func checkMessages(messages []chatMessage) string {
	if len(messages) == 0 || len(messages) > maxMessages {
		return fmt.Sprintf("В разговоре должно быть от 1 до %d сообщений.", maxMessages)
	}
	for _, m := range messages {
		if m.Role != "user" && m.Role != "assistant" {
			return "Неизвестная роль сообщения."
		}
		if strings.TrimSpace(m.Content) == "" || utf8.RuneCountInString(m.Content) > maxMessageLen {
			return fmt.Sprintf("Сообщение должно быть не пустым и не длиннее %d символов.", maxMessageLen)
		}
	}
	if messages[len(messages)-1].Role != "user" {
		return "Последнее сообщение должно быть вопросом пользователя."
	}
	return ""
}

// run is the agent loop: ask the model, run the tools it asks for, repeat
// until it answers in words.
func (c *Chat) run(ctx context.Context, history []chatMessage, onScreen string, emit func(schema)) error {
	messages := []llmMessage{{Role: "system", Content: systemPrompt + onScreen}}
	for _, m := range history {
		messages = append(messages, llmMessage{Role: m.Role, Content: m.Content})
	}
	// Footnotes owed for the artists the tools named in this turn.
	marked := map[string]string{}

	for round := 0; round < maxRounds; round++ {
		// In the last round the model gets no tools, so it has to answer.
		reply, err := c.complete(ctx, messages, round < maxRounds-1)
		if err != nil {
			return err
		}
		if len(reply.ToolCalls) == 0 {
			text := strings.TrimSpace(reply.Content)
			if text == "" {
				return errors.New("the model returned an empty answer")
			}
			emit(schema{"type": "text", "text": withFootnotes(text, marked)})
			return nil
		}

		messages = append(messages, reply)
		for _, call := range reply.ToolCalls {
			content := c.runTool(ctx, call, marked, emit)
			messages = append(messages, llmMessage{Role: "tool", ToolCallID: call.ID, Content: content})
		}
	}
	return errors.New("the model kept calling tools")
}

// runTool runs one tool call and returns what the model reads as its result.
func (c *Chat) runTool(ctx context.Context, call llmToolCall, marked map[string]string, emit func(schema)) string {
	tool, ok := c.tools.Find(call.Function.Name)
	if !ok {
		return `{"error":"такого инструмента нет"}`
	}
	emit(schema{"type": "tool", "name": tool.Name, "title": tool.Title})

	result, err := tool.Run(ctx, json.RawMessage(call.Function.Arguments))
	if err != nil {
		var mistake *UserError
		if errors.As(err, &mistake) {
			return mustJSON(schema{"error": mistake.Error()})
		}
		log.Printf("chat tool %s: %v", tool.Name, err)
		return `{"error":"инструмент не сработал"}`
	}
	for name, note := range result.Marked {
		marked[name] = note
	}
	if result.Action != nil {
		emit(schema{"type": "action", "action": result.Action})
	}
	out := mustJSON(result.Data)
	if len(out) > maxToolResult {
		out = out[:maxToolResult] + "… (обрезано)"
	}
	return out
}

func mustJSON(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		return `{"error":"результат не удалось записать"}`
	}
	return string(b)
}

// withFootnotes enforces the legal mark whatever the model wrote: every
// listed artist named in the answer gets an asterisk, and the footnote for
// it is added if the model left it out.
func withFootnotes(text string, marked map[string]string) string {
	var notes []string
	for name, note := range marked {
		if !strings.Contains(text, name) {
			continue
		}
		// Add the asterisk where the name stands without one.
		text = strings.ReplaceAll(text, name+"*", "\x00")
		text = strings.ReplaceAll(text, name, name+"*")
		text = strings.ReplaceAll(text, "\x00", name+"*")
		// The model often writes the footnote itself, in its own case and
		// punctuation; a second copy would only clutter the answer.
		if !strings.Contains(strings.ToLower(text), strings.ToLower(strings.TrimRight(note, "."))) {
			already := false
			for _, n := range notes {
				already = already || n == note
			}
			if !already {
				notes = append(notes, note)
			}
		}
	}
	for _, note := range notes {
		text += "\n\n* " + note
	}
	return text
}

// complete makes one call to the model.
func (c *Chat) complete(ctx context.Context, messages []llmMessage, withTools bool) (llmMessage, error) {
	payload := schema{"model": c.cfg.Model, "messages": messages, "temperature": 0.2}
	if withTools {
		tools := make([]schema, 0, len(c.tools.list))
		for _, t := range c.tools.list {
			tools = append(tools, schema{
				"type":     "function",
				"function": schema{"name": t.Name, "description": t.Description, "parameters": t.Schema},
			})
		}
		payload["tools"] = tools
		payload["tool_choice"] = "auto"
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return llmMessage{}, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.cfg.BaseURL+"/chat/completions", bytes.NewReader(body))
	if err != nil {
		return llmMessage{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	if c.cfg.APIKey != "" {
		req.Header.Set("Authorization", "Bearer "+c.cfg.APIKey)
	}
	resp, err := c.client.Do(req)
	if err != nil {
		return llmMessage{}, fmt.Errorf("model request: %w", err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return llmMessage{}, fmt.Errorf("model response: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		return llmMessage{}, fmt.Errorf("model answered %d: %.300s", resp.StatusCode, raw)
	}
	var out struct {
		Choices []struct {
			Message llmMessage `json:"message"`
		} `json:"choices"`
	}
	if err := json.Unmarshal(raw, &out); err != nil || len(out.Choices) == 0 {
		return llmMessage{}, fmt.Errorf("model response not understood: %.300s", raw)
	}
	msg := out.Choices[0].Message
	msg.Role = "assistant"
	for i := range msg.ToolCalls {
		msg.ToolCalls[i].Type = "function"
		// Some models send no arguments at all for a tool without any.
		if strings.TrimSpace(msg.ToolCalls[i].Function.Arguments) == "" {
			msg.ToolCalls[i].Function.Arguments = "{}"
		}
	}
	return msg, nil
}

// allow is a small per-address limit: the key behind the assistant is ours,
// and the site is open to anyone.
func (c *Chat) allow(ip string) bool {
	now := time.Now()
	c.mu.Lock()
	defer c.mu.Unlock()
	recent := c.hits[ip][:0]
	for _, t := range c.hits[ip] {
		if now.Sub(t) < rateWindow {
			recent = append(recent, t)
		}
	}
	if len(recent) >= requestsPerWindow {
		c.hits[ip] = recent
		return false
	}
	c.hits[ip] = append(recent, now)
	// Forget addresses that have gone quiet, so the map does not grow for ever.
	if len(c.hits) > 10000 {
		for k, v := range c.hits {
			if len(v) == 0 || now.Sub(v[len(v)-1]) >= rateWindow {
				delete(c.hits, k)
			}
		}
	}
	return true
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
