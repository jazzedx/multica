package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"math/rand/v2"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/multica-ai/multica/server/internal/pullrequest"
	"github.com/multica-ai/multica/server/internal/relay"
	"github.com/multica-ai/multica/server/internal/repoactivity"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

var (
	errActivityRelayHTTPS     = errors.New("GitLab repository activity requires HTTPS")
	errActivityRelayOffline   = errors.New("GitLab workspace relay is offline or unavailable")
	errActivityRelayTimeout   = errors.New("GitLab relay timed out; check connectivity and update the relay client")
	errActivityRelayDenied    = errors.New("GitLab relay rejected repository activity; check access and update the relay client")
	errActivityRelayOperation = errors.New("GitLab relay could not process repository activity; update the relay client")
)

// gitlabProjectIDTTL bounds how long a resolved project id is reused. A project
// renamed or moved takes effect within this window.
const gitlabProjectIDTTL = 30 * time.Minute

// maxActivityAPIEnvelope bounds the relay's API envelope: the upstream JSON
// body (at most 4 MiB) plus its pagination headers and status fields.
const maxActivityAPIEnvelope = 4<<20 + 64<<10

// gitlabProjectIDCacheEntry remembers one project's numeric id. The cache key
// already includes the credential fingerprint, so a token change resolves
// afresh.
type gitlabProjectIDCacheEntry struct {
	id        int
	expiresAt time.Time
}

// gitlabProjectIDCache remembers numeric GitLab project ids resolved through a
// relay station. GitLab's project-scoped API normally addresses a project by
// its URL-encoded path (group%2Fproject), but a reverse proxy or older GitLab
// in front of the instance may answer an encoded slash with 404. The numeric
// id reaches the same endpoints without one.
type gitlabProjectIDCache struct {
	mu          sync.Mutex
	entries     map[string]gitlabProjectIDCacheEntry
	numericOnly map[string]time.Time
}

func (c *gitlabProjectIDCache) get(key string, now time.Time) (int, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	entry, ok := c.entries[key]
	if !ok {
		return 0, false
	}
	if !now.Before(entry.expiresAt) {
		delete(c.entries, key)
		return 0, false
	}
	return entry.id, true
}

func (c *gitlabProjectIDCache) put(key string, id int, now time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.entries == nil {
		c.entries = map[string]gitlabProjectIDCacheEntry{}
	}
	c.entries[key] = gitlabProjectIDCacheEntry{id: id, expiresAt: now.Add(gitlabProjectIDTTL)}
}

// requiresNumeric reports whether this connection and credential already
// proved the path form answers 404. Trying it for every repository in a large
// workspace would spend a relay round trip per repository on a request that
// can only fail.
func (c *gitlabProjectIDCache) requiresNumeric(key string, now time.Time) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	expires, ok := c.numericOnly[key]
	if !ok {
		return false
	}
	if !now.Before(expires) {
		delete(c.numericOnly, key)
		return false
	}
	return true
}

func (c *gitlabProjectIDCache) setNumericOnly(key string, now time.Time) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.numericOnly == nil {
		c.numericOnly = map[string]time.Time{}
	}
	c.numericOnly[key] = now.Add(gitlabProjectIDTTL)
}

// gitlabProjectIDCacheInit guards lazy initialization for Handler literals
// built by tests without the constructor.
var gitlabProjectIDCacheInit sync.Mutex

func (h *Handler) gitlabProjectIDCache() *gitlabProjectIDCache {
	gitlabProjectIDCacheInit.Lock()
	defer gitlabProjectIDCacheInit.Unlock()
	if h.gitlabProjectIDs == nil {
		h.gitlabProjectIDs = &gitlabProjectIDCache{}
	}
	return h.gitlabProjectIDs
}

func gitlabProjectIDCacheKey(conn db.VcsConnection, source repositorySource, auth relay.Auth) string {
	return repoactivity.Key(conn.ID.String() + "\x00" + strings.ToLower(source.Name) + "\x00" + auth.Mode + "\x00" + auth.Secret)
}

