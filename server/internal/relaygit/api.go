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
	"time"

	"github.com/multica-ai/multica/server/internal/pullrequest"
	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

type Request struct {
	Operation                                               Operation
	Repository, Query, ActivityPath, Mode, Username, Secret string
	// Provider is empty for GitLab, else "gitea" or "forgejo".
	Provider string
	// Token is the OAuth token issued by an earlier personal call.
	Token         string
	VersionTwo    bool
	ContentLength int64
}

// personalScope covers every operation, so one cached token serves them all.
const personalScope = "api"

const (
	RepositoryActivity Operation = "repository_activity"
	WhoAmI             Operation = "whoami"
	ListProjects       Operation = "list_projects"
	MergeRequests      Operation = "merge_requests"
	// API carries a pullrequest.APIRequest in the body and answers with a
	// pullrequest.APIResult, so the wire protocol stays unchanged.
	API Operation = "api"
	// TokenScopes asks the code host which scopes the token carries, so a
	// member binding a token without repository read access is told before a
	// checkout fails with 403 (VTX-324).
	TokenScopes Operation = "token_scopes"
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
	case WhoAmI, ListProjects, DiscoverFetch, DiscoverPush, Fetch, Push, MergeRequests, API, TokenScopes:
		if input.ActivityPath != "" {
			return nil, errors.New("unexpected GitLab activity path")
		}
	default:
		return nil, errors.New("unsupported GitLab operation")
	}
	if !ValidProviderRequest(relayprotocol.Request{Kind: "gitlab", Provider: input.Provider, Operation: string(input.Operation), Auth: relayprotocol.Auth{Mode: input.Mode, Token: input.Token}}) {
		return nil, errors.New("unsupported code host operation")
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
	issued := ""
	switch input.Mode {
	case "fixed", "token":
		if input.Token != "" {
			return nil, errors.New("unexpected GitLab token")
		}
	case "personal":
		if input.Username == "" {
			return nil, errors.New("personal GitLab login required")
		}
		var userData []byte
		var err error
		credential, issued, userData, err = personalToken(ctx, &scoped, instance, input)
		if err != nil {
			return nil, err
		}
		if input.Operation == WhoAmI {
			return withIssuedToken(jsonResponse(userData), issued), nil
		}
	default:
		return nil, errors.New("invalid GitLab identity mode")
	}
	res, err := perform(ctx, &scoped, instance, input, call, user, credential, body)
	if err != nil {
		return nil, err
	}
	return withIssuedToken(res, issued), nil
}

// personalToken returns a GitLab token for the bound account: the cached one
// while GitLab still accepts it, otherwise a newly issued one.
func personalToken(ctx context.Context, client *http.Client, instance *url.URL, input Request) (credential, issued string, userData []byte, err error) {
	if input.Token != "" {
		userData, err = apiRequest(ctx, client, instance.JoinPath("api/v4/user"), input.Token, nil)
		var upstream *UpstreamError
		switch {
		case err == nil && matchesBinding(userData, input.Username):
			return input.Token, "", userData, nil
		case err == nil, errors.As(err, &upstream) && upstream.Status == http.StatusUnauthorized:
		default:
			return "", "", nil, err
		}
	}
	data, err := apiRequest(ctx, client, instance.JoinPath("oauth/token"), "", url.Values{"grant_type": {"password"}, "username": {input.Username}, "password": {input.Secret}, "scope": {personalScope}})
	if err != nil {
		return "", "", nil, err
	}
	var token struct {
		AccessToken string `json:"access_token"`
	}
	if json.Unmarshal(data, &token) != nil || !relayprotocol.ValidToken(token.AccessToken) {
		return "", "", nil, errors.New("invalid GitLab login response")
	}
	userData, err = apiRequest(ctx, client, instance.JoinPath("api/v4/user"), token.AccessToken, nil)
	if err != nil {
		return "", "", nil, err
	}
	if !matchesBinding(userData, input.Username) {
		return "", "", nil, errors.New("GitLab login does not match member binding")
	}
	return token.AccessToken, token.AccessToken, userData, nil
}

func matchesBinding(userData []byte, username string) bool {
	var identity struct {
		Username string `json:"username"`
	}
	return json.Unmarshal(userData, &identity) == nil && (identity.Username == username || asciiEqualFold(identity.Username, username))
}

func withIssuedToken(res *http.Response, token string) *http.Response {
	if token != "" {
		if res.Header == nil {
			res.Header = make(http.Header)
		}
		res.Header.Set(relayprotocol.IssuedTokenHeader, token)
	}
	return res
}

func perform(ctx context.Context, scoped *http.Client, instance *url.URL, input Request, call pullrequest.APIRequest, user, credential string, body io.Reader) (*http.Response, error) {
	if input.Operation == RepositoryActivity {
		return activityGET(ctx, scoped, instance, input, credential)
	}
	if input.Operation == MergeRequests {
		return mergeRequests(ctx, scoped, instance, input.Provider, credential, input.Repository, body)
	}
	provider := "gitlab"
	if giteaAPI(input.Provider) {
		provider = input.Provider
	}
	if input.Operation == API {
		result, err := pullrequest.API(ctx, scoped, provider, instance, pullrequest.Authorization(provider, credential), call)
		if err != nil {
			return nil, err
		}
		data, err := json.Marshal(result)
		if err != nil {
			return nil, err
		}
		return jsonResponse(data), nil
	}
	if provider != "gitlab" && (input.Operation == ListProjects || input.Operation == WhoAmI) {
		return giteaAccount(ctx, scoped, instance, input, credential)
	}
	if input.Operation == TokenScopes {
		if provider != "gitlab" {
			return nil, errors.New("unsupported code host operation")
		}
		data, err := apiRequest(ctx, scoped, instance.JoinPath("api/v4/personal_access_tokens/self"), credential, nil)
		if err != nil {
			return nil, err
		}
		return jsonResponse(data), nil
	}
	if input.Operation == ListProjects || input.Operation == WhoAmI {
		endpoint := instance.JoinPath("api/v4/user")
		if input.Operation == ListProjects {
			endpoint = instance.JoinPath("api/v4/projects")
			params := url.Values{"membership": {"true"}, "simple": {"true"}, "per_page": {"100"}, "order_by": {"last_activity_at"}}
			if input.Query != "" {
				params.Set("search", input.Query)
			}
			endpoint.RawQuery = params.Encode()
		}
		data, err := apiRequest(ctx, scoped, endpoint, credential, nil)
		if err != nil {
			return nil, err
		}
		return jsonResponse(data), nil
	}
	return Exchange(ctx, scoped, instance, input.Repository, input.Operation, user, credential, input.VersionTwo, body, input.ContentLength)
}

func mergeRequests(ctx context.Context, client *http.Client, instance *url.URL, provider, credential, project string, body io.Reader) (*http.Response, error) {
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
	create := pullrequest.GitLab
	if giteaAPI(provider) {
		create = pullrequest.Gitea
	}
	result, err := create(ctx, client, instance, credential, project, req)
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
