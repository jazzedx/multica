package handler

import (
	"context"
	"errors"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/integrations/vcs"
	"github.com/multica-ai/multica/server/internal/middleware"
	"github.com/multica-ai/multica/server/internal/relay"
	"github.com/multica-ai/multica/server/internal/relaygit"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"io"
	"log/slog"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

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
		h.serveRelayGit(w, r, conn, member.UserID.String(), "list_projects", "", "application/json")
		return
	}
	op, repo, media := gitExchange(r, chi.URLParam(r, "*"))
	if op == "" {
		writeError(w, 400, "invalid Git request")
		return
	}
	h.serveRelayGit(w, r, conn, member.UserID.String(), op, repo, media)
}
func (h *Handler) relayGitPersonalAllowed(conn db.VcsConnection, user string) bool {
	return user != "" && h.PoissonAccounts != nil && h.relayPersonalAllowed(conn.RelayID.String(), conn.InstanceUrl, "")
}

func (h *Handler) relayGitAuth(ctx context.Context, conn db.VcsConnection, user string) (relay.Auth, error) {
	auth := relay.Auth{Mode: conn.AuthMode}
	var err error
	switch auth.Mode {
	case "personal":
		if !h.relayGitPersonalAllowed(conn, user) {
			return relay.Auth{}, errors.New("personal access unavailable")
		}
		auth.Username, auth.Secret, err = h.PoissonAccounts.Get(ctx, user)
	case "fixed":
		switch conn.Provider {
		case "gitea", "forgejo":
			auth.Username = strings.TrimSpace(conn.AccountLogin)
			if auth.Username == "" {
				auth.Username = "oauth2"
			}
		default:
			auth.Username = "oauth2"
		}
		auth.Secret, err = h.openVCSSecret(conn.AccessTokenEncrypted)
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
func (h *Handler) serveDirectGit(w http.ResponseWriter, r *http.Request, conn db.VcsConnection, op, repo, media string) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	ctx := r.Context()
	auth, err := h.relayGitAuth(ctx, conn, "")
	if err != nil {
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
		case errors.As(err, &upstream) && (upstream.Status == 401 || upstream.Status == 403 || upstream.Status == 404 || upstream.Status == 429):
			w.WriteHeader(upstream.Status)
		default:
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

func (h *Handler) serveRelayGit(w http.ResponseWriter, r *http.Request, conn db.VcsConnection, user, op, repo, media string) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if h.RelaySessions == nil || !h.PoissonRequestHTTPS(r) {
		writeError(w, 503, "HTTPS relay unavailable")
		return
	}
	ctx := r.Context()
	auth, err := h.relayGitAuth(ctx, conn, user)
	if err != nil {
		writeError(w, 403, err.Error())
		return
	}
	req := relay.Request{ResourceID: conn.ID.String(), Kind: "gitlab", Target: conn.InstanceUrl, Operation: op, Repository: repo, VersionTwo: r.Header.Get("Git-Protocol") == "version=2", Auth: auth}
	var body io.ReadCloser
	if r.Method == http.MethodPost {
		body = r.Body
		req.ContentLength = r.ContentLength
		_ = http.NewResponseController(w).EnableFullDuplex()
	}
	if op == "list_projects" {
		req.Query = r.URL.Query().Get("query")
		if len(req.Query) > 512 {
			writeError(w, 400, "query too long")
			return
		}
	}
	ctx = h.withRelayToken(ctx, conn.RelayID.String(), user, &req)
	res, err := h.RelaySessions.Dispatch(ctx, conn.WorkspaceID.String(), conn.RelayID.String(), req, body)
	if err != nil {
		writeError(w, 502, "GitLab relay unavailable")
		return
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		switch res.StatusCode {
		case 401, 403, 404, 429:
			w.WriteHeader(res.StatusCode)
		default:
			w.WriteHeader(502)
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
