package daemon

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

type relayRuntimeEntry struct {
	Type    string            `json:"type"`
	URL     string            `json:"url"`
	Headers map[string]string `json:"headers"`
}

// Re-exec the test binary as a fake Claude CLI. Read only the config handed to
// the child by the real provider adapter, then speak stateless MCP over TLS.
func TestRelayMCPRuntimeHelperProcess(t *testing.T) {
	if len(os.Args) < 6 || os.Args[3] != "relay-mcp-helper" {
		return
	}
	index := slices.Index(os.Args, "--mcp-config")
	if index < 0 || index+1 >= len(os.Args) {
		t.Fatal("missing --mcp-config")
	}
	raw, err := os.ReadFile(os.Args[index+1])
	if err != nil {
		t.Fatal(err)
	}
	var config struct {
		Servers map[string]relayRuntimeEntry `json:"mcpServers"`
	}
	if err := json.Unmarshal(raw, &config); err != nil {
		t.Fatal(err)
	}
	if len(config.Servers) != 2 {
		t.Fatalf("runtime received %d MCP services", len(config.Servers))
	}
	cert, err := os.ReadFile(os.Args[4])
	if err != nil {
		t.Fatal(err)
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM(cert) {
		t.Fatal("test TLS root")
	}
	// Resolve the reserved fixture hostname locally while preserving normal HTTPS hostname verification.
	target := os.Args[5]
	transport := &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool}, DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
		if addr != "example.com:443" {
			return nil, fmt.Errorf("unexpected relay origin")
		}
		return (&net.Dialer{}).DialContext(ctx, network, target)
	}}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, Timeout: 5 * time.Second}
	if _, err := bufio.NewReader(os.Stdin).ReadString('\n'); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"issues", "wiki"} {
		entry, ok := config.Servers[name]
		if !ok || entry.Type != "http" || !strings.HasPrefix(entry.URL, "https://example.com/api/relay/mcp/") {
			t.Fatal("missing direct HTTPS relay entry:", name)
		}
		rpc := func(method string, id int, params any, dst any) {
			t.Helper()
			msg := map[string]any{"jsonrpc": "2.0", "method": method}
			if id != 0 {
				msg["id"] = id
			}
			if params != nil {
				msg["params"] = params
			}
			payload, err := json.Marshal(msg)
			if err != nil {
				t.Fatal(err)
			}
			req, err := http.NewRequestWithContext(t.Context(), "POST", entry.URL, bytes.NewReader(payload))
			if err != nil {
				t.Fatal(err)
			}
			for k, v := range entry.Headers {
				req.Header.Set(k, v)
			}
			req.Header.Set("Content-Type", "application/json")
			req.Header.Set("Accept", "application/json, text/event-stream")
			if method != "initialize" {
				req.Header.Set("MCP-Protocol-Version", "2025-03-26")
			}
			resp, err := client.Do(req)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			if id == 0 && resp.StatusCode == 202 {
				return
			}
			var result struct {
				JSONRPC string
				ID      int
				Result  json.RawMessage
			}
			if resp.StatusCode != 200 || json.NewDecoder(resp.Body).Decode(&result) != nil || result.JSONRPC != "2.0" || result.ID != id || json.Unmarshal(result.Result, dst) != nil {
				t.Fatalf("%s %s returned an invalid response (%d)", name, method, resp.StatusCode)
			}
		}
		var init struct {
			ProtocolVersion string
			ServerInfo      struct{ Name string }
		}
		rpc("initialize", 1, map[string]any{"protocolVersion": "2025-03-26", "clientInfo": map[string]string{"name": "fixture", "version": "1"}, "capabilities": map[string]any{}}, &init)
		if init.ProtocolVersion != "2025-03-26" || init.ServerInfo.Name != name {
			t.Fatal("unexpected initialized server")
		}
		rpc("notifications/initialized", 0, nil, nil)
		var listed struct{ Tools []struct{ Name string } }
		rpc("tools/list", 2, nil, &listed)
		if len(listed.Tools) != 1 || listed.Tools[0].Name != name+"_lookup" {
			t.Fatal("wrong tool list for", name)
		}
		var called struct{ Content []struct{ Type, Text string } }
		rpc("tools/call", 3, map[string]any{"name": listed.Tools[0].Name, "arguments": map[string]string{"key": "probe"}}, &called)
		if len(called.Content) != 1 || called.Content[0].Type != "text" || called.Content[0].Text != name+":probe" {
			t.Fatal("wrong tool result for", name)
		}
	}
	fmt.Println(`{"type":"system","session_id":"session-relay-mcp"}`)
	fmt.Println(`{"type":"result","subtype":"success","is_error":false,"session_id":"session-relay-mcp","result":"done"}`)
	os.Exit(0)
}

