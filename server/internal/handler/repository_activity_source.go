package handler

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/repoactivity"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type repositorySource struct {
	ID                    string `json:"id"`
	Name                  string `json:"name"`
	Provider              string `json:"provider"`
	Description           string `json:"description"`
	Status                string `json:"status"`
	remote                *url.URL
	base, tokenCiphertext string
	installations         []int64
	relayConnection       *db.VcsConnection
	relayMember           string
	relayError            error
	// boardTokenCiphertext is the connection's board service token: a fixed
	// credential the workspace's admins store so reads do not depend on every
	// member binding their own. boardToken is that secret decrypted once for
	// this request, and boardLogin is the account it authenticates as.
	boardTokenCiphertext string
	boardToken           string
	boardLogin           string
	// personalConnection is a direct code host that acts as each member, so the
	// token is the requesting member's own binding rather than the connection's.
	personalConnection *db.VcsConnection
	personalToken      string
	sshReport          *repoactivity.SSHReport
}

var sshRepositorySegment = regexp.MustCompile(`^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,254}$`)

func repositoryURL(raw string) (*url.URL, bool) {
	s := strings.TrimSpace(raw)
	if !strings.Contains(s, "://") {
		host, path, ok := strings.Cut(s, ":")
		if !ok || strings.ContainsAny(host, "/\\") {
			return nil, false
		}
		s = "ssh://" + host + "/" + path
	}
	u, err := url.Parse(s)
	if err != nil || u.Hostname() == "" || u.ForceQuery || u.RawQuery != "" || strings.Contains(s, "#") || u.RawPath != "" {
		return nil, false
	}
	switch u.Scheme {
	case "http", "https":
		if u.User != nil {
			return nil, false
		}
	case "ssh":
		if _, hasPassword := u.User.Password(); hasPassword {
			return nil, false
		}
	default:
		return nil, false
	}
	u.Host = strings.ToLower(u.Host)
	u.Path = strings.TrimSuffix(strings.TrimRight(u.Path, "/"), ".git")
	parts := strings.Split(strings.TrimPrefix(u.Path, "/"), "/")
	if len(parts) == 1 {
		if u.Scheme != "ssh" || !sshRepositorySegment.MatchString(parts[0]) ||
			(u.User != nil && !sshRepositorySegment.MatchString(u.User.Username())) || strings.HasSuffix(u.Host, ":") {
			return nil, false
		}
		if _, err := netip.ParseAddr(u.Hostname()); err != nil && !sshRepositorySegment.MatchString(u.Hostname()) {
			return nil, false
		}
		if port := u.Port(); port != "" {
			if n, err := strconv.ParseUint(port, 10, 16); err != nil || n == 0 {
				return nil, false
			}
		}
		return u, true
	}
	u.User = nil
	for _, p := range parts {
		if p == "" || p == "." || p == ".." || strings.ContainsAny(p, "\\%?#") || strings.IndexFunc(p, unicode.IsControl) >= 0 {
			return nil, false
		}
	}
	return u, true
}

