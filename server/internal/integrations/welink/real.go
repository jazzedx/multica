package welink

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// DefaultOpenAPIBaseURL is the WeLink open-platform origin (02-evidence).
const DefaultOpenAPIBaseURL = "https://open.welink.huaweicloud.com"

// DefaultOAuthAuthorizeBaseURL is the WeLink OAuth2.0 authorization origin.
// It is a different host from the open-platform API (DefaultOpenAPIBaseURL).
const DefaultOAuthAuthorizeBaseURL = "https://login.welink.huaweicloud.com"

// Open-platform paths used by the real upstream. The notification-center and
// webhook contracts come from 02-evidence; the OAuth and contact paths follow
// the WeLink open-platform documentation (OAuth2.0 接入步骤 / 通过access_token
// 获取userId / 通过员工工号获取userId).
const (
	pathAuthTickets  = "/api/auth/v2/tickets"
	pathMessagesSend = "/api/messages/v2/send"
	pathWebhookSend  = "/api/werobot/v1/webhook/send"
	// The OAuth2.0 authorization page lives on the login host, not the
	// open-platform API host: https://login.welink.huaweicloud.com/sso/oauth2/authorize
	pathOAuthAuthorize     = "/sso/oauth2/authorize"
	pathOAuthToken         = "/api/oauth2/v1/token"
	// pathAuthUserTickets trades identity-auth codes (JSAPI login-free, type
	// "u") for a user access token; the app-level ticket above is v2 and code-free.
	pathAuthUserTickets    = "/api/auth/v1/tickets"
	pathUserInfo           = "/api/auth/v1/userid"
	pathContactAccounts    = "/api/contact/v1/users/accounts"
	oauthScopeBackendLogin = "backendlogin"
	// oauthCodeSuccess is the OAuth2.0 token endpoint's success code (60001
	// success; 60002.. are errors) — distinct from the API success code "0".
	oauthCodeSuccess = "60001"

	// defaultTokenTTL is used when the ticket response omits an expiry.
	defaultTokenTTL = 2 * time.Hour
)

// RealConfig configures the real WeLink upstream. Credentials are loaded on
// every token fetch so a credential rotation saved from the settings page
// takes effect without restarting the server.
type RealConfig struct {
	// BaseURL overrides the open-platform origin; tests point it at an
	// httptest server. Empty uses DefaultOpenAPIBaseURL.
	BaseURL string
	// OAuthBaseURL overrides the OAuth2.0 authorization origin; tests point it
	// at an httptest server. Empty uses DefaultOAuthAuthorizeBaseURL.
	OAuthBaseURL string
	HTTPClient   *http.Client
	// Credentials returns the instance-wide app_id / app_secret. Required.
	Credentials func(ctx context.Context) (appID, appSecret string, err error)
	// Now overrides the clock; nil uses time.Now.
	Now func() time.Time
}

// RealUpstream talks to the WeLink open platform. It implements Upstream and
// adds the OAuth code exchange and the employee-number lookup used by binding.
type RealUpstream struct {
	cfg    RealConfig
	client *http.Client
	now    func() time.Time

	mu      sync.Mutex
	token   string
	expires time.Time
}

