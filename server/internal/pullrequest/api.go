package pullrequest

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"unicode/utf8"
)

// MaxAPIRequestBytes bounds one encoded APIRequest.
const MaxAPIRequestBytes = 1 << 20

// APIRequest is one call to a code host's REST API: GitLab /api/v4 or
// Gitea/Forgejo /api/v1. Path is relative to that base and may carry a query.
type APIRequest struct {
	Method string          `json:"method"`
	Path   string          `json:"path"`
	Body   json.RawMessage `json:"body,omitempty"`
}

// APIResult is the code host's answer. Body is the upstream JSON, or a JSON
// string when the upstream returned another media type.
type APIResult struct {
	Status  int               `json:"status"`
	Headers map[string]string `json:"headers,omitempty"`
	Body    json.RawMessage   `json:"body,omitempty"`
}

var apiSegment = regexp.MustCompile(`^(?:[A-Za-z0-9._~!$&'()*+,;=:@-]|%[0-9A-Fa-f]{2})+$`)

// Endpoints that mint, list or reveal credentials stay out of reach: a run
// acting for its requester must not leave behind access that outlives it.
var credentialSegments = map[string]struct{}{
	"personal_access_tokens": {}, "impersonation_tokens": {}, "access_tokens": {}, "deploy_tokens": {},
	"tokens": {}, "keys": {}, "gpg_keys": {}, "deploy_keys": {}, "applications": {}, "oauth2": {},
	"variables": {}, "secrets": {}, "runners": {}, "registration_token": {}, "runners_token": {},
	"reset_runners_token": {}, "admin": {}, "sudo": {},
}

var ErrCredentialEndpoint = errors.New("this endpoint manages credentials and is not available through Multica")

var apiPagination = []string{"X-Total", "X-Total-Pages", "X-Page", "X-Per-Page", "X-Next-Page", "X-Prev-Page", "X-Total-Count", "X-Hasmore", "Link"}

// Segments returns the decoded path segments, or nil if the request is invalid.
func (r APIRequest) Segments() []string {
	switch r.Method {
	case http.MethodGet, http.MethodPost, http.MethodPut, http.MethodPatch, http.MethodDelete:
	default:
		return nil
	}
	if len(r.Path) > 4096 || !utf8.ValidString(r.Path) || len(r.Body) > MaxAPIRequestBytes || len(r.Body) > 0 && !json.Valid(r.Body) {
		return nil
	}
	path, query, _ := strings.Cut(strings.TrimPrefix(r.Path, "/"), "?")
	if path == "" || strings.Contains(query, "#") {
		return nil
	}
	if _, err := url.ParseQuery(query); err != nil {
		return nil
	}
	var segments []string
	for raw := range strings.SplitSeq(strings.TrimSuffix(path, "/"), "/") {
		decoded, err := url.PathUnescape(raw)
		if err != nil || !apiSegment.MatchString(raw) || decoded == "." || decoded == ".." || strings.ContainsAny(decoded, "\\?#") {
			return nil
		}
		segments = append(segments, decoded)
	}
	return segments
}

// Validate rejects malformed requests and credential endpoints.
func (r APIRequest) Validate() error {
	segments := r.Segments()
	if segments == nil {
		return ErrInvalid
	}
	for i, s := range segments {
		if _, names := nameTail[strings.ToLower(s)]; names && i > 0 {
			break
		}
		if strings.Contains(s, "/") || namePosition(segments, i) {
			continue
		}
		if _, denied := credentialSegments[strings.ToLower(s)]; denied {
			return ErrCredentialEndpoint
		}
	}
	return nil
}

// Segments after these carry file paths, branch or tag names.
var nameTail = map[string]struct{}{
	"contents": {}, "raw": {}, "media": {}, "files": {}, "tree": {}, "blob": {}, "archive": {},
	"branches": {}, "tags": {}, "git": {}, "commits": {}, "compare": {}, "protected_branches": {},
}

