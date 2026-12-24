package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/integrations/vcs"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/poissonaccount"
	"github.com/multica-ai/multica/server/internal/relay"
	"github.com/multica-ai/multica/server/internal/relaygit"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/relayprotocol"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
)

// errPersonalIdentityMissing is returned to the agent, so it names the fix.
// The write is refused rather than retried with a shared credential: work a
// run pushes must be credited to the member who asked for it (VTX-91).
var errPersonalIdentityMissing = errors.New("this code host acts as the requesting member, who has not bound a token for it, so the push, pull request or merge was refused; bind one under Settings → Connected accounts")

// relayProvider is the wire provider of a code host; GitLab stays empty so
// older stations keep accepting its calls.
func relayProvider(provider string) string {
	if provider == "gitlab" {
		return ""
	}
	return provider
}

// relayRefusalCode reads the code a station put in a denied call. A station
// older than this server sends no body, so an empty code means the server has
// only the status to go on.
func relayRefusalCode(body io.Reader) string {
	var refusal struct {
		Error string `json:"error"`
	}
	data, err := io.ReadAll(io.LimitReader(body, 257))
	if err != nil || len(data) > 256 || json.Unmarshal(data, &refusal) != nil {
		return ""
	}
	return refusal.Error
}

// relayRefusalMessage names the change that lets a denied call succeed. An
// unrecognized code stays empty so the caller keeps its own wording.
func relayRefusalMessage(code string) string {
	if code == relayprotocol.WorkspaceConnectionsDisabled {
		return `the relay station has workspace connections turned off; set "trust_workspace_connections": true in its relay/resources.json (removing the line also enables them) and restart it`
	}
	return ""
}

// errRelayRefused is a station denial whose reason this server could not read,
// so the two possible causes are both named: a station whose operator turned
// workspace connections off, and one older than this server.
var errRelayRefused = errors.New("the relay station refused the request; check that workspace connections are not turned off on it and that it is up to date")

// errRelayWorkspaceConnectionsDisabled is the same denial with the reason the
// station sent: nothing is wrong with the request or the version.
var errRelayWorkspaceConnectionsDisabled = errors.New(relayRefusalMessage(relayprotocol.WorkspaceConnectionsDisabled))