// NewRealUpstream builds the real upstream. Missing optional settings fall
// back to the production defaults.
func NewRealUpstream(cfg RealConfig) *RealUpstream {
	if strings.TrimSpace(cfg.BaseURL) == "" {
		cfg.BaseURL = DefaultOpenAPIBaseURL
	}
	cfg.BaseURL = strings.TrimRight(cfg.BaseURL, "/")
	if strings.TrimSpace(cfg.OAuthBaseURL) == "" {
		cfg.OAuthBaseURL = DefaultOAuthAuthorizeBaseURL
	}
	cfg.OAuthBaseURL = strings.TrimRight(cfg.OAuthBaseURL, "/")
	if cfg.HTTPClient == nil {
		cfg.HTTPClient = &http.Client{Timeout: 15 * time.Second}
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	return &RealUpstream{cfg: cfg, client: cfg.HTTPClient, now: cfg.Now}
}

func (r *RealUpstream) baseURL() string { return r.cfg.BaseURL }

func (r *RealUpstream) appCredentials(ctx context.Context) (string, string, error) {
	if r.cfg.Credentials == nil {
		return "", "", errors.New("weLink real upstream: no credential source configured")
	}
	appID, appSecret, err := r.cfg.Credentials(ctx)
	if err != nil {
		return "", "", err
	}
	appID = strings.TrimSpace(appID)
	appSecret = strings.TrimSpace(appSecret)
	if appID == "" || appSecret == "" {
		return "", "", errors.New("weLink real upstream: app credentials are not configured")
	}
	return appID, appSecret, nil
}

// accessToken returns a cached ticket, fetching a new one when it is missing
// or past its expiry. force bypasses the cache (used after a 401).
func (r *RealUpstream) accessToken(ctx context.Context, force bool) (string, error) {
	r.mu.Lock()
	if !force && r.token != "" && r.now().Before(r.expires) {
		token := r.token
		r.mu.Unlock()
		return token, nil
	}
	r.mu.Unlock()

	appID, appSecret, err := r.appCredentials(ctx)
	if err != nil {
		return "", err
	}
	body, err := json.Marshal(map[string]string{
		"client_id":     appID,
		"client_secret": appSecret,
	})
	if err != nil {
		return "", err
	}
	raw, _, err := r.do(ctx, http.MethodPost, pathAuthTickets, nil, body, nil)
	if err != nil {
		return "", err
	}
	resp, err := decodeResponse(raw)
	if err != nil {
		return "", err
	}
	if resp.Code != CodeSuccess {
		return "", fmt.Errorf("weLink auth tickets failed: code %s: %s", resp.Code, resp.ErrorMessage())
	}
	token, ttl := extractToken(raw)
	if token == "" {
		return "", errors.New("weLink auth tickets returned no access token")
	}
	if ttl <= 0 {
		ttl = defaultTokenTTL
	}
	r.mu.Lock()
	r.token = token
	r.expires = r.now().Add(ttl * 9 / 10)
	r.mu.Unlock()
	return token, nil
}

// SendNotificationCenter posts one notification-center card. publicAccID is
// deliberately absent (v1 裁决 ①).
func (r *RealUpstream) SendNotificationCenter(ctx context.Context, req NotificationRequest) (Response, error) {
	return r.authorizedJSON(ctx, pathMessagesSend, req)
}

// SendWebhook posts a text webhook message to a group channel token. The
// webhook endpoint authenticates with the token in the query, not a ticket.
func (r *RealUpstream) SendWebhook(ctx context.Context, token string, req WebhookRequest) (Response, error) {
	query := url.Values{}
	query.Set("token", token)
	query.Set("channel", "standard")
	body, err := json.Marshal(req)
	if err != nil {
		return Response{}, err
	}
	raw, _, err := r.do(ctx, http.MethodPost, pathWebhookSend, query, body, nil)
	if err != nil {
		return Response{}, err
	}
	return decodeResponse(raw)
}

// authorizedJSON sends a JSON body with the application ticket and maps the
// response. A 401 refreshes the ticket once before giving up.
func (r *RealUpstream) authorizedJSON(ctx context.Context, path string, payload any) (Response, error) {
	body, err := json.Marshal(payload)
	if err != nil {
		return Response{}, err
	}
	for attempt := 0; attempt < 2; attempt++ {
		token, err := r.accessToken(ctx, attempt > 0)
		if err != nil {
			return Response{}, err
		}
		headers := map[string]string{"x-wlk-Authorization": token}
		raw, status, err := r.do(ctx, http.MethodPost, path, nil, body, headers)
		if err != nil {
			return Response{}, err
		}
		if status == http.StatusUnauthorized && attempt == 0 {
			continue
		}
		return decodeResponse(raw)
	}
	return Response{}, errors.New("weLink request failed after refreshing the access token")
}

// AuthorizeURL builds the browser authorization URL for the scan/OAuth flow.
func (r *RealUpstream) AuthorizeURL(appID, redirectURI, state string) string {
	query := url.Values{}
	query.Set("client_id", appID)
	query.Set("response_type", "code")
	query.Set("redirect_uri", redirectURI)
	query.Set("scope", oauthScopeBackendLogin)
	query.Set("state", state)
	return r.cfg.OAuthBaseURL + pathOAuthAuthorize + "?" + query.Encode()
}

// ExchangeCode trades an OAuth authorization code for the user's WeLink
// userId: code -> user access_token -> userinfo.userId.
func (r *RealUpstream) ExchangeCode(ctx context.Context, code, redirectURI string) (string, error) {
	code = strings.TrimSpace(code)
	if code == "" {
		return "", ErrExchangeCodeMissing
	}
	appID, appSecret, err := r.appCredentials(ctx)
	if err != nil {
		return "", err
	}
	form := url.Values{}
	form.Set("grant_type", "authorization_code")
	form.Set("client_id", appID)
	form.Set("client_secret", appSecret)
	form.Set("code", code)
	form.Set("redirect_uri", redirectURI)
	raw, _, err := r.do(ctx, http.MethodPost, pathOAuthToken, nil, []byte(form.Encode()), map[string]string{
		"Content-Type": "application/x-www-form-urlencoded",
	})
	if err != nil {
		return "", err
	}
	resp, err := decodeResponse(raw)
	if err != nil {
		return "", err
	}
	if resp.Code != "" && resp.Code != CodeSuccess && resp.Code != oauthCodeSuccess {
		return "", fmt.Errorf("weLink oauth token failed: code %s: %s", resp.Code, resp.ErrorMessage())
	}
	userToken, _ := extractToken(raw)
	if userToken == "" {
		return "", errors.New("weLink oauth token returned no access token")
	}
	return r.userIDFromToken(ctx, userToken)
}

// ExchangeLightappCode trades a JSAPI login-free auth code (HWH5.getAuthCode)
// for the member's access token and then their WeLink userId. Login-free codes
// go through /api/auth/v1/tickets (type "u"), NOT the OAuth2.0 backendlogin
// token endpoint: exchanging them there returns 60007 "code has expired"
// (observed in the field on 2026-12-28 before this split).
func (r *RealUpstream) ExchangeLightappCode(ctx context.Context, code string) (string, error) {
	code = strings.TrimSpace(code)
	if code == "" {
		return "", ErrExchangeCodeMissing
	}
	appID, appSecret, err := r.appCredentials(ctx)
	if err != nil {
		return "", err
	}
	body, err := json.Marshal(map[string]string{
		"type":          "u",
		"client_id":     appID,
		"client_secret": appSecret,
		"code":          code,
	})
	if err != nil {
		return "", err
	}
	raw, _, err := r.do(ctx, http.MethodPost, pathAuthUserTickets, nil, body, map[string]string{
		"Content-Type": "application/json",
	})
	if err != nil {
		return "", err
	}
	resp, err := decodeResponse(raw)
	if err != nil {
		return "", err
	}
	if resp.Code != "" && resp.Code != "0" {
		return "", fmt.Errorf("weLink lightapp ticket failed: code %s: %s", resp.Code, resp.ErrorMessage())
	}
	userToken, _ := extractToken(raw)
	if userToken == "" {
		return "", errors.New("weLink lightapp ticket returned no access token")
	}
	return r.userIDFromToken(ctx, userToken)
}

// userIDFromToken resolves the WeLink userId behind a user access token.
func (r *RealUpstream) userIDFromToken(ctx context.Context, userToken string) (string, error) {
	infoRaw, _, err := r.do(ctx, http.MethodGet, pathUserInfo, nil, nil, map[string]string{
		"x-wlk-Authorization": userToken,
	})
	if err != nil {
		return "", err
	}
	return extractUserID(infoRaw)
}

// LookupEmployeeNo resolves an employee number to a WeLink userId through the
// read-only contact API (the fallback binding path). WeLink's endpoint is
// POST /api/contact/v1/users/accounts with {"corpUserId": [...]}.
func (r *RealUpstream) LookupEmployeeNo(ctx context.Context, employeeCode string) (string, error) {
	employeeCode = strings.TrimSpace(employeeCode)
	if employeeCode == "" {
		return "", errors.New("weLink employee number is empty")
	}
	body, err := json.Marshal(map[string][]string{"corpUserId": {employeeCode}})
	if err != nil {
		return "", err
	}
	token, err := r.accessToken(ctx, false)
	if err != nil {
		return "", err
	}
	raw, status, err := r.do(ctx, http.MethodPost, pathContactAccounts, nil, body, map[string]string{
		"x-wlk-Authorization": token,
	})
	if err != nil {
		return "", err
	}
	if status == http.StatusUnauthorized {
		if token, err = r.accessToken(ctx, true); err != nil {
			return "", err
		}
		if raw, _, err = r.do(ctx, http.MethodPost, pathContactAccounts, nil, body, map[string]string{
			"x-wlk-Authorization": token,
		}); err != nil {
			return "", err
		}
	}
	resp, err := decodeResponse(raw)
	if err != nil {
		return "", err
	}
	if resp.Code != CodeSuccess {
		return "", fmt.Errorf("weLink employee lookup failed: code %s: %s", resp.Code, resp.ErrorMessage())
	}
	return extractContactUserID(raw, employeeCode)
}

func (r *RealUpstream) do(ctx context.Context, method, path string, query url.Values, body []byte, headers map[string]string) ([]byte, int, error) {
	endpoint := r.baseURL() + path
	if len(query) > 0 {
		endpoint += "?" + query.Encode()
	}
	var reader io.Reader
	if body != nil {
		reader = bytes.NewReader(body)
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint, reader)
	if err != nil {
		return nil, 0, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	resp, err := r.client.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, resp.StatusCode, err
	}
	if resp.StatusCode >= 500 {
		return raw, resp.StatusCode, fmt.Errorf("weLink upstream HTTP %d", resp.StatusCode)
	}
	return raw, resp.StatusCode, nil
}

// decodeResponse reads a WeLink response body. The contract's code is a
// string ("0", "51019", "48503"), but the platform also answers with numeric
// codes, so both are accepted.
func decodeResponse(raw []byte) (Response, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return Response{}, fmt.Errorf("weLink response is not JSON: %w", err)
	}
	resp := Response{
		Code:     flexString(fields["code"]),
		Message:  flexString(fields["message"]),
		Data:     flexString(fields["data"]),
		ErrMsg:   flexString(fields["errMsg"]),
		ErrMsgEn: flexString(fields["errMsgEn"]),
	}
	return resp, nil
}

