package main

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestServerResourceReadUsesConfiguredConnection(t *testing.T) {
	const id = "5abcf7d7-dbb2-48eb-9d07-1fb6478d9285"
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/api/workspaces/ws-1/servers/"+id+"/operations" {
			t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
		}
		var body map[string]string
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		if len(body) != 2 || body["operation"] != "read" || body["path"] != "folder/a b.txt" {
			t.Errorf("payload %v", body)
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"content_base64":"YQ==","truncated":false}`))
	}))
	defer srv.Close()
	cmd := newRepoRegistryTestCmd(srv.URL)
	cmd.Use = "read"
	cmd.SetContext(context.Background())
	var output bytes.Buffer
	cmd.SetOut(&output)
	if err := runServerResources(cmd, []string{id, "folder/a b.txt"}); err != nil {
		t.Fatal(err)
	}
	var response struct {
		Content string `json:"content_base64"`
	}
	if err := json.Unmarshal(output.Bytes(), &response); err != nil || response.Content != "YQ==" {
		t.Errorf("unexpected output %q (%v)", output.String(), err)
	}
}
