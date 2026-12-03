package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"github.com/multica-ai/multica/server/internal/personalroute"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"time"
)

type personalProvider struct {
	route          *personalroute.Route
	python, helper string
	slots          chan struct{}
}

func loadPersonalProvider(base string) (*personalProvider, error) {
	id, path := os.Getenv("MULTICA_POISSON_RUNTIME_ID"), os.Getenv("MULTICA_POISSON_RUNTIME_KEY_FILE")
	if id == "" && path == "" {
		return nil, nil
	}
	u, err := url.Parse(base)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil {
		return nil, personalroute.ErrUnavailable
	}
	route, err := personalroute.Load(id, path)
	if err != nil {
		return nil, err
	}
	python, helper := os.Getenv("MULTICA_POISSON_PYTHON"), os.Getenv("MULTICA_POISSON_HELPER")
	if helper == "" {
		binary, err := os.Executable()
		if err != nil {
			return nil, personalroute.ErrUnavailable
		}
		helper = filepath.Join(filepath.Dir(binary), "daemon", "poisson", "runtime_helper.py")
	}
	for _, p := range []string{python, helper} {
		if !filepath.IsAbs(p) {
			return nil, personalroute.ErrUnavailable
		}
		info, err := os.Stat(p)
		if err != nil || !info.Mode().IsRegular() {
			return nil, personalroute.ErrUnavailable
		}
	}
	return &personalProvider{route, python, helper, make(chan struct{}, 4)}, nil
}
func (p *personalProvider) enabled(ids []string) bool {
	return p != nil && slices.Contains(ids, p.route.RuntimeID)
}

type cappedPersonalOutput struct {
	buf      bytes.Buffer
	exceeded bool
}

func (b *cappedPersonalOutput) Write(data []byte) (int, error) {
	if b.exceeded || len(data) > personalroute.MaxOutput-b.buf.Len() {
		b.exceeded = true
		return 0, personalroute.ErrUnavailable
	}
	return b.buf.Write(data)
}
func (p *personalProvider) run(ctx context.Context, input []byte) []byte {
	cmd := exec.CommandContext(ctx, p.python, "-I", "-B", p.helper)
	cmd.Dir = filepath.Dir(p.helper)
	cmd.Env = []string{}
	for _, k := range []string{"SystemRoot", "WINDIR", "POISSON_SYNC_GITEA_ORIGIN", "POISSON_SYNC_GITEA_TOKEN_FILE"} {
		if v := os.Getenv(k); v != "" {
			cmd.Env = append(cmd.Env, k+"="+v)
		}
	}
	if os.Getenv("POISSON_SYNC_GITEA_TOKEN_FILE") != "" && !strings.HasPrefix(os.Getenv("POISSON_SYNC_GITEA_ORIGIN"), "https://") {
		return nil
	}
	cmd.Stdin = bytes.NewReader(input)
	out := new(cappedPersonalOutput)
	cmd.Stdout = out
	cmd.WaitDelay = time.Second
	if err := cmd.Run(); err != nil || out.exceeded {
		return nil
	}
	data := bytes.TrimSpace(out.buf.Bytes())
	if len(data) == 0 || data[0] != '{' || !json.Valid(data) {
		return nil
	}
	return data
}
func (p *personalProvider) handle(ctx context.Context, raw json.RawMessage, send func([]byte) (*wsOutbound, error)) {
	if len(raw) > 64*1024 {
		return
	}
	var f personalroute.Frame
	if json.Unmarshal(raw, &f) != nil {
		return
	}
	input, err := p.route.Open(personalroute.Request, f)
	if err != nil {
		return
	}
	respond := func(data []byte) {
		if frame, err := p.route.Seal(personalroute.Response, f.ID, data); err == nil && ctx.Err() == nil {
			_, _ = send(frame)
		}
	}
	select {
	case p.slots <- struct{}{}:
	default:
		clear(input)
		respond(nil)
		return
	}
	go func() {
		defer func() { clear(input); <-p.slots }()
		child, cancel := context.WithTimeout(ctx, 32*time.Second)
		defer cancel()
		respond(p.run(child, input))
	}()
}