func flexString(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var s string
	if err := json.Unmarshal(raw, &s); err == nil {
		return s
	}
	var n json.Number
	if err := json.Unmarshal(raw, &n); err == nil {
		return n.String()
	}
	return ""
}

// extractToken reads the ticket/access_token and its lifetime from a token
// response, tolerating the field names the platform has used across versions.
func extractToken(raw []byte) (string, time.Duration) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return "", 0
	}
	token := firstString(fields, "ticket", "access_token", "accessToken", "token")
	var ttl time.Duration
	for _, key := range []string{"expires_in", "expiresIn", "expireIn"} {
		if secs := flexInt(fields[key]); secs > 0 {
			ttl = time.Duration(secs) * time.Second
			break
		}
	}
	if token == "" {
		if data, ok := fields["data"]; ok {
			var nested map[string]json.RawMessage
			if json.Unmarshal(data, &nested) == nil {
				token = firstString(nested, "ticket", "access_token", "accessToken", "token")
				if ttl == 0 {
					for _, key := range []string{"expires_in", "expiresIn", "expireIn"} {
						if secs := flexInt(nested[key]); secs > 0 {
							ttl = time.Duration(secs) * time.Second
							break
						}
					}
				}
			}
		}
	}
	return token, ttl
}

// extractUserID reads the userId from a userinfo / contact response.
func extractUserID(raw []byte) (string, error) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return "", fmt.Errorf("weLink user response is not JSON: %w", err)
	}
	if code := flexString(fields["code"]); code != "" && code != CodeSuccess {
		resp, _ := decodeResponse(raw)
		return "", fmt.Errorf("weLink user lookup failed: code %s: %s", code, resp.ErrorMessage())
	}
	if id := firstString(fields, "userId", "user_id", "userid"); id != "" {
		return id, nil
	}
	if data, ok := fields["data"]; ok {
		var nested map[string]json.RawMessage
		if json.Unmarshal(data, &nested) == nil {
			if id := firstString(nested, "userId", "user_id", "userid"); id != "" {
				return id, nil
			}
			if inner, ok := nested["data"]; ok {
				var deeper map[string]json.RawMessage
				if json.Unmarshal(inner, &deeper) == nil {
					if id := firstString(deeper, "userId", "user_id", "userid"); id != "" {
						return id, nil
					}
				}
			}
		}
	}
	return "", ErrExchangeInvalid
}

