//go:build linux || windows

package relayclient

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"time"

	"github.com/multica-ai/multica/server/pkg/relayprotocol"
	"github.com/multica-ai/multica/server/pkg/remotemcp"
	"golang.org/x/net/http/httpguts"
)

const maxRPCInput = 1 << 20
const maxRPCOutput = 2 << 20

var errDenied = errors.New("relay resource operation denied")
var errInvalid = errors.New("invalid relay request")
var errUpstream = errors.New("relay upstream unavailable")

var errUnauthorized = errors.New("upstream credential rejected")

type rpcMessage struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

func readRPC(r resource, body io.Reader) (rpcMessage, []byte, error) {
	var rpc rpcMessage
	raw, err := io.ReadAll(io.LimitReader(body, maxRPCInput+1))
	if err != nil || len(raw) > maxRPCInput || strictJSON(raw, &rpc) != nil || rpc.JSONRPC != "2.0" {
		return rpc, nil, errInvalid
	}
	if len(rpc.Params) > 0 && rpc.Params[0] != '{' {
		return rpc, nil, errInvalid
	}
	switch rpc.Method {
	case "initialize", "tools/list":
	case "notifications/initialized":
		if len(rpc.ID) != 0 {
			return rpc, nil, errInvalid
		}
	case "tools/call":
		var params struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments,omitempty"`
			Meta      json.RawMessage `json:"_meta,omitempty"`
		}
		if strictJSON(rpc.Params, &params) != nil || params.Name == "" || !r.allowsTool(params.Name) {
			return rpc, nil, errDenied
		}
		if len(params.Arguments) > 0 && params.Arguments[0] != '{' {
			return rpc, nil, errInvalid
		}
		rpc.Params, err = json.Marshal(params)
		if err != nil {
			return rpc, nil, errInvalid
		}
	default:
		return rpc, nil, errDenied
	}
	if rpc.Method != "notifications/initialized" && (len(rpc.ID) == 0 || !(rpc.ID[0] == '"' || rpc.ID[0] == '-' || rpc.ID[0] >= '0' && rpc.ID[0] <= '9')) {
		return rpc, nil, errInvalid
	}
	raw, err = json.Marshal(rpc)
	return rpc, raw, err
}

// allowsTool applies the operator's tools list; "*" admits every tool the
// service offers.
func (r resource) allowsTool(name string) bool {
	return slices.Contains(r.Tools, "*") || slices.Contains(r.Tools, name)
}

func rpcResult(status int, data []byte) *http.Response {
	return &http.Response{StatusCode: status, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(bytes.NewReader(data))}
}

func runMCP(ctx context.Context, client *http.Client, r resource, auth relayprotocol.Auth, body io.Reader) (*http.Response, error) {
	rpc, raw, err := readRPC(r, body)
	if err != nil {
		return nil, err
	}
	var result []byte
	issued := ""
	if r.Adapter != "" {
		result, issued, err = adapterRPC(ctx, r, auth, raw)
	} else if auth.Token != "" {
		return nil, errDenied
	} else {
		result, err = httpsRPC(ctx, client, r, auth, rpc, raw)
	}
	if err != nil {
		return nil, err
	}
	if len(rpc.ID) == 0 {
		if len(bytes.TrimSpace(result)) != 0 {
			return nil, errUpstream
		}
		return withToken(rpcResult(http.StatusAccepted, nil), issued), nil
	}
	var response map[string]json.RawMessage
	if json.Unmarshal(result, &response) != nil || string(response["jsonrpc"]) != `"2.0"` || !bytes.Equal(bytes.TrimSpace(response["id"]), rpc.ID) || (response["result"] == nil) == (response["error"] == nil) || response["method"] != nil {
		return nil, errUpstream
	}
	if rpc.Method == "tools/list" && response["result"] != nil {
		var list map[string]json.RawMessage
		var tools []json.RawMessage
		if json.Unmarshal(response["result"], &list) != nil || json.Unmarshal(list["tools"], &tools) != nil {
			return nil, errUpstream
		}
		approved := make([]json.RawMessage, 0, len(tools))
		for _, tool := range tools {
			var entry struct {
				Name string `json:"name"`
			}
			if json.Unmarshal(tool, &entry) != nil {
				return nil, errUpstream
			}
			if r.allowsTool(entry.Name) {
				approved = append(approved, tool)
			}
		}
		list["tools"], _ = json.Marshal(approved)
		response["result"], _ = json.Marshal(list)
		result, _ = json.Marshal(response)
	}
	if rpc.Method == "initialize" && response["result"] != nil {
		// Runtimes cap the handshake guidance they accept; keep an oversized
		// upstream instructions field from making the server unloadable.
		capped, capErr := remotemcp.CapInitializeInstructions(result)
		if capErr != nil {
			return nil, errUpstream
		}
		result = capped
	}
	return withToken(rpcResult(http.StatusOK, result), issued), nil
}

func withToken(res *http.Response, token string) *http.Response {
	if token != "" {
		res.Header.Set(relayprotocol.IssuedTokenHeader, token)
	}
	return res
}