func sourceConnection(u *url.URL, conns []db.VcsConnection) (db.VcsConnection, bool) {
	if u.Scheme != "ssh" {
		return matchingCodeHost(conns, u.String())
	}
	var best db.VcsConnection
	bestLen := -1
	unique := false
	for _, v := range conns {
		inst, err := url.Parse(v.InstanceUrl)
		if err != nil || (inst.Scheme != "https" && inst.Scheme != "http") || !strings.EqualFold(inst.Hostname(), u.Hostname()) {
			continue
		}
		base := strings.TrimSuffix(inst.Path, "/")
		if !strings.HasPrefix(u.Path, base+"/") {
			continue
		}
		if len(base) > bestLen {
			best, bestLen, unique = v, len(base), true
		} else if len(base) == bestLen {
			unique = false
		}
	}
	return best, unique
}
func repositorySources(ws db.Workspace, conns []db.VcsConnection, insts []db.GithubInstallation, vcsReady bool) ([]repositorySource, error) {
	var refs []workspaceRepoRef
	if len(ws.Repos) > 0 {
		if err := json.Unmarshal(ws.Repos, &refs); err != nil {
			return nil, err
		}
	}
	seen := map[string]bool{}
	out := make([]repositorySource, 0, len(refs))
	for _, ref := range refs {
		v := repositorySource{Name: "Unknown repository", Provider: "unknown", Status: "unsupported", Description: ref.Description}
		identity := ref.URL
		u, ok := repositoryURL(ref.URL)
		if ok {
			v.remote = u
			v.Name = strings.TrimPrefix(u.Path, "/")
			identity = u.Scheme + "://" + u.Host + u.Path
			// A standalone SSH repository has no provider namespace. Never
			// infer a hosting API or reuse its credentials by hostname.
			if u.Scheme == "ssh" && !strings.Contains(v.Name, "/") {
				v.Provider, v.Status = "ssh", "unconfigured"
				identity = u.String()
			} else if conn, found := sourceConnection(u, conns); found {
				inst, err := url.Parse(conn.InstanceUrl)
				if err != nil {
					return nil, err
				}
				base := strings.TrimRight(conn.InstanceUrl, "/")
				v.Name = strings.TrimPrefix(strings.TrimPrefix(u.Path, strings.TrimRight(inst.Path, "/")), "/")
				v.Provider = conn.Provider
				identity = inst.Scheme + "://" + strings.ToLower(inst.Host) + strings.TrimRight(inst.Path, "/") + "/" + v.Name
				parts := strings.Split(v.Name, "/")
				switch {
				case conn.RelayID.Valid && (v.Provider == "gitea" || v.Provider == "forgejo") && len(parts) == 2:
					// The relay's repository activity only speaks GitLab: a
					// station refuses Gitea/Forgejo reads, so routing them
					// through it leaves the repository permanently
					// unconfigured. Read the host directly with the credential
					// the connection holds (board token or its own token).
					v.base = base + "/api/v1/repos/" + url.PathEscape(parts[0]) + "/" + url.PathEscape(parts[1])
				case conn.RelayID.Valid:
					v.relayConnection = &conn
					v.Status = "unconfigured"
				case v.Provider == "gitlab" && len(parts) >= 2:
					v.base = base + "/api/v4/projects/" + url.PathEscape(v.Name)
				case (v.Provider == "gitea" || v.Provider == "forgejo") && len(parts) == 2:
					v.base = base + "/api/v1/repos/" + url.PathEscape(parts[0]) + "/" + url.PathEscape(parts[1])
				}
				v.boardTokenCiphertext = conn.BoardTokenEncrypted
				v.boardLogin = conn.BoardAccountLogin
				if v.base != "" {
					v.tokenCiphertext = conn.AccessTokenEncrypted
					v.Status = "unconfigured"
					if conn.AuthMode == "personal" {
						// The connection holds no token of its own: each member
						// binds theirs, so readiness is per requesting member.
						v.personalConnection = &conn
					}
					if vcsReady && (v.tokenCiphertext != "" || v.boardTokenCiphertext != "") {
						v.Status = "ready"
					}
				}
			} else if u.Host == "github.com" && len(strings.Split(v.Name, "/")) == 2 {
				v.Provider = "github"
				v.Status = "unconfigured"
				owner, name, _ := strings.Cut(v.Name, "/")
				v.base = strings.TrimRight(githubAPIBase, "/") + "/repos/" + url.PathEscape(owner) + "/" + url.PathEscape(name)
				if githubFeaturesEnabled(ws) && isGitHubRepositoryBrowseConfigured() {
					for _, inst := range insts {
						if strings.EqualFold(inst.AccountLogin, owner) {
							v.installations = append(v.installations, inst.InstallationID)
						}
					}
					if len(v.installations) > 0 {
						v.Status = "ready"
					}
				}
			} else {
				v.Status = "unconfigured"
			}
		}
		v.ID = repoactivity.Key(uuidToString(ws.ID) + "\x00" + identity)
		if !seen[v.ID] {
			seen[v.ID] = true
			out = append(out, v)
		}
	}
	return out, nil
}