func (h *Handler) activityRelayAccess(r *http.Request, member db.Member, source repositorySource, personalConfigured func() bool) error {
	conn := source.relayConnection
	if !member.UserID.Valid || isMachineCredentialActor(r) || conn.WorkspaceID != member.WorkspaceID {
		return repoactivity.ErrDenied
	}
	if !h.isVCSAvailable() || conn.Provider != "gitlab" || len(source.Name) > 4096 || !relayRepository.MatchString(source.Name) {
		return repoactivity.ErrDenied
	}
	if !h.PoissonRequestHTTPS(r) || !relayHTTPS(conn.InstanceUrl) {
		return errActivityRelayHTTPS
	}
	// A board service token is the workspace's own read credential, so it
	// stands in for the per-member binding this check otherwise requires.
	if source.boardToken != "" {
		return nil
	}
	switch conn.AuthMode {
	case "personal":
		if _, _, ok, _ := h.codeHostIdentity(r.Context(), *conn, source.relayMember); ok {
			return nil
		}
		if h.relayGitPersonalAllowed(*conn, source.relayMember) && personalConfigured() {
			return nil
		}
	case "fixed":
		if h.isVCSConfigured() && (conn.BoardTokenEncrypted != "" || conn.AccessTokenEncrypted != "") {
			return nil
		}
	}
	return repoactivity.ErrDenied
}

func (h *Handler) activityRelayClient(ctx context.Context, source repositorySource) (repoactivity.Client, error) {
	c := repoactivity.Client{Provider: "gitlab"}
	if h.RelaySessions == nil {
		return c, errActivityRelayOffline
	}
	conn := source.relayConnection
	var auth relay.Auth
	if source.boardToken != "" {
		// Reads act as the board service token, not as the requesting member.
		auth = relay.Auth{Mode: "token", Username: gitUsername(*conn, source.boardLogin), Secret: source.boardToken}
	} else {
		memberAuth, err := h.relayGitAuth(ctx, *conn, source.relayMember)
		if err != nil {
			return c, repoactivity.ErrDenied
		}
		auth = memberAuth
	}
	call := gitRelayCall{user: source.relayMember, readOnly: true, boardToken: source.boardToken != ""}
	c.ReadProject = func(ctx context.Context, path string) (*http.Response, error) {
		cache := h.gitlabProjectIDCache()
		key := gitlabProjectIDCacheKey(*conn, source, auth)
		// A project id resolved earlier addresses the project without an
		// encoded slash in the URL.
		if id, ok := cache.get(key, time.Now()); ok {
			return h.gitlabRelayActivity(ctx, *conn, auth, call, id, path)
		}
		if cache.requiresNumeric(key, time.Now()) {
			id, ok := h.resolveGitlabRelayProjectID(ctx, *conn, source, auth, call)
			if !ok {
				return &http.Response{StatusCode: http.StatusNotFound, Header: http.Header{"Content-Type": []string{"application/json"}}, Body: io.NopCloser(strings.NewReader(`{"message":"404 Project Not Found"}`))}, nil
			}
			return h.gitlabRelayActivity(ctx, *conn, auth, call, id, path)
		}
		res, err := h.gitlabRelayActivityPath(ctx, *conn, source, auth, call, path)
		if err != nil || res.StatusCode != http.StatusNotFound {
			return res, err
		}
		// The project path request answered 404. GitLab also hides a missing
		// project this way, so resolve the numeric id once and retry; a wrong
		// or stale path keeps its original 404 when no project matches.
		header := res.Header.Clone()
		res.Body.Close()
		id, ok := h.resolveGitlabRelayProjectID(ctx, *conn, source, auth, call)
		if !ok {
			return &http.Response{StatusCode: http.StatusNotFound, Header: header, Body: http.NoBody}, nil
		}
		// Remember that this connection refuses the encoded path so the other
		// repositories in the workspace skip the round trip that can only 404.
		cache.setNumericOnly(key, time.Now())
		return h.gitlabRelayActivity(ctx, *conn, auth, call, id, path)
	}
	return c, nil
}

func (h *Handler) gitlabProjectID(conn db.VcsConnection, source repositorySource, auth relay.Auth) (int, bool) {
	return h.gitlabProjectIDCache().get(gitlabProjectIDCacheKey(conn, source, auth), time.Now())
}

// gitlabRelayActivityPath is the project-path form of the activity request.
// Stations validate and paginate this operation themselves.
func (h *Handler) gitlabRelayActivityPath(ctx context.Context, conn db.VcsConnection, source repositorySource, auth relay.Auth, call gitRelayCall, path string) (*http.Response, error) {
	req := relay.Request{Operation: "repository_activity", Repository: source.Name, ActivityPath: path, Auth: auth}
	res, err := h.dispatchActivityRelay(ctx, conn, req, call)
	if err != nil {
		return nil, activityRelayDispatchError(ctx, err)
	}
	if err := activityRelayResponseError(res); err != nil {
		res.Body.Close()
		return nil, err
	}
	return res, nil
}