func TestRunTaskConsumesRelayMCPClaim(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("USERPROFILE", home)
	t.Setenv("CLAUDE_CONFIG_DIR", filepath.Join(home, ".claude"))
	type service struct{ name, auth string }
	byPath := map[string]service{}
	assigned := map[string]relayRuntimeEntry{}
	for _, name := range []string{"issues", "wiki", "private"} {
		path := "/api/relay/mcp/" + uuid.NewString()
		s := service{name, "Bearer " + rand.Text()}
		byPath[path] = s
		if name != "private" {
			assigned[name] = relayRuntimeEntry{"http", "https://example.com" + path, map[string]string{"Authorization": s.auth}}
		}
	}
	var mu sync.Mutex
	seen := map[string][]string{}
	endpoint := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s, ok := byPath[r.URL.Path]
		if !ok || s.name == "private" {
			t.Error("unassigned relay endpoint requested")
			w.WriteHeader(403)
			return
		}
		if r.Method != "POST" || r.Host != "example.com" || r.Header.Get("Authorization") != s.auth {
			t.Error("incorrect relay endpoint or scoped authorization for", s.name)
			w.WriteHeader(401)
			return
		}
		var req struct {
			JSONRPC, Method string
			ID              int
			Params          struct {
				Name      string
				Arguments map[string]string
			}
		}
		if json.NewDecoder(r.Body).Decode(&req) != nil || req.JSONRPC != "2.0" {
			w.WriteHeader(400)
			return
		}
		mu.Lock()
		seen[s.name] = append(seen[s.name], req.Method)
		mu.Unlock()
		var result any
		switch req.Method {
		case "initialize":
			result = map[string]any{"protocolVersion": "2025-03-26", "capabilities": map[string]any{"tools": map[string]any{}}, "serverInfo": map[string]string{"name": s.name, "version": "1"}}
		case "notifications/initialized":
			w.WriteHeader(202)
			return
		case "tools/list":
			result = map[string]any{"tools": []any{map[string]any{"name": s.name + "_lookup", "inputSchema": map[string]any{"type": "object", "properties": map[string]any{"key": map[string]string{"type": "string"}}}}}}
		case "tools/call":
			if req.Params.Name != s.name+"_lookup" {
				w.WriteHeader(400)
				return
			}
			result = map[string]any{"content": []any{map[string]string{"type": "text", "text": s.name + ":" + req.Params.Arguments["key"]}}}
		default:
			w.WriteHeader(400)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": req.ID, "result": result})
	}))
	defer endpoint.Close()
	cert := filepath.Join(t.TempDir(), "ca.pem")
	if err := os.WriteFile(cert, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: endpoint.Certificate().Raw}), 0600); err != nil {
		t.Fatal(err)
	}
	control := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.Contains(r.URL.Path, "mcp") || strings.Contains(r.URL.Path, "claim") {
			t.Errorf("unexpected daemon route %s", r.URL.Path)
			w.WriteHeader(404)
			return
		}
		w.WriteHeader(200)
	}))
	defer control.Close()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	providerArgs := []string{"-test.run=^TestRelayMCPRuntimeHelperProcess$", "--", "relay-mcp-helper", cert, endpoint.Listener.Addr().String()}
	d := &Daemon{
		client: NewClient(control.URL), logger: logger, wsRPC: newWSRPCClient(time.Second),
		workspaces: make(map[string]*workspaceState), activeEnvRoots: make(map[string]int),
		runtimeIndex:       map[string]Runtime{"runtime-relay": {ID: "runtime-relay", Provider: "claude", ProfileID: "fake"}},
		profileLaunchSpecs: map[string]profileLaunchSpec{"fake": {path: os.Args[0], version: "test", fixedArgs: providerArgs}},
		executionEnvironmentCommand: func() ([]string, error) {
			return []string{os.Args[0], "-test.run=^TestSkillInvocationHelperProcess$", "--", skillInvocationHelperMode, "prepare"}, nil
		},
		cfg: Config{DaemonID: "daemon-relay", WorkspacesRoot: t.TempDir(), AgentTimeout: 20 * time.Second, ServerBaseURL: control.URL},
	}

	ref, err := json.Marshal(localDirectoryRef{LocalPath: t.TempDir(), DaemonID: d.cfg.DaemonID, ExecutionMode: localDirectoryModeInPlace})
	if err != nil {
		t.Fatal(err)
	}
	claim, err := json.Marshal(map[string]any{"tasks": []any{map[string]any{
		"id": "task-relay", "workspace_id": "workspace-relay", "runtime_id": "runtime-relay", "issue_id": "issue-relay", "agent_id": "agent-relay", "auth_token": "mat_fixture",
		"agent":             map[string]any{"id": "agent-relay", "name": "fixture", "mcp_config": map[string]any{"mcpServers": assigned}},
		"project_resources": []ProjectResourceData{{ID: "local", ResourceType: localDirectoryResourceType, ResourceRef: ref}},
	}}})
	if err != nil {
		t.Fatal(err)
	}
	generation := d.wsRPC.attach(func(frame []byte) (*wsOutbound, error) {
		var msg protocol.Message
		var request protocol.RPCRequestPayload
		if json.Unmarshal(frame, &msg) != nil || json.Unmarshal(msg.Payload, &request) != nil || request.Method != "tasks.claim" {
			return nil, fmt.Errorf("expected tasks.claim")
		}
		go d.wsRPC.deliver(protocol.RPCResponsePayload{RequestID: request.RequestID, Status: 200, Body: claim})
		return &wsOutbound{data: frame}, nil
	})
	d.wsRPC.markRPCV1Supported(generation)
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	tasks, _, err := d.ClaimTasksWSFirst(ctx, d.cfg.DaemonID, []string{"runtime-relay"}, 1)
	if err != nil || len(tasks) != 1 {
		t.Fatalf("claim: %v (%d tasks)", err, len(tasks))
	}
	res, err := d.runTask(ctx, *tasks[0], "claude", 0, logger)
	if err != nil || res.SessionID != "session-relay-mcp" {
		t.Fatalf("fake CLI did not complete relay RPCs: %v (%s)", err, res.Status)
	}
	mu.Lock()
	defer mu.Unlock()
	for name := range assigned {
		if !slices.Equal(seen[name], []string{"initialize", "notifications/initialized", "tools/list", "tools/call"}) {
			t.Errorf("%s received %v", name, seen[name])
		}
	}
}