func namePosition(segments []string, i int) bool {
	switch segments[0] {
	case "repos":
		return i == 1 || i == 2
	case "projects", "groups", "users", "orgs", "namespaces":
		return i == 1
	}
	return false
}

// Repository is the project path the request addresses ("group/project"),
// or "" when it is not scoped to one repository.
func (r APIRequest) Repository(provider string) string {
	segments := r.Segments()
	switch {
	case provider == "gitlab" && len(segments) >= 2 && segments[0] == "projects" && strings.Contains(segments[1], "/"):
		return segments[1]
	case (provider == "gitea" || provider == "forgejo") && len(segments) >= 3 && segments[0] == "repos":
		return segments[1] + "/" + segments[2]
	}
	return ""
}

// GitLabAPIScope is the narrowest OAuth scope a personal login needs for r.
func GitLabAPIScope(r APIRequest) string {
	if r.Method == http.MethodGet {
		return "read_api"
	}
	return "api"
}

// API performs r against the instance. authorization is the full header
// value ("Bearer …" for GitLab, "token …" for Gitea/Forgejo).
func API(ctx context.Context, client *http.Client, provider string, instance *url.URL, authorization string, r APIRequest) (APIResult, error) {
	if err := r.Validate(); err != nil {
		return APIResult{}, err
	}
	base := "api/v1"
	if provider == "gitlab" {
		base = "api/v4"
	}
	path, query, _ := strings.Cut(strings.TrimPrefix(r.Path, "/"), "?")
	endpoint := *instance
	endpoint.RawPath = ""
	endpoint.Path = strings.TrimRight(endpoint.Path, "/") + "/" + base
	raw := strings.TrimRight(endpoint.EscapedPath(), "/") + "/" + path
	decoded, err := url.PathUnescape(raw)
	if err != nil {
		return APIResult{}, ErrInvalid
	}
	endpoint.Path, endpoint.RawPath, endpoint.RawQuery = decoded, raw, query
	var body io.Reader
	if len(r.Body) > 0 {
		body = bytes.NewReader(r.Body)
	}
	req, err := http.NewRequestWithContext(ctx, r.Method, endpoint.String(), body)
	if err != nil {
		return APIResult{}, ErrInvalid
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("Authorization", authorization)
	scoped := http.Client{Transport: client.Transport, Timeout: client.Timeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := scoped.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return APIResult{}, ctx.Err()
		}
		return APIResult{}, errors.New("code host request failed")
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, maxResponseBytes+1))
	if err != nil {
		return APIResult{}, errors.New("invalid code host response")
	}
	if len(data) > maxResponseBytes {
		return APIResult{}, errors.New("code host response exceeds 4 MiB; narrow the request with per_page/limit or filters")
	}
	out := APIResult{Status: res.StatusCode}
	for _, name := range apiPagination {
		if v := res.Header.Get(name); v != "" && len(v) <= 2048 {
			if out.Headers == nil {
				out.Headers = map[string]string{}
			}
			out.Headers[strings.ToLower(name)] = v
		}
	}
	if location := res.Header.Get("Location"); res.StatusCode >= 300 && res.StatusCode < 400 && location != "" && len(location) <= 2048 {
		if out.Headers == nil {
			out.Headers = map[string]string{}
		}
		out.Headers["location"] = location
	}
	trimmed := bytes.TrimSpace(data)
	switch {
	case len(trimmed) == 0:
	case json.Valid(trimmed):
		out.Body = trimmed
	default:
		text := strings.ToValidUTF8(string(trimmed), "\uFFFD")
		out.Body, _ = json.Marshal(text)
	}
	return out, nil
}

// Authorization returns the header value a provider expects for an API token.
func Authorization(provider, token string) string {
	if provider == "gitea" || provider == "forgejo" {
		return "token " + token
	}
	return "Bearer " + token
}
