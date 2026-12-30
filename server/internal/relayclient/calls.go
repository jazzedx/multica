//go:build linux || windows

package relayclient

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gorilla/websocket"
	"github.com/multica-ai/multica/server/internal/relaygit"
	"github.com/multica-ai/multica/server/internal/serverconn"
	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

type calls struct {
	site                      identity
	directory                 string
	resources                 map[string]resource
	trustSSHKnownHosts        bool
	trustWorkspaceConnections bool
	workspaceHTTP             *http.Client
	seen                      map[string]struct{}
	recent                    [4096]string
	next                      int
	http                      *http.Client
	active                    chan struct{}
	installed                 atomic.Pointer[string]
	upgraded                  chan string
	// adapterOnce resolves the interpreter and the embedded adapter bundle the
	// first time a workspace names a built-in adapter, so a station needs no
	// manifest entry for them.
	adapterOnce      sync.Once
	adapterPython    string
	adapterBundleDir string
	adapterErr       error
}

func (c *Client) newCalls(id identity) (*calls, error) {
	resources, err := loadResources(c.directory)
	if err != nil {
		return nil, err
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.TLSClientConfig = &tls.Config{RootCAs: c.roots, MinVersion: tls.VersionTLS12}
	client := &http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	var workspaceHTTP *http.Client
	if resources.trustWorkspaceConnections {
		t := transport.Clone()
		t.Proxy = nil
		t.DialContext = serverconn.DialTarget
		workspaceHTTP = &http.Client{Transport: t, CheckRedirect: client.CheckRedirect}
	}
	return &calls{directory: c.directory, trustWorkspaceConnections: resources.trustWorkspaceConnections, workspaceHTTP: workspaceHTTP, site: id, resources: resources.fixed, trustSSHKnownHosts: resources.trustSSHKnownHosts, seen: make(map[string]struct{}), http: client, active: make(chan struct{}, 8), upgraded: make(chan string, 1)}, nil
}

func (c *Client) invoke(ctx context.Context, group *sync.WaitGroup, state *calls, i relayprotocol.Invoke) {
	if _, seen := state.seen[i.ID]; seen {
		return
	}
	// The broker consumes each ID once. Suppress duplicate control frames locally too.
	delete(state.seen, state.recent[state.next])
	state.recent[state.next] = i.ID
	state.next = (state.next + 1) % len(state.recent)
	state.seen[i.ID] = struct{}{}
	select {
	case state.active <- struct{}{}:
	default:
		// Bound both the number of sockets and the time spent reporting overload.
		busyCtx, cancel := context.WithTimeout(ctx, time.Second)
		defer cancel()
		ws, err := c.callSocket(busyCtx, state, i.ID)
		if err == nil {
			defer ws.Close()
			stop := context.AfterFunc(busyCtx, func() { ws.Close() })
			defer stop()
			writeCallResult(ws, i.Operation, nil, errBusy)
		}
		return
	}
	group.Go(func() { defer func() { <-state.active }(); c.call(ctx, state, i) })
}

var errBusy = errors.New("relay call limit reached")

// callRefusal is a denial whose reason the server acts on. The code travels in
// the call body instead of the status alone, because a station that does not
// trust workspace connections and a code host that refused a token both answer
// 403 to a caller that must tell them apart.
type callRefusal struct {
	status int
	code   string
}

func (e *callRefusal) Error() string { return e.code }

func (c *Client) callSocket(ctx context.Context, state *calls, id string) (*websocket.Conn, error) {
	endpoint := "wss" + strings.TrimPrefix(state.site.ServerURL, "https") + "/api/relay/calls/" + id
	return c.connect(ctx, endpoint, state.site.Token)
}

// The sender can still be writing the request when an early denial is
// returned. Closing with unread bytes can reset the socket and turn the
// denial into a transport failure. Drain only a bounded amount, without
// processing the rejected body or blocking the response.
func rejectCall(ws *websocket.Conn, operation string, err error) {
	writeCallResult(ws, operation, nil, err)
	_ = ws.SetReadDeadline(time.Now().Add(250 * time.Millisecond))
	for range 16 {
		kind, _, err := ws.ReadMessage()
		if err != nil || kind != websocket.BinaryMessage {
			return
		}
	}
}

func (c *Client) call(parent context.Context, state *calls, i relayprotocol.Invoke) {
	ctx, cancel := context.WithTimeout(parent, 10*time.Minute)
	defer cancel()
	ws, err := c.callSocket(ctx, state, i.ID)
	if err != nil {
		return
	}
	defer ws.Close()
	stop := context.AfterFunc(ctx, func() { ws.Close() })
	defer stop()
	ws.SetReadLimit(relayprotocol.MaxFrameBytes)
	ws.SetReadDeadline(time.Now().Add(15 * time.Second))
	kind, data, err := ws.ReadMessage()
	if err != nil {
		return
	}
	ws.SetReadDeadline(time.Time{})
	var metadata struct {
		relayprotocol.Request
		Length *int64 `json:"content_length"`
	}
	if kind != websocket.TextMessage || strictJSON(data, &metadata) != nil || metadata.Type != "request" || metadata.ResourceID != i.ResourceID || metadata.Operation != i.Operation || metadata.Kind != i.Kind || metadata.Length == nil || *metadata.Length < -1 {
		rejectCall(ws, i.Operation, errInvalid)
		return
	}
	req := metadata.Request
	req.ContentLength = *metadata.Length
	r, allowed := state.resourceFor(i, req)
	if !allowed {
		if state.workspaceConnectionsDisabled(i, req) {
			rejectCall(ws, i.Operation, &callRefusal{status: http.StatusForbidden, code: relayprotocol.WorkspaceConnectionsDisabled})
			return
		}
		rejectCall(ws, i.Operation, errDenied)
		return
	}
	if req.Kind == "mcp" && req.ContentLength > maxRPCInput || req.Kind == "station" && req.ContentLength > relayprotocol.MaxStationUpgradeBytes {
		rejectCall(ws, i.Operation, errInvalid)
		return
	}
	body, writer := io.Pipe()
	defer body.Close()
	stopBody := context.AfterFunc(ctx, func() { writer.CloseWithError(ctx.Err()) })
	defer stopBody()
	readDone := make(chan struct{})
	go func() { defer close(readDone); readCallBody(ws, writer, req.ContentLength); cancel() }()
	// Closing the connection unblocks the reader even after the end-of-body marker.
	defer func() { cancel(); body.Close(); ws.Close(); <-readDone }()
	res, err := state.perform(ctx, r, req, body)
	if res != nil {
		defer res.Body.Close()
	}
	writeCallResult(ws, i.Operation, res, err)
	if r.Kind == "station" && err == nil {
		// The server closes the data socket after consuming the reply.
		// Closing control first cancels the in-flight transfer on the server.
		select {
		case <-readDone:
		case <-ctx.Done():
		case <-time.After(2 * time.Second):
		}
		state.announceUpgrade()
	}
}

// validCallAuth reports whether a code host or sync call may reach the site
// behind r. A token-mode call carries the requesting member's own code host
// token, and the station's configured credential must never stand in for it. A
// provider names the code host API of a git call; a native sync read names its
// knowledge base provider instead, which ValidKBSyncCall bounds.
func validCallAuth(r resource, req relayprotocol.Request, auth relayprotocol.Auth) bool {
	if auth.Mode == "token" && (r.Kind != "gitlab" || auth.Secret == "" || len(auth.Headers) != 0) {
		return false
	}
	if req.Kind == relayprotocol.KBSyncKind {
		return req.ValidKBSyncCall()
	}
	return relaygit.ValidProviderRequest(req)
}

func (s *calls) resourceFor(i relayprotocol.Invoke, req relayprotocol.Request) (resource, bool) {
	if i.Kind == "station" {
		r, ok := s.stationResource(i, req)
		return r, ok && r.accepts(i) && r.Target == req.Target
	}
	r, fixed := s.resources[i.ResourceID]
	if !fixed {
		switch {
		case (s.trustWorkspaceConnections || s.trustSSHKnownHosts) && req.ValidServerCall():
			r = resource{Kind: "server", ID: i.ResourceID, workspace: s.trustWorkspaceConnections}
		case s.trustWorkspaceConnections && relaygit.ValidWorkspaceRequest(req):
			r = resource{Kind: "gitlab", ID: i.ResourceID, Target: req.Target, workspace: true}
		case s.trustWorkspaceConnections && req.Kind == "mcp":
			r, _ = s.workspaceMCPResource(i.ResourceID, req)
		case s.trustWorkspaceConnections && req.Kind == relayprotocol.KBSyncKind:
			r, _ = s.workspaceKBSyncResource(i.ResourceID, req)
		}
	}
	return r, r.accepts(i) && r.Target == req.Target && r.Adapter == req.Adapter
}

// workspaceMCPAdapters are the services a workspace may reach through the
// station's own bundled adapter instead of an installed MCP server.
var workspaceMCPAdapters = []string{"ones", "ones-wiki", "confluence", "sonarqube", "devops", "rbt", "nexus"}

// maxWorkspaceMCPHeaders bounds the replayable headers one workspace MCP server
// may hand the station.
const maxWorkspaceMCPHeaders = 8

// workspaceMCPResource describes an MCP call a workspace made for one of its own
// servers. A registered station keeps no entry for it: the workspace configured
// the target or the adapter, and the form of the call bounds what it reaches.
func (s *calls) workspaceMCPResource(id string, req relayprotocol.Request) (resource, bool) {
	adapter, ok := workspaceMCPShape(req)
	if !ok {
		return resource{}, false
	}
	r := resource{Kind: "mcp", ID: id, Target: req.Target, Adapter: adapter, Tools: []string{"*"}, PersonalBasic: true, workspace: true}
	if r.Adapter != "" {
		// The station runs the adapter it was built with and the interpreter it
		// can find, exactly as it does for a manifest entry that omits both.
		bundle, python, err := s.adapterRuntime()
		if err != nil {
			return resource{}, false
		}
		r.BundleDir, r.Python = bundle, python
	}
	if !validResource(r) {
		return resource{}, false
	}
	return r, true
}

// adapterRuntime resolves the embedded adapter bundle and a Python on PATH once
// per station run: a workspace may change MCP servers at any time, and writing
// the bundle again for every call would put the disk in the call path.
func (s *calls) adapterRuntime() (bundle, python string, err error) {
	s.adapterOnce.Do(func() {
		if s.adapterBundleDir, s.adapterErr = adapterBundle(s.directory); s.adapterErr != nil {
			return
		}
		s.adapterPython, s.adapterErr = defaultPython()
	})
	return s.adapterBundleDir, s.adapterPython, s.adapterErr
}

// workspaceMCPShape reports the adapter an MCP call names and whether the call
// itself is well formed, without touching the station's own files.
func workspaceMCPShape(req relayprotocol.Request) (string, bool) {
	if req.Kind != "mcp" || req.Operation != "rpc" || req.Repository != "" || req.Query != "" ||
		req.ActivityPath != "" || req.VersionTwo || req.Provider != "" || req.ReleaseSHA256 != "" ||
		req.ContentLength < -1 || req.ContentLength > maxRPCInput {
		return "", false
	}
	if req.Adapter != "" && (req.Target != "" || len(req.Auth.Headers) != 0 || !slices.Contains(workspaceMCPAdapters, req.Adapter)) {
		return "", false
	}
	switch req.Auth.Mode {
	case "fixed":
		// The workspace's own headers stand in for a manifest credential, so a
		// station may replay them; a personal credential never travels this way.
		if req.Auth.Username != "" || req.Auth.Secret != "" || req.Auth.Token != "" || req.Auth.PAT != "" || len(req.Auth.Headers) > maxWorkspaceMCPHeaders {
			return "", false
		}
	case "personal":
		if req.Auth.PAT != "" {
			if len(req.Auth.PAT) > relayprotocol.MaxPATBytes {
				return "", false
			}
		} else if !basicCredential(req.Auth) {
			return "", false
		}
		if req.Auth.Token != "" && !relayprotocol.ValidToken(req.Auth.Token) {
			return "", false
		}
	default:
		return "", false
	}
	return req.Adapter, true
}

// workspaceKBSyncResource describes a native knowledge-base read for a source
// the workspace defined. The site stays this deployment's default for the
// provider: only a manifest entry may point a sync somewhere else.
func (s *calls) workspaceKBSyncResource(id string, req relayprotocol.Request) (resource, bool) {
	if !req.ValidKBSyncCall() || req.Target != "" || !slices.Contains(workspaceMCPAdapters, req.Adapter) {
		return resource{}, false
	}
	return resource{Kind: "mcp", ID: id, Adapter: req.Adapter, workspace: true}, true
}

// workspaceConnectionsDisabled reports whether a well-formed workspace
// connection call was turned down only because this station's operator has not
// enabled workspace connections. Ruling out a fixed resource keeps an ordinary
// denial of a configured target a plain refusal.
func (s *calls) workspaceConnectionsDisabled(i relayprotocol.Invoke, req relayprotocol.Request) bool {
	if s.trustWorkspaceConnections || i.Kind == "station" || s.resources[i.ResourceID].ID != "" {
		return false
	}
	if relaygit.ValidWorkspaceRequest(req) || req.ValidServerCall() || req.ValidKBSyncCall() {
		return true
	}
	_, mcp := workspaceMCPShape(req)
	return mcp
}

func readCallBody(ws *websocket.Conn, writer *io.PipeWriter, remaining int64) {
	defer writer.CloseWithError(errInvalid)
	ended := false
	for {
		kind, data, err := ws.ReadMessage()
		if err != nil || ended {
			return
		}
		switch kind {
		case websocket.BinaryMessage:
			if remaining >= 0 {
				if int64(len(data)) > remaining {
					return
				}
				remaining -= int64(len(data))
			}
			if _, err := writer.Write(data); err != nil {
				return
			}
		case websocket.TextMessage:
			var end relayprotocol.End
			if strictJSON(data, &end) != nil || end.Type != "end" || remaining > 0 {
				return
			}
			writer.Close()
			ended = true
		default:
			return
		}
	}
}

func (s *calls) perform(ctx context.Context, r resource, req relayprotocol.Request, body io.Reader) (*http.Response, error) {
	if req.ActivityPath != "" && (r.Kind != "gitlab" || req.Operation != string(relaygit.RepositoryActivity)) {
		return nil, errInvalid
	}
	if req.Operation == string(relaygit.RepositoryActivity) && len(req.Auth.Headers) != 0 {
		return nil, errInvalid
	}
	if r.Kind == "server" {
		return s.performServer(ctx, r, req, body)
	}
	if r.Kind == "station" {
		return s.performUpgrade(ctx, req, body)
	}
	auth := req.Auth
	if auth.Mode != "personal" && auth.Mode != "fixed" && auth.Mode != "token" || auth.Token != "" && (auth.Mode != "personal" || !relayprotocol.ValidToken(auth.Token)) {
		return nil, errDenied
	}
	if !validCallAuth(r, req, auth) {
		return nil, errDenied
	}
	if auth.Mode == "fixed" && r.CredentialFile != "" {
		data, err := privateData(r.CredentialFile, maxIdentityBytes)
		if err != nil {
			return nil, errDenied
		}
		var local relayprotocol.Auth
		if strictJSON(data, &local) != nil {
			return nil, errDenied
		}
		local.Mode = "fixed"
		auth = local
	}
	if req.Kind == "kbsync" {
		return runKBSync(ctx, s.http, r, req, auth, body)
	}
	if r.Kind == "mcp" {
		// A workspace-defined server lives on the workspace's own network, which
		// the station reaches directly: its proxy would stand between the two.
		if r.workspace && s.workspaceHTTP != nil {
			return runMCP(ctx, s.workspaceHTTP, r, auth, body)
		}
		return runMCP(ctx, s.http, r, auth, body)
	}
	if len(auth.Headers) != 0 {
		return nil, errDenied
	}
	instance, err := url.Parse(r.Target)
	if err != nil {
		return nil, errDenied
	}
	switch req.Operation {
	case "fetch", "push", "merge_requests", "api":
	default:
		if req.ContentLength > 0 {
			return nil, errInvalid
		}
		b, err := io.ReadAll(io.LimitReader(body, 1))
		if err != nil || len(b) > 0 {
			return nil, errInvalid
		}
		body = nil
	}
	client := s.http
	if r.workspace {
		client = s.workspaceHTTP
	}
	res, err := relaygit.Perform(ctx, client, instance, relaygit.Request{Operation: relaygit.Operation(req.Operation), Repository: req.Repository, ActivityPath: req.ActivityPath, Query: req.Query, Mode: auth.Mode, Provider: req.Provider, Username: auth.Username, Secret: auth.Secret, Token: auth.Token, VersionTwo: req.VersionTwo, ContentLength: req.ContentLength}, body)
	// A token check answers 403 when the token is real but lacks the scope the
	// account endpoint needs. Report it as a refused token: the caller cannot
	// act on a permission denial the same way it acts on a broken station.
	if err != nil && req.Operation == string(relaygit.WhoAmI) {
		var upstream *relaygit.UpstreamError
		if errors.As(err, &upstream) && upstream.Status == http.StatusForbidden {
			return nil, &callRefusal{status: http.StatusUnauthorized, code: relayprotocol.CodeHostTokenScope}
		}
	}
	return res, err
}

func writeCallResult(ws *websocket.Conn, operation string, res *http.Response, callErr error) {
	status, media := http.StatusBadGateway, "application/octet-stream"
	var nextPage *int
	var body io.Reader
	issued := ""
	code := ""
	upstreamStatus := 0
	if callErr == nil && res != nil {
		status = res.StatusCode
		media = res.Header.Get("Content-Type")
		body = res.Body
		if token := res.Header.Get(relayprotocol.IssuedTokenHeader); relayprotocol.ValidToken(token) {
			issued = token
		}
		if operation == string(relaygit.RepositoryActivity) && res.Header.Values("X-Next-Page") != nil {
			n, _ := strconv.Atoi(res.Header.Get("X-Next-Page"))
			nextPage = &n
		}
	} else {
		var upstream *relaygit.UpstreamError
		var refusal *callRefusal
		var kbFailure *kbSyncFailure
		switch {
		case operation == string(relaygit.RepositoryActivity) && errors.Is(callErr, context.DeadlineExceeded):
			status = http.StatusGatewayTimeout
		case errors.Is(callErr, errBusy):
			status = http.StatusTooManyRequests
		case errors.As(callErr, &refusal):
			// A refusal carries the code the server turns into a message, so a
			// disabled workspace connection is not reported as a bad token.
			status, code = refusal.status, refusal.code
		case errors.Is(callErr, errDenied):
			status = http.StatusForbidden
		case errors.Is(callErr, errInvalid):
			status = http.StatusBadRequest
		case errors.Is(callErr, errUnauthorized):
			status = http.StatusUnauthorized
		case errors.As(callErr, &kbFailure):
			// A native sync read says what it refused; the server shows that
			// reason instead of "the knowledge base is unavailable (HTTP 502)".
			status = kbFailure.status
			data, _ := json.Marshal(map[string]string{"error": kbFailure.message})
			body, media = bytes.NewReader(data), "application/json"
		case errors.As(callErr, &upstream):
			status = upstream.Status
			upstreamStatus = upstream.Status
		}
		if code != "" {
			data, _ := json.Marshal(map[string]string{"error": code})
			body, media = bytes.NewReader(data), "application/json"
		}

	}
	ws.SetWriteDeadline(time.Now().Add(30 * time.Second))
	if ws.WriteJSON(relayprotocol.Response{Type: "response", Status: status, ContentType: media, ActivityNextPage: nextPage, Token: issued, UpstreamStatus: upstreamStatus}) != nil {
		return
	}
	endErr := ""
	if body != nil {
		buf := make([]byte, relayprotocol.MaxFrameBytes)
		for {
			n, err := body.Read(buf)
			if n > 0 {
				ws.SetWriteDeadline(time.Now().Add(30 * time.Second))
				if ws.WriteMessage(websocket.BinaryMessage, buf[:n]) != nil {
					return
				}
			}
			if err == io.EOF {
				break
			}
			if err != nil {
				endErr = "upstream response interrupted"
				break
			}
		}
	}
	ws.SetWriteDeadline(time.Now().Add(30 * time.Second))
	ws.WriteJSON(relayprotocol.End{Type: "end", Error: endErr})
}
