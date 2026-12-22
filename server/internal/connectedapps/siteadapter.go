package connectedapps

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"sync"

	"github.com/multica-ai/multica/server/internal/daemon/poisson"
)

// Local adapter runner: when a site app connection is not bound to a relay
// station, the server runs the same embedded adapter bundle the station uses.
// Direct mode needs python3 on PATH; the built-in ONES, ones-wiki, Confluence,
// SonarQube and Nexus tools only use the standard library.

var (
	siteBundleOnce sync.Once
	siteBundleDir  string
	siteBundleErr  error
)

func siteAdapterBundle() (string, error) {
	siteBundleOnce.Do(func() {
		files := map[string][]byte{}
		err := fs.WalkDir(poisson.Bundle, ".", func(name string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				return err
			}
			data, err := poisson.Bundle.ReadFile(name)
			if err != nil {
				return err
			}
			files[name] = data
			return nil
		})
		if err != nil || len(files) == 0 {
			siteBundleErr = errors.New("embedded adapter bundle unavailable")
			return
		}
		root, err := os.MkdirTemp("", "multica-site-adapters-")
		if err != nil {
			siteBundleErr = errors.New("could not prepare the app adapter")
			return
		}
		for file, data := range files {
			target := filepath.Join(root, filepath.FromSlash(file))
			if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
				siteBundleErr = errors.New("could not prepare the app adapter")
				return
			}
			if err := os.WriteFile(target, data, 0o600); err != nil {
				siteBundleErr = errors.New("could not prepare the app adapter")
				return
			}
		}
		siteBundleDir = root
	})
	return siteBundleDir, siteBundleErr
}

// localSiteAdapterRPC runs one adapter call in a child python process. Its
// output is the JSON-RPC reply, or {"reply": ..., "token": ...} when the
// adapter issued a service token.
func localSiteAdapterRPC(ctx context.Context, adapter, username, secret, token, pat string, rpc json.RawMessage) (json.RawMessage, string, error) {
	bundle, err := siteAdapterBundle()
	if err != nil {
		return nil, "", err
	}
	python, err := exec.LookPath("python3")
	if err != nil {
		return nil, "", errors.New("python3 is required for direct site app access; enable the relay station instead")
	}
	input, err := json.Marshal(struct {
		Adapter  string          `json:"adapter"`
		Username string          `json:"username"`
		Secret   string          `json:"secret"`
		Token    string          `json:"token,omitempty"`
		PAT      string          `json:"pat,omitempty"`
		RPC      json.RawMessage `json:"rpc"`
	}{adapter, username, secret, token, pat, rpc})
	if err != nil {
		return nil, "", errors.New("invalid adapter request")
	}
	cmd := exec.CommandContext(ctx, python, "-I", "-B", filepath.Join(bundle, "relay_mcp.py"))
	cmd.Dir = bundle
	cmd.Env = adapterChildEnv(os.Environ())
	cmd.Stdin = bytes.NewReader(input)
	cmd.WaitDelay = 2_000_000_000
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		if ctx.Err() != nil {
			return nil, "", errors.New("the app adapter timed out")
		}
		return nil, "", errors.New("the app adapter failed")
	}
	raw := bytes.TrimSpace(stdout.Bytes())
	if len(raw) == 0 || len(raw) > siteMaxReplyBytes {
		return nil, "", errors.New("the app adapter returned no reply")
	}
	if bytes.HasPrefix(raw, []byte(`{"reply"`)) {
		var issued struct {
			Reply json.RawMessage `json:"reply"`
			Token string          `json:"token"`
		}
		if json.Unmarshal(raw, &issued) != nil {
			return nil, "", errors.New("unexpected adapter reply")
		}
		if len(bytes.TrimSpace(issued.Reply)) == 0 || string(bytes.TrimSpace(issued.Reply)) == "null" {
			return nil, issued.Token, nil
		}
		return issued.Reply, issued.Token, nil
	}
	return json.RawMessage(raw), "", nil
}

// adapterChildEnv passes only the variables an adapter may need: interpreters,
// TLS trust and proxies. Server secrets never reach the child.
func adapterChildEnv(environ []string) []string {
	allowed := map[string]bool{
		"PATH": true, "HOME": true, "USER": true, "LOGNAME": true, "LANG": true, "LC_ALL": true, "LC_CTYPE": true,
		"TMPDIR": true, "TEMP": true, "TMP": true, "SSL_CERT_FILE": true, "SSL_CERT_DIR": true,
		"REQUESTS_CA_BUNDLE": true, "HTTPS_PROXY": true, "HTTP_PROXY": true, "NO_PROXY": true,
		"https_proxy": true, "http_proxy": true, "no_proxy": true,
		"XDG_CACHE_HOME": true, "XDG_DATA_HOME": true, "XDG_CONFIG_HOME": true,
		"UV_CACHE_DIR": true, "UV_TOOL_DIR": true, "UV_PYTHON_INSTALL_DIR": true,
	}
	out := make([]string, 0, len(allowed))
	for _, entry := range environ {
		name, _, ok := cutEnv(entry)
		if ok && allowed[name] {
			out = append(out, entry)
		}
	}
	return out
}

func cutEnv(entry string) (string, string, bool) {
	for i := 0; i < len(entry); i++ {
		if entry[i] == '=' {
			return entry[:i], entry[i+1:], true
		}
	}
	return "", "", false
}