func (h *Handler) activitySources(w http.ResponseWriter, r *http.Request) ([]repositorySource, pgtype.UUID, db.Member, bool) {
	var none db.Member
	id := chi.URLParam(r, "id")
	wsID, ok := parseUUIDOrBadRequest(w, id, "workspace id")
	if !ok {
		return nil, wsID, none, false
	}
	member, ok := h.workspaceMember(w, r, id)
	if !ok {
		return nil, wsID, none, false
	}
	sources, err := h.activitySourcesFor(r.Context(), r, wsID, member)
	if err != nil {
		switch {
		case errors.Is(err, errActivitySourcesDenied):
			writeError(w, 403, err.Error())
		case errors.Is(err, errActivitySourcesNotFound):
			writeError(w, 404, err.Error())
		default:
			writeError(w, 500, err.Error())
		}
		return nil, wsID, member, false
	}
	return sources, wsID, member, true
}

func (h *Handler) workspaceActivitySources(ctx context.Context, wsID pgtype.UUID) ([]repositorySource, error) {
	ws, err := h.Queries.GetWorkspace(ctx, wsID)
	if err != nil {
		return nil, errActivitySourcesNotFound
	}
	conns, err := h.Queries.ListVCSConnectionsByWorkspace(ctx, wsID)
	if err != nil {
		return nil, errActivitySourcesConnections
	}
	insts, err := h.Queries.ListGitHubInstallationsByWorkspace(ctx, wsID)
	if err != nil {
		return nil, errActivitySourcesInstallations
	}
	sources, err := repositorySources(ws, conns, insts, h.isVCSAvailable() && h.isVCSConfigured())
	if err != nil {
		return nil, errActivitySourcesConfig
	}
	return sources, nil
}

func (h *Handler) openBoardToken(s *repositorySource) bool {
	if s.boardTokenCiphertext == "" || !h.isVCSAvailable() || !h.isVCSConfigured() {
		return false
	}
	token, err := h.openVCSSecret(s.boardTokenCiphertext)
	if err != nil || strings.TrimSpace(token) == "" {
		return false
	}
	s.boardToken = strings.TrimSpace(token)
	return true
}

// activitySourcesFor is activitySources for a caller that resolved the
// workspace and member itself (the dashboard routes take the workspace from
// middleware rather than a path param). It returns an error instead of writing
// one, because a dashboard block that cannot read the code host still has a
// board to serve. Access checks stay here so every reader of a code host goes
// through the same gate.
var (
	errActivitySourcesDenied        = errors.New("workspace repository access denied")
	errActivitySourcesNotFound      = errors.New("workspace not found")
	errActivitySourcesConnections   = errors.New("failed to load workspace connections")
	errActivitySourcesInstallations = errors.New("failed to load workspace installations")
	errActivitySourcesConfig        = errors.New("invalid workspace repository configuration")
)

