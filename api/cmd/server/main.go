package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"strings"

	"musicmap/internal/agent"
	"musicmap/internal/httpapi"
	"musicmap/internal/store"
)

func main() {
	loadDotEnv(".env")
	ctx := context.Background()
	st, err := store.Open(ctx, env("DATABASE_URL", store.DefaultURL))
	if err != nil {
		log.Fatal(err)
	}
	defer st.Close()

	port := env("PORT", "8080")
	// The language model behind the assistant window. Without LLM_BASE_URL
	// and LLM_MODEL the chat says it is not set up; everything else works.
	ai := agent.Config{
		BaseURL:   os.Getenv("LLM_BASE_URL"),
		APIKey:    os.Getenv("LLM_API_KEY"),
		Model:     os.Getenv("LLM_MODEL"),
		PublicURL: env("PUBLIC_URL", "http://localhost:"+port),
	}
	if ai.BaseURL != "" && ai.Model != "" {
		log.Printf("assistant: model %s at %s", ai.Model, ai.BaseURL)
	} else {
		log.Print("assistant: no model set (LLM_BASE_URL, LLM_MODEL); the MCP server at /mcp works without one")
	}

	if os.Getenv("ADMIN_TOKEN") == "" {
		log.Print("moderation: off (ADMIN_TOKEN is not set); applications are saved but cannot be published")
	}

	log.Printf("listening on :%s", port)
	log.Fatal(http.ListenAndServe(":"+port, httpapi.New(st, os.Getenv("STATIC_DIR"), ai, os.Getenv("ADMIN_TOKEN"))))
}

// loadDotEnv reads KEY=VALUE lines from a file into the environment, so the
// model key can live in a file that is not committed. A variable already set
// in the real environment wins. A missing file is not an error.
func loadDotEnv(path string) {
	data, err := os.ReadFile(path)
	if err != nil {
		return
	}
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(line)
		key, value, ok := strings.Cut(line, "=")
		if !ok || strings.HasPrefix(line, "#") {
			continue
		}
		key, value = strings.TrimSpace(key), strings.Trim(strings.TrimSpace(value), `"'`)
		if _, set := os.LookupEnv(key); !set && key != "" {
			os.Setenv(key, value)
		}
	}
	log.Printf("settings read from %s", path)
}

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}
