package relaygit

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/multica-ai/multica/server/internal/pullrequest"
)

type Request struct {
	Operation                                               Operation
	Repository, Query, ActivityPath, Mode, Username, Secret string
	VersionTwo                                              bool
	ContentLength                                           int64
}

const (
	RepositoryActivity Operation = "repository_activity"
	WhoAmI             Operation = "whoami"
	ListProjects       Operation = "list_projects"
	MergeRequests      Operation = "merge_requests"
	// API carries a pullrequest.APIRequest in the body and answers with a
	// pullrequest.APIResult, so the wire protocol stays unchanged.
	API Operation = "api"
)

// Perform uses an instance selected by the host's resource configuration.
func Perform(ctx context.Context, client *http.Client, instance *url.URL, input Request, body io.Reader) (*http.Response, error) {
	if client == nil || !validInstance(instance) || input.Secret == "" {
		return nil, errors.New("invalid GitLab configuration")
	}
	switch input.Operation {
	case RepositoryActivity:
		if !ValidRepositoryActivity(input.Repository, input.ActivityPath) || input.ContentLength != 0 || body != nil || input.Query != "" || input.VersionTwo {
			return nil, errors.New("invalid GitLab activity request")
		}
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, 8*time.Second)
		defer cancel()
	case WhoAmI, ListProjects, DiscoverFetch, DiscoverPush, Fetch, Push, MergeRequests, API:
		if input.ActivityPath != "" {
			return nil, errors.New("unexpected GitLab activity path")
		}
	default:
		return nil, errors.New("unsupported GitLab operation")
	}
	var call pullrequest.APIRequest
	if input.Operation == API {
		var err error
		if call, err = readAPIRequest(body); err != nil {
			return apiFailure(err), nil
		}
	}
	scoped := http.Client{Transport: client.Transport, Timeout: client.Timeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	credential := input.Secret
	user := "oauth2"
	var cleanup func()
	switch input.Mode {
	case "fixed":
	case "personal":
		if input.Username == "" {
			return nil, errors.New("personal GitLab login required")
		}
		scope := "read_api read_repository"
		if input.Operation == Push || input.Operation == DiscoverPush {
			scope = "read_api write_repository"
		}
		if input.Operation == MergeRequests {
			scope = "api"
		}
		if input.Operation == API {
			scope = pullrequest.GitLabAPIScope(call)
		}
		data, err := apiRequest(ctx, &scoped, instance.JoinPath("oauth/token"), "", url.Values{"grant_type": {"password"}, "username": {input.Username}, "password": {input.Secret}, "scope": {scope}})
		if err != nil {
			return nil, err
		}
		var token struct {
			AccessToken string `json:"access_token"`
		}
		if json.Unmarshal(data, &token) != nil || token.AccessToken == "" {
			return nil, errors.New("invalid GitLab login response")
		}
		credential = token.AccessToken
		cleanup = sync.OnceFunc(func() {
			revoke, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
			defer cancel()
			_, _ = apiRequest(revoke, &scoped, instance.JoinPath("oauth/revoke"), "", url.Values{"token": {credential}})
		})
		userData, err := apiRequest(ctx, &scoped, instance.JoinPath("api/v4/user"), credential, nil)
		if err != nil {
			cleanup()
			return nil, err
		}
		var identity struct {
			Username string `json:"username"`
		}
		if json.Unmarshal(userData, &identity) != nil || !(identity.Username == input.Username || asciiEqualFold(identity.Username, input.Username)) {
			cleanup()
			return nil, errors.New("GitLab login does not match member binding")
		}
		if input.Operation == WhoAmI {
			cleanup()
			return jsonResponse(userData), nil
		}
	default:
		return nil, errors.New("invalid GitLab identity mode")
	}
	if input.Operation == RepositoryActivity {
		if cleanup != nil {
			defer cleanup()
		}
		return activityGET(ctx, &scoped, instance, input, credential)
	}
	if input.Operation == MergeRequests {
		if cleanup != nil {
			defer cleanup()
		}
		return mergeRequests(ctx, &scoped, instance, credential, input.Repository, body)
	}
	if input.Operation == API {
		if cleanup != nil {
			defer cleanup()
		}
		result, err := pullrequest.API(ctx, &scoped, "gitlab", instance, pullrequest.Authorization("gitlab", credential), call)
		if err != nil {
			return nil, err
		}
		data, err := json.Marshal(result)
		if err != nil {
			return nil, err
		}
		return jsonResponse(data), nil
	}
	if input.Operation == ListProjects || input.Operation == WhoAmI {
		if cleanup != nil {
			defer cleanup()
		}
		endpoint := instance.JoinPath("api/v4/user")
		if input.Operation == ListProjects {
			endpoint = instance.JoinPath("api/v4/projects")
			params := url.Values{"membership": {"true"}, "simple": {"true"}, "per_page": {"100"}, "order_by": {"last_activity_at"}}
			if input.Query != "" {
				params.Set("search", input.Query)
			}
			endpoint.RawQuery = params.Encode()
		}
		data, err := apiRequest(ctx, &scoped, endpoint, credential, nil)
		if err != nil {
			return nil, err
		}
		return jsonResponse(data), nil
	}
	res, err := Exchange(ctx, &scoped, instance, input.Repository, input.Operation, user, credential, input.VersionTwo, body, input.ContentLength)
	if cleanup != nil {
		if err != nil {
			cleanup()
		} else {
			res.Body = &credentialBody{ReadCloser: res.Body, revoke: cleanup}
		}
	}
	return res, err
}

