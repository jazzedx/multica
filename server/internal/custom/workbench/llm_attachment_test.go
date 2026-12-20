package workbench

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/pkg/llm"
)

func TestLLMClientSendsPDFAttachmentAsFileContentPart(t *testing.T) {
	var captured map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := json.NewDecoder(r.Body).Decode(&captured); err != nil {
			t.Errorf("decode upstream request: %v", err)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"id":"cmpl-1","object":"chat.completion","choices":[{"index":0,"message":{"role":"assistant","content":"{\"entries\":[]}"},"finish_reason":"stop"}]}`)
	}))
	defer server.Close()

	retries, err := llm.Retries(0)
	if err != nil {
		t.Fatalf("Retries(0): %v", err)
	}
	client := llm.New(llm.Config{APIKey: "k", BaseURL: server.URL, HTTPClient: server.Client(), MaxRetries: retries})
	raw, err := client.GenerateJSONWithAttachments(
		context.Background(),
		"",
		"return JSON",
		"extract drafts",
		[]llm.FileAttachment{{Name: "访谈.pdf", ContentType: "application/pdf", Data: []byte("%PDF-1.4 sample")}},
		0,
		512,
	)
	if err != nil {
		t.Fatalf("GenerateJSONWithAttachments() error = %v", err)
	}
	if raw != `{"entries":[]}` {
		t.Fatalf("raw = %q", raw)
	}
	messages, ok := captured["messages"].([]any)
	if !ok || len(messages) != 2 {
		t.Fatalf("messages = %#v, want system + user", captured["messages"])
	}
	user, ok := messages[1].(map[string]any)
	if !ok {
		t.Fatalf("user message = %#v", messages[1])
	}
	parts, ok := user["content"].([]any)
	if !ok || len(parts) != 2 {
		t.Fatalf("user content parts = %#v, want text + file", user["content"])
	}
	if parts[0].(map[string]any)["type"] != "text" {
		t.Fatalf("first part = %#v, want text", parts[0])
	}
	filePart, ok := parts[1].(map[string]any)
	if !ok || filePart["type"] != "file" {
		t.Fatalf("second part = %#v, want file", parts[1])
	}
	file := filePart["file"].(map[string]any)
	if file["filename"] != "访谈.pdf" {
		t.Fatalf("filename = %#v", file["filename"])
	}
	fileData, _ := file["file_data"].(string)
	if !strings.HasPrefix(fileData, "data:application/pdf;base64,") {
		t.Fatalf("file_data = %q, want base64 PDF data URL", fileData)
	}
}

func TestLLMClientMapsAttachmentRejectionToUnsupported(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusBadRequest)
		_, _ = io.WriteString(w, `{"error":{"message":"unsupported content part type file for this model","type":"invalid_request_error","param":"messages[1].content[1]","code":"unsupported_parameter"}}`)
	}))
	defer server.Close()

	retries, _ := llm.Retries(0)
	client := llm.New(llm.Config{APIKey: "k", BaseURL: server.URL, HTTPClient: server.Client(), MaxRetries: retries})
	_, err := client.GenerateJSONWithAttachments(
		context.Background(),
		"",
		"return JSON",
		"extract drafts",
		[]llm.FileAttachment{{Name: "访谈.pdf", ContentType: "application/pdf", Data: []byte("%PDF-1.4")}},
		0,
		512,
	)
	if !errors.Is(err, llm.ErrUnsupportedAttachment) {
		t.Fatalf("error = %v, want ErrUnsupportedAttachment", err)
	}
}