// Activity reads fan out across every connected repository in a workspace.
// The relay station runs a small bounded set of calls at once and answers any
// extra invocation with 429; a workspace with dozens of repositories would
// otherwise lose most of its reads. This gate keeps the server inside the
// station's budget per connection, and a busy or throttled answer is retried
// with a short backoff instead of being handed to the page as a failure.
const (
	activityRelayConcurrency = 4
	activityRelayAttempts    = 4
	activityRelayBusyBackoff = 200 * time.Millisecond
)

var activityRelayGates sync.Map // connection id -> chan struct{}

func activityRelayGate(connID string) chan struct{} {
	if gate, ok := activityRelayGates.Load(connID); ok {
		return gate.(chan struct{})
	}
	created := make(chan struct{}, activityRelayConcurrency)
	gate, _ := activityRelayGates.LoadOrStore(connID, created)
	return gate.(chan struct{})
}

func (h *Handler) dispatchActivityRelay(ctx context.Context, conn db.VcsConnection, request relay.Request, call gitRelayCall) (*http.Response, error) {
	gate := activityRelayGate(conn.ID.String())
	for attempt := 0; ; attempt++ {
		if attempt > 0 {
			delay := activityRelayBusyBackoff << (attempt - 1)
			delay += time.Duration(rand.Int64N(int64(delay/2 + 1)))
			timer := time.NewTimer(delay)
			select {
			case <-ctx.Done():
				timer.Stop()
				return nil, ctx.Err()
			case <-timer.C:
			}
		}
		select {
		case gate <- struct{}{}:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
		res, err := h.dispatchGitRelay(ctx, conn, request, call)
		<-gate
		if err != nil {
			return nil, err
		}
		if res.StatusCode != http.StatusTooManyRequests || attempt+1 >= activityRelayAttempts || activityRelayProviderRateLimited(res) {
			return res, nil
		}
		_, _ = io.Copy(io.Discard, io.LimitReader(res.Body, 64<<10))
		res.Body.Close()
	}
}

// activityRelayProviderRateLimited tells a code host's own 429 (a JSON
// response, which retrying would only deepen) from the station refusing a
// call because its concurrency limit is full (an empty answer).
func activityRelayProviderRateLimited(res *http.Response) bool {
	media, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
	return media == "application/json"
}

func activityRelayDispatchError(ctx context.Context, err error) error {
	switch {
	case errors.Is(err, errGitRelayGrantChanged):
		return repoactivity.ErrDenied
	case errors.Is(err, context.DeadlineExceeded), errors.Is(ctx.Err(), context.DeadlineExceeded):
		return errActivityRelayTimeout
	case errors.Is(err, relay.ErrOffline):
		return errActivityRelayOffline
	default:
		return repoactivity.ErrProvider
	}
}

// gitlabRelayActivity reads one project-relative activity path by the project's
// numeric id, which needs no URL-encoded slash.
func (h *Handler) gitlabRelayActivity(ctx context.Context, conn db.VcsConnection, auth relay.Auth, call gitRelayCall, id int, path string) (*http.Response, error) {
	result, err := h.gitlabRelayAPI(ctx, conn, auth, call, pullrequest.APIRequest{Method: http.MethodGet, Path: gitlabActivityAPIPath(id, path)})
	if err != nil {
		return nil, err
	}
	return activityAPIResponse(result), nil
}

// gitlabActivityAPIPath turns a project-relative activity path (as built by
// repoactivity) into the /api/v4-relative path for a numeric project id.
func gitlabActivityAPIPath(id int, activityPath string) string {
	return "projects/" + strconv.Itoa(id) + "/" + strings.TrimPrefix(activityPath, "/")
}

// activityAPIResponse turns the relay's API envelope back into the response
// shape repoactivity reads, keeping pagination headers and the upstream status.
func activityAPIResponse(result pullrequest.APIResult) *http.Response {
	header := make(http.Header, len(result.Headers)+1)
	for name, value := range result.Headers {
		header.Set(name, value)
	}
	header.Set("Content-Type", "application/json")
	body := []byte(result.Body)
	return &http.Response{StatusCode: result.Status, Header: header, Body: io.NopCloser(bytes.NewReader(body)), ContentLength: int64(len(body))}
}

// resolveGitlabRelayProjectID finds the numeric id of source.Name through the
// GitLab projects list, whose path carries no encoded slash. It remembers the
// answer for this connection, repository and credential.
func (h *Handler) resolveGitlabRelayProjectID(ctx context.Context, conn db.VcsConnection, source repositorySource, auth relay.Auth, call gitRelayCall) (int, bool) {
	cache := h.gitlabProjectIDCache()
	key := gitlabProjectIDCacheKey(conn, source, auth)
	if id, ok := cache.get(key, time.Now()); ok {
		return id, true
	}
	search := source.Name
	if i := strings.LastIndex(search, "/"); i >= 0 {
		search = search[i+1:]
	}
	for page := 1; page <= 5; page++ {
		q := url.Values{"simple": {"true"}, "per_page": {"100"}, "search": {search}}
		if page > 1 {
			q.Set("page", strconv.Itoa(page))
		}
		result, err := h.gitlabRelayAPI(ctx, conn, auth, call, pullrequest.APIRequest{Method: http.MethodGet, Path: "projects?" + q.Encode()})
		if err != nil || result.Status != http.StatusOK {
			return 0, false
		}
		id, found, rows := gitlabProjectIDFromList(result.Body, source.Name)
		if found {
			cache.put(key, id, time.Now())
			return id, true
		}
		if rows < 100 {
			break
		}
	}
	return 0, false
}

func gitlabProjectIDFromList(data []byte, name string) (int, bool, int) {
	var rows []struct {
		ID                int    `json:"id"`
		PathWithNamespace string `json:"path_with_namespace"`
	}
	if json.Unmarshal(data, &rows) != nil {
		return 0, false, 0
	}
	folded := 0
	for _, row := range rows {
		if row.ID <= 0 {
			continue
		}
		if row.PathWithNamespace == name {
			return row.ID, true, len(rows)
		}
		if folded == 0 && strings.EqualFold(row.PathWithNamespace, name) {
			folded = row.ID
		}
	}
	if folded > 0 {
		return folded, true, len(rows)
	}
	return 0, false, len(rows)
}

// gitlabRelayAPI performs one GitLab REST call through a relay station's "api"
// operation. The station answers with a pullrequest.APIResult envelope carrying
// the upstream status, body and pagination headers.
func (h *Handler) gitlabRelayAPI(ctx context.Context, conn db.VcsConnection, auth relay.Auth, call gitRelayCall, in pullrequest.APIRequest) (pullrequest.APIResult, error) {
	payload, err := json.Marshal(in)
	if err != nil || len(payload) > pullrequest.MaxAPIRequestBytes {
		return pullrequest.APIResult{}, repoactivity.ErrProvider
	}
	call.payload = payload
	call.readOnly = in.Method == http.MethodGet
	req := relay.Request{Operation: "api", ContentLength: int64(len(payload)), Auth: auth}
	res, err := h.dispatchActivityRelay(ctx, conn, req, call)
	if err != nil {
		return pullrequest.APIResult{}, activityRelayDispatchError(ctx, err)
	}
	defer res.Body.Close()
	if err := activityRelayResponseError(res); err != nil {
		return pullrequest.APIResult{}, err
	}
	switch res.StatusCode {
	case http.StatusOK:
	case http.StatusUnauthorized, http.StatusForbidden:
		return pullrequest.APIResult{}, repoactivity.ErrDenied
	case http.StatusTooManyRequests:
		return pullrequest.APIResult{}, repoactivity.ErrRate
	default:
		return pullrequest.APIResult{}, repoactivity.ErrProvider
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, maxActivityAPIEnvelope+1))
	if err != nil || len(data) > maxActivityAPIEnvelope {
		return pullrequest.APIResult{}, repoactivity.ErrProvider
	}
	var out pullrequest.APIResult
	if json.Unmarshal(data, &out) != nil || out.Status < 100 || out.Status > 599 {
		return pullrequest.APIResult{}, repoactivity.ErrProvider
	}
	return out, nil
}

func activityRelayResponseError(res *http.Response) error {
	switch res.StatusCode {
	case http.StatusOK:
		media, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
		if media != "application/json" {
			return repoactivity.ErrProvider
		}
	case http.StatusBadRequest, http.StatusNotImplemented:
		return errActivityRelayOperation
	case http.StatusForbidden:
		return errActivityRelayDenied
	case http.StatusRequestEntityTooLarge:
		return repoactivity.ErrLimited
	case http.StatusGatewayTimeout:
		return errActivityRelayTimeout
	}
	return nil
}