var relayRepository = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]*(/[A-Za-z0-9_][A-Za-z0-9_.-]*)+$`)

func gitExchange(r *http.Request, path string) (op, repo, media string) {
	var service, format string
	switch {
	case r.Method == http.MethodGet && strings.HasSuffix(path, ".git/info/refs"):
		repo = strings.TrimSuffix(path, ".git/info/refs")
		service = r.URL.Query().Get("service")
		if r.URL.RawQuery != "service="+service {
			return "", "", ""
		}
		format = "advertisement"
		switch service {
		case "git-upload-pack":
			op = "discover_fetch"
		case "git-receive-pack":
			op = "discover_push"
		default:
			return "", "", ""
		}
	case r.Method == http.MethodPost && r.URL.RawQuery == "":
		var found bool
		repo, service, found = strings.Cut(path, ".git/")
		if !found {
			return "", "", ""
		}
		switch service {
		case "git-upload-pack":
			op = "fetch"
		case "git-receive-pack":
			op = "push"
		default:
			return "", "", ""
		}
		typ, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if typ != "application/x-"+service+"-request" {
			return "", "", ""
		}
		format = "result"
	default:
		return "", "", ""
	}
	if len(repo) > 4096 || !relayRepository.MatchString(repo) {
		return "", "", ""
	}
	return op, repo, "application/x-" + service + "-" + format
}
func (h *Handler) relayGitConnection(w http.ResponseWriter, r *http.Request, ws, id pgtype.UUID) (db.VcsConnection, bool) {
	conn, err := h.Queries.GetVCSConnectionByID(r.Context(), id)
	if err != nil || conn.WorkspaceID != ws || !conn.RelayID.Valid || !relayGitProvider(conn.Provider) {
		writeError(w, 404, "Git relay connection not found")
		return conn, false
	}
	return conn, true
}
func (h *Handler) MemberRelayGit(w http.ResponseWriter, r *http.Request) {
	member, ok := middleware.MemberFromContext(r.Context())
	if !ok || isMachineCredentialActor(r) {
		writeError(w, 403, "member credential required")
		return
	}
	ws, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "workspace id")
	if !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "connectionId"), "connection id")
	if !ok {
		return
	}
	conn, ok := h.relayGitConnection(w, r, ws, id)
	if !ok {
		return
	}
	if strings.HasSuffix(r.URL.Path, "/projects") && chi.URLParam(r, "*") == "" {
		h.serveRelayGit(w, r, conn, member.UserID.String(), "list_projects", "", "application/json", nil)
		return
	}
	op, repo, media := gitExchange(r, chi.URLParam(r, "*"))
	if op == "" {
		writeError(w, 400, "invalid Git request")
		return
	}
	h.serveRelayGit(w, r, conn, member.UserID.String(), op, repo, media, nil)
}

// relayGitPersonalAllowed reports whether a relay GitLab may sign user in with
// their Poisson domain account, the fallback when they bound no token.
func (h *Handler) relayGitPersonalAllowed(conn db.VcsConnection, user string) bool {
	return user != "" && h.PoissonAccounts != nil && conn.Provider == "gitlab" && conn.RelayID.Valid && h.relayPersonalAllowed(conn.RelayID.String(), conn.InstanceUrl, "")
}

// codeHostIdentity returns the token user bound for conn's instance in
// identity settings, or ok=false when they bound none.
func (h *Handler) codeHostIdentity(ctx context.Context, conn db.VcsConnection, user string) (login, token string, ok bool, err error) {
	if user == "" || h.PoissonAccounts == nil {
		return "", "", false, nil
	}
	login, token, err = h.PoissonAccounts.CodeHostToken(ctx, user, vcs.NormalizeInstanceURL(conn.InstanceUrl))
	if errors.Is(err, poissonaccount.ErrNotConfigured) {
		return "", "", false, nil
	}
	return login, token, err == nil, err
}

// gitUsername is the Basic-auth user for a token. Stations accept only
// oauth2, which Gitea and Forgejo ignore for token passwords.
func gitUsername(conn db.VcsConnection, login string) string {
	if !conn.RelayID.Valid && (conn.Provider == "gitea" || conn.Provider == "forgejo") && strings.TrimSpace(login) != "" {
		return strings.TrimSpace(login)
	}
	return "oauth2"
}

// personalTokenMissing lists the personal-mode code hosts among repos that the
// requesting member has no usable identity for. A write there is refused
// (errPersonalIdentityMissing), so the claim names the host instead of leaving
// the agent to discover it at push time (VTX-91).
func (h *Handler) personalTokenMissing(ctx context.Context, conns []db.VcsConnection, repos []RepoData, user string) []string {
	if user == "" || h.PoissonAccounts == nil {
		return nil
	}
	var missing []string
	for _, repo := range repos {
		conn, ok := matchingCodeHost(conns, repo.URL)
		if !ok || conn.AuthMode != "personal" || !proxiedGitConnection(conn) {
			continue
		}
		if _, token, bound, err := h.codeHostIdentity(ctx, conn, user); err != nil || bound || token != "" || h.relayGitPersonalAllowed(conn, user) {
			continue
		}
		instance := vcs.NormalizeInstanceURL(conn.InstanceUrl)
		if instance != "" && !slices.Contains(missing, instance) {
			missing = append(missing, instance)
		}
	}
	return missing
}

func (h *Handler) relayGitAuth(ctx context.Context, conn db.VcsConnection, user string) (relay.Auth, error) {
	auth := relay.Auth{Mode: conn.AuthMode}
	var err error
	switch auth.Mode {
	case "personal":
		login, token, ok, lookupErr := h.codeHostIdentity(ctx, conn, user)
		switch {
		case lookupErr != nil:
			return relay.Auth{}, errors.New("credential unavailable")
		case ok:
			return relay.Auth{Mode: "token", Username: gitUsername(conn, login), Secret: token}, nil
		case !h.relayGitPersonalAllowed(conn, user):
			return relay.Auth{}, errPersonalIdentityMissing
		}
		auth.Username, auth.Secret, err = h.PoissonAccounts.Get(ctx, user)
	case "fixed":
		login, token, ok := h.vcsTeamCredential(conn)
		if !ok {
			return relay.Auth{}, errors.New("credential unavailable")
		}
		auth.Username = gitUsername(conn, login)
		auth.Secret = token
	default:
		return relay.Auth{}, errors.New("invalid authentication mode")
	}
	if err != nil || auth.Secret == "" {
		return relay.Auth{}, errors.New("credential unavailable")
	}
	return auth, nil
}

// withRelayToken lends a personal relay call the service token the station
// issued for this user earlier, and returns a context that caches the token
// the station issues when that one is missing or rejected.
func (h *Handler) withRelayToken(ctx context.Context, relayID, user string, req *relay.Request) context.Context {
	if req.Auth.Mode != "personal" || user == "" || h.PoissonAccounts == nil || req.Kind == "mcp" && req.Adapter == "" {
		return ctx
	}
	service := req.Kind + ":" + relayID + ":" + req.Adapter
	if req.Kind == "gitlab" {
		service = req.Kind + ":" + relayID + ":" + vcs.NormalizeInstanceURL(req.Target)
	}
	username := req.Auth.Username
	if token, err := h.PoissonAccounts.Token(ctx, user, service, username); err == nil {
		req.Auth.Token = token
	}
	return relay.WithIssuedToken(ctx, func(token string) {
		storeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		if err := h.PoissonAccounts.SetToken(storeCtx, user, service, username, token); err != nil {
			slog.Warn("relay service token not cached", "service", service, "error", err)
		}
	})
}

var directGitClient = &http.Client{Transport: http.DefaultTransport.(*http.Transport).Clone()}

// serveDirectGit forwards Git smart HTTP to a code host the API reaches
// itself, so runtimes without a route to that host still clone and push.
func (h *Handler) serveDirectGit(w http.ResponseWriter, r *http.Request, conn db.VcsConnection, user, op, repo, media string) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	ctx := r.Context()
	auth, err := h.relayGitAuth(ctx, conn, user)
	if err != nil {
		logRelayGitDenied(r, relayprotocol.GitDeniedCredential, "", conn.ID.String(), repo)
		w.Header().Set(relayprotocol.GitDeniedStageHeader, relayprotocol.GitDeniedCredential)
		writeError(w, 403, err.Error())
		return
	}
	instance, err := url.Parse(vcs.NormalizeInstanceURL(conn.InstanceUrl))
	if err != nil {
		writeError(w, 502, "invalid code host")
		return
	}
	var body io.Reader
	length := int64(-1)
	if r.Method == http.MethodPost {
		body = r.Body
		length = r.ContentLength
		_ = http.NewResponseController(w).EnableFullDuplex()
	}
	res, err := relaygit.Exchange(ctx, directGitClient, instance, repo, relaygit.Operation(op), auth.Username, auth.Secret, r.Header.Get("Git-Protocol") == "version=2", body, length)
	if err != nil {
		var upstream *relaygit.UpstreamError
		switch {
		case errors.As(err, &upstream) && upstream.Status == 401:
			logRelayGitDenied(r, relayprotocol.GitDeniedUpstreamPermission, "", conn.ID.String(), repo)
			writeRelayGitDenied(w, relayprotocol.GitDeniedUpstreamPermission)
		case errors.As(err, &upstream) && (upstream.Status == 403 || upstream.Status == 404 || upstream.Status == 429):
			logRelayGitDenied(r, relayprotocol.GitDeniedUpstreamPermission, "", conn.ID.String(), repo)
			writeRelayGitStatus(w, upstream.Status, relayprotocol.GitDeniedUpstreamPermission)
		default:
			logRelayGitDenied(r, relayprotocol.GitDeniedUpstreamPermission, "", conn.ID.String(), repo)
			w.Header().Set(relayprotocol.GitDeniedStageHeader, relayprotocol.GitDeniedUpstreamPermission)
			writeError(w, 502, "code host unavailable")
		}
		return
	}
	defer res.Body.Close()
	w.Header().Set("Content-Type", media)
	w.WriteHeader(200)
	if _, err := io.Copy(w, res.Body); err != nil {
		panic(http.ErrAbortHandler)
	}
}

// A request with a stream can be routed before dispatch but cannot be replayed.
// Buffered reads get an independent reader for each attempt.
type gitRelayCall struct {
	user       string
	boardToken bool
	readOnly   bool
	payload    []byte
	stream     io.ReadCloser
	recheck    func(context.Context) bool
}

// tryDirectGitRelay lets an adaptive connection prefer a direct path when the
// API process can reach the code host. Buffered requests can be replayed
// through the relay pool after a transport failure; streams cannot.
func (h *Handler) tryDirectGitRelay(ctx context.Context, conn db.VcsConnection, request relay.Request, call gitRelayCall) (*http.Response, bool) {
	if connectionModeOrDefault(conn.ConnectionMode) != connectionModeAdaptive || call.stream != nil {
		return nil, false
	}
	op := relaygit.Operation(request.Operation)
	if op != relaygit.DiscoverFetch && op != relaygit.Fetch && op != relaygit.DiscoverPush && op != relaygit.Push {
		return nil, false
	}
	instance, err := url.Parse(vcs.NormalizeInstanceURL(conn.InstanceUrl))
	if err != nil {
		return nil, false
	}
	username, credential := request.Auth.Username, request.Auth.Secret
	if username == "" || credential == "" {
		return nil, false
	}
	discovery := op == relaygit.DiscoverFetch || op == relaygit.DiscoverPush
	var body io.Reader
	if !discovery {
		if call.payload == nil {
			return nil, false
		}
		body = bytes.NewReader(call.payload)
	}
	res, err := relaygit.Exchange(ctx, directGitClient, instance, request.Repository, op, username, credential, request.VersionTwo, body, request.ContentLength)
	if err != nil {
		var upstream *relaygit.UpstreamError
		if errors.As(err, &upstream) {
			// The code host answered: direct connectivity works, so do not
			// silently fall back to another station for a refusal.
			return nil, false
		}
		return nil, false
	}
	return res, true
}

func (h *Handler) dispatchGitRelay(ctx context.Context, conn db.VcsConnection, request relay.Request, call gitRelayCall) (*http.Response, error) {
	if res, ok := h.tryDirectGitRelay(ctx, conn, request, call); ok {
		return res, nil
	}
	request.Kind = "gitlab"
	request.Provider = relayProvider(conn.Provider)
	request.Target = conn.InstanceUrl
	request.ResourceID = conn.ID.String()
	primary := conn.RelayID.String()
	route := relayRoute{
		Workspace: conn.WorkspaceID.String(), Kind: "vcs", Resource: conn.ID.String(), Primary: primary,
		UpdatedAt: conn.UpdatedAt.Time, Fallbacks: conn.RelayFallbackIds,
		UsePool:  usesRelay(connectionModeOrDefault(conn.ConnectionMode)),
		ReadOnly: call.readOnly && call.stream == nil,
		Allowed: func(station string) bool {
			switch request.Auth.Mode {
			case "fixed":
				// A station-local credential file can override a fixed identity.
				return station == primary
			case "personal":
				return h.relayPersonalAllowed(station, conn.InstanceUrl, "")
			case "token":
				// The board has its own workspace read token. A member's host
				// token requires an approved destination on any alternate.
				return station == primary || (call.boardToken && request.Operation == "repository_activity") || h.relayGitTokenAllowed(station, conn.Provider, conn.InstanceUrl)
			default:
				return false
			}
		},
	}
	retry := false
	return h.dispatchRouted(ctx, route, func(attempt context.Context, station string) (*http.Response, error) {
		if retry {
			if call.recheck != nil && !call.recheck(attempt) {
				return nil, errGitRelayGrantChanged
			}
			if call.user != "" {
				member, err := h.Queries.GetMemberByUserAndWorkspace(attempt, db.GetMemberByUserAndWorkspaceParams{UserID: parseUUID(call.user), WorkspaceID: conn.WorkspaceID})
				if err != nil || !roleAllowed(member.Role, "member", "owner", "admin") {
					return nil, errGitRelayGrantChanged
				}
			}
			if call.user != "" && !call.boardToken && conn.AuthMode == "personal" {
				live, err := h.relayGitAuth(attempt, conn, call.user)
				if err != nil || live.Mode != request.Auth.Mode || live.Username != request.Auth.Username || live.Secret != request.Auth.Secret {
					return nil, errGitRelayGrantChanged
				}
			}
		}
		retry = true
		// A service token issued by one station must never reach another.
		req := request
		req.Auth.Token = ""
		attempt = h.withRelayToken(attempt, station, call.user, &req)
		body := call.stream
		if call.payload != nil {
			body = io.NopCloser(bytes.NewReader(call.payload))
		}
		return h.RelaySessions.Dispatch(attempt, route.Workspace, station, req, body)
	})
}

var errGitRelayGrantChanged = errors.New("Git access changed while retrying a read")

func (h *Handler) serveRelayGit(w http.ResponseWriter, r *http.Request, conn db.VcsConnection, user, op, repo, media string, recheck func(context.Context) bool) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if h.RelaySessions == nil || !h.PoissonRequestHTTPS(r) {
		writeError(w, 503, "HTTPS relay unavailable")
		return
	}
	ctx := r.Context()
	auth, err := h.relayGitAuth(ctx, conn, user)
	if err != nil {
		logRelayGitDenied(r, relayprotocol.GitDeniedCredential, "", conn.ID.String(), repo)
		w.Header().Set(relayprotocol.GitDeniedStageHeader, relayprotocol.GitDeniedCredential)
		writeError(w, 403, err.Error())
		return
	}
	req := relay.Request{Operation: op, Repository: repo, VersionTwo: r.Header.Get("Git-Protocol") == "version=2", Auth: auth}
	call := gitRelayCall{user: user, recheck: recheck, readOnly: op == "discover_fetch" || op == "discover_push" || op == "list_projects" || op == "fetch"}
	if r.Method == http.MethodPost {
		req.ContentLength = r.ContentLength
		_ = http.NewResponseController(w).EnableFullDuplex()
		// Small upload-pack negotiations are read-only. Keep pushes, large
		// requests and requests without a declared length streaming.
		if op == "fetch" && (len(conn.RelayFallbackIds) > 0 || connectionModeOrDefault(conn.ConnectionMode) == connectionModeAdaptive) && r.ContentLength >= 0 && r.ContentLength <= 64<<10 {
			call.payload, err = io.ReadAll(io.LimitReader(r.Body, r.ContentLength+1))
			if err != nil || int64(len(call.payload)) != r.ContentLength {
				writeError(w, http.StatusBadRequest, "invalid Git request body")
				return
			}
		} else {
			call.stream = r.Body
		}
	}
	if op == "list_projects" {
		req.Query = r.URL.Query().Get("query")
		if len(req.Query) > 512 {
			writeError(w, 400, "query too long")
			return
		}
	}
	res, err := h.dispatchGitRelay(ctx, conn, req, call)
	if errors.Is(err, errGitRelayGrantChanged) {
		logRelayGitDenied(r, relayprotocol.GitDeniedTaskIdentity, "", conn.ID.String(), repo)
		writeRelayGitDenied(w, relayprotocol.GitDeniedTaskIdentity)
		return
	}
	if err != nil {
		logRelayGitDenied(r, relayprotocol.GitDeniedRelayForward, "", conn.ID.String(), repo)
		w.Header().Set(relayprotocol.GitDeniedStageHeader, relayprotocol.GitDeniedRelayForward)
		writeError(w, 502, "GitLab relay unavailable")
		return
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		stage := relayprotocol.GitDeniedUpstreamPermission
		if res.StatusCode == 502 || res.StatusCode == 503 || res.StatusCode == 504 {
			stage = relayprotocol.GitDeniedRelayForward
		}
		logRelayGitDenied(r, stage, "", conn.ID.String(), repo)
		switch res.StatusCode {
		case 401:
			writeRelayGitDenied(w, stage)
		case 403, 404, 429:
			writeRelayGitStatus(w, res.StatusCode, stage)
		default:
			writeRelayGitStatus(w, 502, stage)
		}
		return
	}
	typ, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if typ != media {
		writeError(w, 502, "invalid GitLab response")
		return
	}
	w.Header().Set("Content-Type", media)
	w.WriteHeader(200)
	if _, err := io.Copy(w, res.Body); err != nil {
		panic(http.ErrAbortHandler)
	}
}
