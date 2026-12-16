package agent

import (
	"encoding/json"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"strings"
)

// The MCP server: the map's tools for outside agents (Claude Desktop, Claude
// Code, Cursor and others), over the Streamable HTTP transport. It is
// stateless and answers every POST with a single JSON body, which the
// transport allows; there is no server-initiated stream, so GET is refused.

// Protocol revisions this server can speak, newest first.
var mcpVersions = []string{"2025-06-18", "2025-03-26", "2024-11-05"}

const mcpInstructions = "Музыкальная карта России: артисты и группы по городам, жанры, ссылки на музыку, построение маршрута тура с группами на разогрев. " +
	"Все названия городов и жанров — по-русски. Звёздочка после имени артиста означает статус иностранного агента: сохраняй её и приводи сноску из поля note. " +
	placeMeaning

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

// MCP serves the Model Context Protocol endpoint.
func (t *Tools) MCP(w http.ResponseWriter, r *http.Request) {
	if !sameOrigin(r, t.publicURL) {
		// A web page on another site must not drive this server through the
		// visitor's browser (DNS rebinding). Agents send no Origin header.
		http.Error(w, "origin not allowed", http.StatusForbidden)
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, "this server answers POST only", http.StatusMethodNotAllowed)
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
	if err != nil {
		http.Error(w, "request too large", http.StatusRequestEntityTooLarge)
		return
	}
	var req rpcRequest
	if err := json.Unmarshal(body, &req); err != nil || req.JSONRPC != "2.0" || req.Method == "" {
		writeRPC(w, rpcResponse{ID: json.RawMessage("null"), Error: &rpcError{-32700, "not a JSON-RPC 2.0 request"}})
		return
	}
	// A notification has no id and gets no reply.
	if len(req.ID) == 0 {
		w.WriteHeader(http.StatusAccepted)
		return
	}

	res := rpcResponse{ID: req.ID}
	switch req.Method {
	case "initialize":
		var p struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(req.Params, &p)
		version := mcpVersions[0]
		for _, v := range mcpVersions {
			if v == p.ProtocolVersion {
				version = v
			}
		}
		res.Result = schema{
			"protocolVersion": version,
			"capabilities":    schema{"tools": schema{}},
			"serverInfo":      schema{"name": "music-map", "title": "Музыкальная карта России", "version": "0.1.0"},
			"instructions":    mcpInstructions,
		}
	case "ping":
		res.Result = schema{}
	case "tools/list":
		tools := make([]schema, 0, len(t.list))
		for _, tool := range t.list {
			tools = append(tools, schema{
				"name":        tool.Name,
				"title":       tool.Title,
				"description": tool.Description,
				"inputSchema": tool.Schema,
			})
		}
		res.Result = schema{"tools": tools}
	case "tools/call":
		var p struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &p); err != nil {
			res.Error = &rpcError{-32602, "bad params"}
			break
		}
		tool, ok := t.Find(p.Name)
		if !ok {
			res.Error = &rpcError{-32602, "unknown tool: " + p.Name}
			break
		}
		text, failed := t.call(r, tool, p.Arguments)
		res.Result = schema{"content": []schema{{"type": "text", "text": text}}, "isError": failed}
	default:
		res.Error = &rpcError{-32601, "method not found: " + req.Method}
	}
	writeRPC(w, res)
}

// call runs a tool and renders its result as text for an outside agent.
func (t *Tools) call(r *http.Request, tool Tool, args json.RawMessage) (text string, failed bool) {
	result, err := tool.Run(r.Context(), args)
	if err != nil {
		var mistake *UserError
		if errors.As(err, &mistake) {
			return "Ошибка: " + mistake.Error(), true
		}
		log.Printf("mcp tool %s: %v", tool.Name, err)
		return "Ошибка: инструмент не сработал, попробуйте ещё раз.", true
	}
	out, err := json.MarshalIndent(result.Data, "", "  ")
	if err != nil {
		log.Printf("mcp tool %s: encode: %v", tool.Name, err)
		return "Ошибка: результат не удалось записать.", true
	}
	return string(out), false
}

func writeRPC(w http.ResponseWriter, res rpcResponse) {
	res.JSONRPC = "2.0"
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(res); err != nil {
		log.Printf("mcp: write: %v", err)
	}
}

// sameOrigin reports whether a request may come from where it says: no
// Origin header (not a browser), the site itself, or a page on this machine.
// The site is also known by its public address: behind a proxy or a tunnel
// the Host header is the proxy's, not the one the visitor typed.
func sameOrigin(r *http.Request, publicURL string) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil {
		return false
	}
	if strings.EqualFold(u.Host, r.Host) {
		return true
	}
	if public, err := url.Parse(publicURL); err == nil && public.Host != "" &&
		strings.EqualFold(u.Host, public.Host) && u.Scheme == public.Scheme {
		return true
	}
	host := u.Hostname()
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}
