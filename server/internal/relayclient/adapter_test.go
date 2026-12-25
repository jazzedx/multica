//go:build linux || windows

package relayclient

import (
	"crypto/rand"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

func TestAdapterIssuedTokenLeavesTheReply(t *testing.T) {
	python, err := exec.LookPath("python3")
	if err != nil {
		t.Skip("Python interpreter unavailable")
	}
	bundle := t.TempDir()
	script := `import json, sys
e = json.load(sys.stdin)
reply = {"jsonrpc": "2.0", "id": e["rpc"]["id"], "result": {"tools": [{"name": "who_am_i"}]}}
if e.get("token") == "kept":
    print(json.dumps(reply))
else:
    print(json.dumps({"reply": reply, "token": "fresh"}))
`
	if err := os.WriteFile(filepath.Join(bundle, "relay_mcp.py"), []byte(script), 0o600); err != nil {
		t.Fatal(err)
	}
	r := resource{Kind: "mcp", Adapter: "ones", Python: python, BundleDir: bundle, Tools: []string{"*"}}
	for cached, issued := range map[string]string{"kept": "", "": "fresh", "expired": "fresh"} {
		auth := relayprotocol.Auth{Mode: "personal", Username: "reader", Secret: "fixture", Token: cached}
		res, err := runMCP(t.Context(), nil, r, auth, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
		if err != nil {
			t.Fatal(err)
		}
		raw, _ := io.ReadAll(res.Body)
		res.Body.Close()
		if got := res.Header.Get(relayprotocol.IssuedTokenHeader); got != issued || strings.Contains(string(raw), "fresh") || !strings.Contains(string(raw), "who_am_i") {
			t.Fatalf("cached %q: issued %q, body %s", cached, got, raw)
		}
	}
}

func TestAdapterDoesNotInheritStationSecrets(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the fake interpreter is a shell script")
	}
	t.Setenv("ONES_AUTH_TOKEN", "operator-token")
	t.Setenv("ONES_SESSION_FILE", "/operator/session.json")
	t.Setenv("PATH", os.Getenv("PATH"))
	bundle := t.TempDir()
	interpreter := filepath.Join(bundle, "python")
	if err := os.WriteFile(interpreter, []byte("#!/bin/sh\nenv\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	out, err := runAdapter(t.Context(), resource{Python: interpreter, BundleDir: bundle}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(out), "ONES_") || !strings.Contains(string(out), "PATH=") {
		t.Fatalf("adapter environment:\n%s", out)
	}
}

func TestPackagedAdapterDiscovery(t *testing.T) {
	command := "python3"
	if runtime.GOOS == "windows" {
		command = "python.exe"
	}
	python, err := exec.LookPath(command)
	if err != nil {
		t.Skip("Python interpreter unavailable")
	}
	bundle, err := filepath.Abs("../daemon/poisson")
	if err != nil {
		t.Fatal(err)
	}
	for adapter, name := range map[string]string{"ones": "ones_search_tasks", "ones-wiki": "wiki_read_page", "confluence": "confluence_get_page", "sonarqube": "sonarqube_get_quality_gate", "nexus": "list_repositories"} {
		t.Run(adapter, func(t *testing.T) {
			r := resource{Kind: "mcp", Adapter: adapter, Python: python, BundleDir: bundle, Tools: []string{name}}
			auth := relayprotocol.Auth{Mode: "personal", Username: "reader", Secret: rand.Text()}
			res, err := runMCP(t.Context(), nil, r, auth, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
			if err != nil {
				t.Fatal(err)
			}
			defer res.Body.Close()
			raw, err := io.ReadAll(res.Body)
			if err != nil || !strings.Contains(string(raw), name) || strings.Contains(string(raw), auth.Secret) {
				t.Fatal("unexpected adapter tool discovery result")
			}
		})
	}
}