func (h *Handler) activitySourcesFor(
	ctx context.Context,
	r *http.Request,
	wsID pgtype.UUID,
	member db.Member,
) ([]repositorySource, error) {
	if member.WorkspaceID != wsID || member.Role == "guest" {
		return nil, errActivitySourcesDenied
	}
	sources, err := h.workspaceActivitySources(ctx, wsID)
	if err != nil {
		return nil, err
	}
	personalConfigured := sync.OnceValue(func() bool {
		userID, verified := poissonVerifiedBrowserUser(r)
		if !verified || userID != member.UserID.String() || !h.secureBrowserRequest(r) {
			return false
		}
		configured, err := h.PoissonAccounts.Configured(r.Context(), userID)
		return err == nil && configured
	})
	// The board service token is a workspace credential: reads that resolve it
	// no longer depend on the requesting member's own binding.
	for i := range sources {
		s := &sources[i]
		if s.Provider == "ssh" {
			s.sshReport = repoactivity.LoadSSHReport(h.SSHActivityDir, s.ID, time.Now())
			if s.sshReport != nil {
				s.Status = "ready"
			}
			continue
		}
		if h.openBoardToken(s) {
			// A relayed host still has to be reachable through its station
			// before the token matters, so its route checks stay in place.
			if s.relayConnection == nil {
				if s.base != "" {
					s.Status = "ready"
				}
				continue
			}
			s.relayMember = member.UserID.String()
			s.relayError = h.activityRelayAccess(r, member, *s, personalConfigured)
			if s.relayError == nil {
				s.Status = "ready"
			}
			continue
		}
		if s.relayConnection == nil {
			continue
		}
		s.relayMember = member.UserID.String()
		s.relayError = h.activityRelayAccess(r, member, *s, personalConfigured)
		if s.relayError == nil {
			s.Status = "ready"
		}
	}
	for i := range sources {
		s := &sources[i]
		if s.personalConnection == nil || s.boardToken != "" || !h.isVCSAvailable() || isMachineCredentialActor(r) {
			continue
		}
		_, token, ok, err := h.codeHostIdentity(r.Context(), *s.personalConnection, member.UserID.String())
		if err != nil || !ok || strings.TrimSpace(token) == "" {
			continue
		}
		s.personalToken = strings.TrimSpace(token)
		s.Status = "ready"
	}
	return sources, nil
}

// activityCacheScope names the principal a read's server-side cache may be
// shared across. A workspace token or SSH report is the same for every member;
// a member's own binding is not.
func activityCacheScope(v repositorySource) string {
	if v.sshReport != nil {
		return ""
	}
	if v.boardToken != "" || v.tokenCiphertext != "" {
		return "ws"
	}
	if v.relayConnection != nil && v.relayConnection.AuthMode == "fixed" {
		return "ws"
	}
	if v.relayMember != "" {
		return "member:" + v.relayMember
	}
	return "member"
}

func (h *Handler) activityClient(ctx context.Context, v repositorySource) (repoactivity.Client, func(), error) {
	c := repoactivity.Client{Provider: v.Provider, Base: v.base, CacheScope: activityCacheScope(v)}
	done := func() {}
	if v.relayError != nil {
		return c, done, v.relayError
	}
	if v.Status != "ready" {
		return c, done, repoactivity.ErrDenied
	}
	if v.Provider == "ssh" {
		if v.sshReport == nil || v.sshReport.RepositoryID != v.ID {
			return c, done, repoactivity.ErrDenied
		}
		c.SSH = v.sshReport
		return c, done, nil
	}
	if v.relayConnection != nil {
		client, err := h.activityRelayClient(ctx, v)
		client.CacheScope = c.CacheScope
		return client, done, err
	}
	if v.Provider != "github" {
		// The board token wins over both the member's binding and the
		// connection's own token: it is what the repository and board display
		// were configured to read with.
		if v.boardToken != "" {
			c.Token = v.boardToken
			return c, done, nil
		}
		if v.personalToken != "" {
			c.Token = v.personalToken
			return c, done, nil
		}
		token, err := h.openVCSSecret(v.tokenCiphertext)
		if err != nil || strings.TrimSpace(token) == "" {
			return c, done, repoactivity.ErrDenied
		}
		c.Token = token
		return c, done, nil
	}
	jwt, err := signGitHubAppJWT(time.Now())
	if err != nil || jwt == "" {
		return c, done, repoactivity.ErrDenied
	}
	owner, repo, _ := strings.Cut(v.Name, "/")
	for _, id := range v.installations {
		token, err := createScopedRepositoryToken(ctx, jwt, id, owner, repo, "read")
		if errors.Is(err, errGitHubRepositoryNotCovered) {
			continue
		}
		if errors.Is(err, errGitHubAppPermissionsNotGranted) {
			return c, done, repoactivity.ErrDenied
		}
		if err != nil {
			return c, done, repoactivity.ErrProvider
		}
		c.Token = token
		return c, func() {
			revokeGitHubInstallationToken(&http.Client{Timeout: 3 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}, token)
		}, nil
	}
	return c, done, repoactivity.ErrDenied
}