func httpsRPC(ctx context.Context, client *http.Client, r resource, auth relayprotocol.Auth, rpc rpcMessage, raw []byte) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, r.Target, bytes.NewReader(raw))
	if err != nil {
		return nil, errInvalid
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	switch auth.Mode {
	case "personal":
		if !r.PersonalBasic || !basicCredential(auth) {
			return nil, errDenied
		}
		req.SetBasicAuth(auth.Username, auth.Secret)
	case "fixed":
		// A workspace-defined server brings its own headers instead of the one
		// credential a manifest entry names, so any safe vendor header may be
		// replayed; forwarding headers that change routing stay refused.
		if auth.Secret != "" || auth.Username != "" || !r.workspace && len(auth.Headers) > 1 {
			return nil, errDenied
		}
		for name, value := range auth.Headers {
			if !safeCredentialHeader(name) || !r.workspace && !(strings.EqualFold(name, "Authorization") || strings.EqualFold(name, r.CredentialHeader)) || !httpguts.ValidHeaderFieldValue(value) {
				return nil, errDenied
			}
			req.Header.Set(name, value)
		}
	default:
		return nil, errDenied
	}
	res, err := client.Do(req)
	if err != nil {
		return nil, errUpstream
	}
	defer res.Body.Close()
	switch res.StatusCode {
	case http.StatusUnauthorized:
		return nil, errUnauthorized
	case http.StatusForbidden:
		return nil, errDenied
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 || res.Header.Get("Mcp-Session-Id") != "" {
		return nil, errUpstream
	}
	if len(rpc.ID) == 0 {
		return io.ReadAll(io.LimitReader(res.Body, 1))
	}
	media, _, err := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if err != nil || (media != "application/json" && media != "text/event-stream") {
		return nil, errUpstream
	}
	limited := &io.LimitedReader{R: res.Body, N: maxRPCOutput + 1}
	res.Body = io.NopCloser(limited)
	result, err := remotemcp.ReadResponse(res, rpc.ID)
	if err != nil || limited.N == 0 {
		return nil, errUpstream
	}
	return result, nil
}

func basicCredential(auth relayprotocol.Auth) bool {
	return auth.Username != "" && !strings.ContainsAny(auth.Username, ":\r\n") && auth.Secret != "" && len(auth.Headers) == 0
}

// adapterRPC runs the adapter once. Its output is the JSON-RPC reply, or
// {"reply": ..., "token": ...} when it issued a service token for the account.
func adapterRPC(ctx context.Context, r resource, auth relayprotocol.Auth, raw []byte) ([]byte, string, error) {
	if auth.PAT != "" {
		// A personal access token replaces the account pair entirely; the
		// adapter sends it upstream as its own credential.
		if auth.Username != "" || auth.Secret != "" || len(auth.PAT) > relayprotocol.MaxPATBytes {
			return nil, "", errDenied
		}
	} else if !basicCredential(auth) || (auth.Mode == "fixed" && r.CredentialFile == "") {
		return nil, "", errDenied
	}
	input, err := json.Marshal(struct {
		Adapter  string          `json:"adapter"`
		Username string          `json:"username"`
		Secret   string          `json:"secret"`
		Token    string          `json:"token,omitempty"`
		PAT      string          `json:"pat,omitempty"`
		RPC      json.RawMessage `json:"rpc"`
	}{r.Adapter, auth.Username, auth.Secret, auth.Token, auth.PAT, raw})
	if err != nil {
		return nil, "", errInvalid
	}
	result, err := runAdapter(ctx, r, input)
	if err != nil {
		return nil, "", err
	}
	var issued struct {
		Reply json.RawMessage `json:"reply"`
		Token string          `json:"token"`
	}
	if bytes.HasPrefix(bytes.TrimSpace(result), []byte(`{"reply"`)) {
		if strictJSON(result, &issued) != nil || !relayprotocol.ValidToken(issued.Token) {
			return nil, "", errUpstream
		}
		if string(issued.Reply) == "null" {
			issued.Reply = nil
		}
		return issued.Reply, issued.Token, nil
	}
	return result, "", nil
}

// adapterEnvKeys is everything an adapter, and the upstream children it
// starts (see mcp_client.child_env), needs from the station's environment.
// Adapters act with the caller's credentials only, so station secrets such
// as a shared ONES login must never reach them.
var adapterEnvKeys = []string{
	"PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "TEMP", "TMP",
	"SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "PATHEXT", "COMSPEC", "APPDATA", "LOCALAPPDATA", "USERPROFILE", "PROGRAMDATA",
	"XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "SSL_CERT_FILE", "SSL_CERT_DIR", "REQUESTS_CA_BUNDLE",
	"HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy",
	"UV_CACHE_DIR", "UV_TOOL_DIR", "UV_PYTHON_INSTALL_DIR", "UV_INDEX_URL", "UV_DEFAULT_INDEX", "UV_EXTRA_INDEX_URL", "PIP_INDEX_URL",
}

func adapterEnv(environ []string) []string {
	env := make([]string, 0, len(adapterEnvKeys))
	for _, entry := range environ {
		name, _, ok := strings.Cut(entry, "=")
		if !ok || name == "" {
			continue
		}
		// Windows environment names are case-insensitive (SystemRoot).
		if slices.ContainsFunc(adapterEnvKeys, func(key string) bool {
			return key == name || runtime.GOOS == "windows" && strings.EqualFold(key, name)
		}) {
			env = append(env, entry)
		}
	}
	return env
}

func runAdapter(ctx context.Context, r resource, input []byte) ([]byte, error) {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd := exec.CommandContext(ctx, r.Python, "-I", "-B", filepath.Join(r.BundleDir, "relay_mcp.py"))
	cmd.Dir = r.BundleDir
	cmd.Env = adapterEnv(os.Environ())
	cmd.Stdin = bytes.NewReader(input)
	cmd.WaitDelay = time.Second
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, errUpstream
	}
	if err := cmd.Start(); err != nil {
		return nil, errUpstream
	}
	result, err := io.ReadAll(io.LimitReader(stdout, maxRPCOutput+1))
	if err != nil || len(result) > maxRPCOutput {
		cancel()
		stdout.Close()
		cmd.Wait()
		return nil, errUpstream
	}
	if cmd.Wait() != nil {
		return nil, errUpstream
	}
	return result, nil
}