func mergeRequests(ctx context.Context, client *http.Client, instance *url.URL, credential, project string, body io.Reader) (*http.Response, error) {
	if body == nil || !validProject(project) {
		return nil, errors.New("invalid GitLab merge request")
	}
	raw, err := io.ReadAll(io.LimitReader(body, pullrequest.MaxRequestBytes+1))
	if err != nil || len(raw) > pullrequest.MaxRequestBytes {
		return nil, errors.New("invalid GitLab merge request")
	}
	var req pullrequest.Request
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil || req.Validate() != nil {
		return nil, errors.New("invalid GitLab merge request")
	}
	result, err := pullrequest.GitLab(ctx, client, instance, credential, project, req)
	var upstream *pullrequest.UpstreamError
	if errors.As(err, &upstream) {
		data, _ := json.Marshal(map[string]string{"error": upstream.Error()})
		return &http.Response{StatusCode: upstream.Status, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(bytes.NewReader(data)), ContentLength: int64(len(data))}, nil
	}
	if err != nil {
		return nil, err
	}
	data, err := json.Marshal(result)
	if err != nil {
		return nil, err
	}
	return jsonResponse(data), nil
}

func readAPIRequest(body io.Reader) (pullrequest.APIRequest, error) {
	var req pullrequest.APIRequest
	if body == nil {
		return req, pullrequest.ErrInvalid
	}
	raw, err := io.ReadAll(io.LimitReader(body, pullrequest.MaxAPIRequestBytes+4096+1))
	if err != nil || len(raw) > pullrequest.MaxAPIRequestBytes+4096 {
		return req, pullrequest.ErrInvalid
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if dec.Decode(&req) != nil {
		return req, pullrequest.ErrInvalid
	}
	return req, req.Validate()
}

func apiFailure(err error) *http.Response {
	message := "invalid code host API request"
	if errors.Is(err, pullrequest.ErrCredentialEndpoint) {
		message = err.Error()
	}
	data, _ := json.Marshal(map[string]string{"error": message})
	return &http.Response{StatusCode: 400, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(bytes.NewReader(data)), ContentLength: int64(len(data))}
}

func asciiEqualFold(a, b string) bool {
	for _, s := range []string{a, b} {
		for i := 0; i < len(s); i++ {
			if s[i] >= 128 {
				return false
			}
		}
	}
	return strings.EqualFold(a, b)
}

type credentialBody struct {
	io.ReadCloser
	revoke func()
}

func (b *credentialBody) Close() error { err := b.ReadCloser.Close(); b.revoke(); return err }

func apiRequest(ctx context.Context, client *http.Client, endpoint *url.URL, token string, form url.Values) ([]byte, error) {
	method := http.MethodGet
	var body io.Reader
	if form != nil {
		method = http.MethodPost
		body = strings.NewReader(form.Encode())
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint.String(), body)
	if err != nil {
		return nil, errors.New("invalid GitLab endpoint")
	}
	req.Header.Set("Accept", "application/json")
	if form != nil {
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res, err := client.Do(req)
	if errors.Is(err, context.DeadlineExceeded) {
		return nil, context.DeadlineExceeded
	}
	if err != nil {
		return nil, errors.New("GitLab request failed")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, &UpstreamError{Status: res.StatusCode}
	}
	const limit = 2 << 20
	data, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if errors.Is(err, context.DeadlineExceeded) {
		return nil, context.DeadlineExceeded
	}
	if err != nil || len(data) > limit {
		return nil, errors.New("invalid GitLab response")
	}
	return data, nil
}

func jsonResponse(data []byte) *http.Response {
	return &http.Response{StatusCode: 200, Header: http.Header{"Content-Type": {"application/json"}}, Body: io.NopCloser(bytes.NewReader(data)), ContentLength: int64(len(data))}
}