// extractContactUserID reads the userId from the contact accounts lookup
// response: {"code":"0","userInfo":[{"userId":"...","corpUserId":"..."}]}.
func extractContactUserID(raw []byte, employeeCode string) (string, error) {
	var fields struct {
		UserInfo []struct {
			UserID     string `json:"userId"`
			CorpUserID string `json:"corpUserId"`
		} `json:"userInfo"`
	}
	if err := json.Unmarshal(raw, &fields); err != nil {
		return "", fmt.Errorf("weLink contact response is not JSON: %w", err)
	}
	for _, u := range fields.UserInfo {
		if strings.TrimSpace(u.CorpUserID) == employeeCode && strings.TrimSpace(u.UserID) != "" {
			return strings.TrimSpace(u.UserID), nil
		}
	}
	for _, u := range fields.UserInfo {
		if id := strings.TrimSpace(u.UserID); id != "" {
			return id, nil
		}
	}
	return "", ErrExchangeInvalid
}

func firstString(fields map[string]json.RawMessage, keys ...string) string {
	for _, key := range keys {
		if v := flexString(fields[key]); strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func flexInt(raw json.RawMessage) int64 {
	if len(raw) == 0 {
		return 0
	}
	var n int64
	if err := json.Unmarshal(raw, &n); err == nil {
		return n
	}
	var s string
	if err := json.Unmarshal(raw, &s); err == nil {
		var parsed int64
		if _, err := fmt.Sscanf(strings.TrimSpace(s), "%d", &parsed); err == nil {
			return parsed
		}
	}
	return 0
}
