package connectedapps

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/welinkapp"
	composiointeg "github.com/multica-ai/multica/server/internal/integrations/composio"
	"github.com/multica-ai/multica/server/internal/util"
	sdk "github.com/multica-ai/multica/server/pkg/composio"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Native DingTalk app constants (VTX-255).
const (
	// NativeProvider tags server-native apps (e.g. DingTalk) in the catalog.
	// Their tools are served through the Multica Apps gateway.
	NativeProvider = "multica_native"

	DingTalkAppSlug     = "dingtalk"
	DingTalkAppName     = "DingTalk"
	DingTalkAppCategory = "collaboration"

	dingtalkAuthModeMCP    = "mcp_cli"
	dingtalkAuthModeManual = "manual_app"

	dingtalkScope = "openid corpid"

	dingtalkSessionTTL      = 15 * time.Minute
	dingtalkRefreshSkew     = 2 * time.Minute
	dingtalkRefreshTimeout  = 40 * time.Second
	dingtalkHTTPTimeout     = 60 * time.Second
	dingtalkToolCacheTTL    = 10 * time.Minute
	dingtalkToolFetchWindow = 25 * time.Second

	dingtalkDeviceBase  = "https://login.dingtalk.com"
	dingtalkMCPBase     = "https://mcp.dingtalk.com"
	dingtalkAPIBase     = "https://api.dingtalk.com"
	dingtalkGatewayBase = "https://mcp-gw.dingtalk.com"

	dingtalkDeviceCodePath      = "/oauth2/device/code.json"
	dingtalkDeviceTokenPath     = "/oauth2/device/token.json"
	dingtalkCLIClientIDPath     = "/cli/clientId"
	dingtalkMCPTokenPath        = "/oauth2/getToken"
	dingtalkMCPRefreshPath      = "/oauth2/refreshToken"
	dingtalkUserAccessTokenPath = "/v1.0/oauth2/userAccessToken"
	dingtalkUserInfoPath        = "/v1.0/contact/users/me"
)

// DingTalk connect errors.
var (
	ErrDingTalkSessionInvalid       = errors.New("connectedapps: invalid dingtalk connect session")
	ErrDingTalkScopeUnsupported     = errors.New("connectedapps: team account is not yet supported for DingTalk")
	ErrDingTalkAppNotConfigured     = errors.New("connectedapps: dingtalk app credentials not configured")
	errDingTalkAuthorizationChanged = errors.New("connectedapps: dingtalk authorization changed during the request")
	errDingTalkToolNotFound         = errors.New("connectedapps: dingtalk tool not found")
)

// NativeApp describes a built-in native app served through Multica.
type NativeApp struct {
	Slug     string
	Name     string
	Category string
	Provider string
}

// DingTalkServer is one DingTalk MCP gateway service that exposes tools to a
// connected account. Endpoints are the official DingTalk MCP gateway servers.
type DingTalkServer struct {
	ID       string
	Name     string
	Endpoint string
}

// BuiltinDingTalkServers are the DingTalk MCP services the native DingTalk app
// exposes. Each is called through https://mcp-gw.dingtalk.com with the user's
// own DingTalk access token, never a manually pasted MCP URL.
var BuiltinDingTalkServers = []DingTalkServer{
	{ID: "contact", Name: "通讯录", Endpoint: dingtalkGatewayBase + "/server/db4b26cb38ea6a8739ad55d1997fa1da608cd36b33a6cf0f77884f70c49382fe"},
	{ID: "calendar", Name: "日历", Endpoint: dingtalkGatewayBase + "/server/3cb83d4ac411227c44c1abde4e4bfbae0ea2c172b83a78a33ffc3821d0d1be47"},
	{ID: "todo", Name: "待办", Endpoint: dingtalkGatewayBase + "/server/0f51140eddcd913106c5821a4d0cd577b2d1a0b6cb452dd0e51ab41facf3a83c"},
	{ID: "doc", Name: "文档", Endpoint: dingtalkGatewayBase + "/server/91e17caf44f6ca1ed9c6ce614221a518ac93300ece63ca8d7e9b133f912e0607"},
	{ID: "chat", Name: "群聊/会话", Endpoint: dingtalkGatewayBase + "/server/0a1609437385696b77fc4771c3ddaf5656b487f809966c0cc8d4755e7b1d3b74"},
	{ID: "bot", Name: "机器人消息", Endpoint: dingtalkGatewayBase + "/server/4717d5cbb92ecdebd89c174e4331dc17207208a97622e2004cac49c0fbedc9d1"},
	{ID: "drive", Name: "钉盘", Endpoint: dingtalkGatewayBase + "/server/536f3b329ee774322b14361c666d6e9471e5bbb281b91ded8ca033b3ce7189af"},
	{ID: "mail", Name: "邮箱", Endpoint: dingtalkGatewayBase + "/server/81395b96cfd92fd40858094064c1ed2f7f36eca3d7229d22aae426f74261a286"},
	{ID: "oa", Name: "审批", Endpoint: dingtalkGatewayBase + "/server/8faff71bdfc3cb5437894ada5305b48214eb56408ca31e378f4be2773ba4500c"},
	{ID: "attendance", Name: "考勤打卡", Endpoint: dingtalkGatewayBase + "/server/72c8e63fa17cae0ea5bf507e2594d56c7b286122a747a9a28d4c30ac430cc774"},
	{ID: "report", Name: "钉钉日志", Endpoint: dingtalkGatewayBase + "/server/01d5a7b815babb03626bf3e505bad4c1e36ecf66876eaf6a7a466d9d5ccc9900"},
	{ID: "sheet", Name: "钉钉表格", Endpoint: dingtalkGatewayBase + "/server/f7340bef5170f3baf97815989fc2bff68f4c293be82b2106c5d3e9cbbb14a17f"},
	{ID: "wiki", Name: "知识库", Endpoint: dingtalkGatewayBase + "/server/wiki"},
	{ID: "aitable", Name: "AI 多维表", Endpoint: dingtalkGatewayBase + "/server/5f0d121611f14e878f7d42c3e32bf6c4a790d433066adae38c062a657c397047"},
	{ID: "minutes", Name: "AI 听记", Endpoint: dingtalkGatewayBase + "/server/1e798e16a79e82eb7933050fbd58ed3ba8934170efb7c92565e39a1fb1c888e1"},
	{ID: "aisearch", Name: "AI 搜问", Endpoint: dingtalkGatewayBase + "/server/ai-search"},
	{ID: "im", Name: "im", Endpoint: dingtalkGatewayBase + "/server/450eede6b54d83e030140e66ec77c98a2e89a0869ef4db481f8217a98a42f821"},
}

// DingTalkDeviceAuthBegin is the upstream device authorization response.
type DingTalkDeviceAuthBegin struct {
	DeviceCode              string
	UserCode                string
	VerificationURIComplete string
	ExpiresIn               int
	Interval                int
}

// DingTalkDeviceTokenResult is one poll response from the device token endpoint.
type DingTalkDeviceTokenResult struct {
	AuthCode  string
	Error     string
	ErrorDesc string
}

// DingTalkTokenResponse is the upstream token exchange/refresh response.
type DingTalkTokenResponse struct {
	AccessToken      string
	RefreshToken     string
	ExpiresIn        int
	RefreshExpiresIn int
	CorpID           string
	CorpName         string
	UserID           string
	UserName         string
	Error            string
	ErrorDesc        string
}

// DingTalkUserInfo is a best-effort profile lookup for display.
type DingTalkUserInfo struct {
	Name   string
	UserID string
}

// DingTalkMCPTool is one tool listed by a DingTalk MCP service.
type DingTalkMCPTool struct {
	Name        string
	Description string
	InputSchema map[string]any
	Tags        []string
}

// DingTalkUpstream abstracts DingTalk OAuth and MCP gateway calls so tests can
// exercise the flow deterministically.
type DingTalkUpstream interface {
	CLIClientID(ctx context.Context) (string, error)
	BeginDeviceAuth(ctx context.Context, clientID string) (DingTalkDeviceAuthBegin, error)
	PollDeviceToken(ctx context.Context, clientID, deviceCode string) (DingTalkDeviceTokenResult, error)
	ExchangeToken(ctx context.Context, authMode, clientID, clientSecret, authCode string) (DingTalkTokenResponse, error)
	RefreshToken(ctx context.Context, authMode, clientID, clientSecret, refreshToken string) (DingTalkTokenResponse, error)
	GetUserInfo(ctx context.Context, accessToken string) (DingTalkUserInfo, error)
	ListTools(ctx context.Context, endpoint, accessToken string) ([]DingTalkMCPTool, error)
	CallTool(ctx context.Context, endpoint, accessToken, name string, args map[string]any) (json.RawMessage, error)
}

type httpDingTalkUpstream struct {
	client *http.Client
}

func newHTTPDingTalkUpstream() DingTalkUpstream {
	return &httpDingTalkUpstream{
		client: &http.Client{
			Timeout: dingtalkHTTPTimeout,
			CheckRedirect: func(*http.Request, []*http.Request) error {
				return http.ErrUseLastResponse
			},
		},
	}
}

func (u *httpDingTalkUpstream) CLIClientID(ctx context.Context) (string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, dingtalkMCPBase+dingtalkCLIClientIDPath, nil)
	if err != nil {
		return "", err
	}
	resp, err := u.client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return "", err
	}
	var env struct {
		Result  string `json:"result"`
		Success bool   `json:"success"`
		Error   string `json:"error"`
	}
	if err := json.Unmarshal(body, &env); err != nil || strings.TrimSpace(env.Result) == "" {
		return "", fmt.Errorf("dingtalk cli client id unavailable: HTTP %d", resp.StatusCode)
	}
	return strings.TrimSpace(env.Result), nil
}

func (u *httpDingTalkUpstream) BeginDeviceAuth(ctx context.Context, clientID string) (DingTalkDeviceAuthBegin, error) {
	form := url.Values{}
	form.Set("client_id", clientID)
	form.Set("scope", dingtalkScope)
	data, status, err := u.postFormJSON(ctx, dingtalkDeviceBase+dingtalkDeviceCodePath, form)
	if err != nil {
		return DingTalkDeviceAuthBegin{}, err
	}
	if err := dingtalkEnvelopeError(data, status); err != nil {
		return DingTalkDeviceAuthBegin{}, fmt.Errorf("dingtalk device auth failed: %w", err)
	}
	res := dingtalkEnvelopeResult(data)
	deviceCode := firstNonEmpty(strVal(res, "deviceCode"), strVal(res, "device_code"))
	if deviceCode == "" {
		return DingTalkDeviceAuthBegin{}, errors.New("dingtalk device auth: missing deviceCode")
	}
	verifyURL := firstNonEmpty(strVal(res, "verificationUriComplete"), strVal(res, "verification_uri_complete"), strVal(res, "verificationUri"), strVal(res, "verification_uri"))
	return DingTalkDeviceAuthBegin{
		DeviceCode:              deviceCode,
		UserCode:                firstNonEmpty(strVal(res, "userCode"), strVal(res, "user_code")),
		VerificationURIComplete: verifyURL,
		ExpiresIn:               intVal(res, "expiresIn", intVal(res, "expires_in", 900)),
		Interval:                intVal(res, "interval", 5),
	}, nil
}

func (u *httpDingTalkUpstream) PollDeviceToken(ctx context.Context, clientID, deviceCode string) (DingTalkDeviceTokenResult, error) {
	form := url.Values{}
	form.Set("grant_type", "urn:ietf:params:oauth:grant-type:device_code")
	form.Set("device_code", deviceCode)
	form.Set("client_id", clientID)
	data, status, err := u.postFormJSON(ctx, dingtalkDeviceBase+dingtalkDeviceTokenPath, form)
	if err != nil {
		return DingTalkDeviceTokenResult{}, err
	}
	res := dingtalkEnvelopeResult(data)
	out := DingTalkDeviceTokenResult{
		AuthCode:  firstNonEmpty(strVal(res, "authCode"), strVal(res, "auth_code")),
		Error:     firstNonEmpty(strVal(res, "error"), strVal(res, "errorCode")),
		ErrorDesc: firstNonEmpty(strVal(res, "errorDescription"), strVal(res, "error_description"), strVal(res, "errorMsg")),
	}
	if out.AuthCode == "" && out.Error == "" {
		if success, ok := data["success"].(bool); ok && !success {
			out.Error = firstNonEmpty(strVal(data, "errorCode"), strVal(data, "error"))
			out.ErrorDesc = firstNonEmpty(strVal(data, "errorMsg"), strVal(data, "message"))
		} else if status >= 400 {
			out.Error = fmt.Sprintf("http_%d", status)
		}
	}
	return out, nil
}

func (u *httpDingTalkUpstream) ExchangeToken(ctx context.Context, authMode, clientID, clientSecret, authCode string) (DingTalkTokenResponse, error) {
	if authMode == dingtalkAuthModeManual {
		return u.postTokenJSON(ctx, dingtalkAPIBase+dingtalkUserAccessTokenPath, map[string]string{
			"clientId":     clientID,
			"clientSecret": clientSecret,
			"code":         authCode,
			"grantType":    "authorization_code",
		})
	}
	return u.postTokenJSON(ctx, dingtalkMCPBase+dingtalkMCPTokenPath, map[string]string{
		"clientId":  clientID,
		"authCode":  authCode,
		"grantType": "authorization_code",
	})
}

func (u *httpDingTalkUpstream) RefreshToken(ctx context.Context, authMode, clientID, clientSecret, refreshToken string) (DingTalkTokenResponse, error) {
	if authMode == dingtalkAuthModeManual {
		return u.postTokenJSON(ctx, dingtalkAPIBase+dingtalkUserAccessTokenPath, map[string]string{
			"clientId":     clientID,
			"clientSecret": clientSecret,
			"refreshToken": refreshToken,
			"grantType":    "refresh_token",
		})
	}
	return u.postTokenJSON(ctx, dingtalkMCPBase+dingtalkMCPRefreshPath, map[string]string{
		"clientId":     clientID,
		"refreshToken": refreshToken,
		"grantType":    "refresh_token",
	})
}

func (u *httpDingTalkUpstream) postTokenJSON(ctx context.Context, endpoint string, payload map[string]string) (DingTalkTokenResponse, error) {
	data, status, err := u.postJSON(ctx, endpoint, payload)
	if err != nil {
		return DingTalkTokenResponse{}, err
	}
	return parseDingTalkTokenMap(data, status), nil
}

func parseDingTalkTokenMap(data map[string]any, status int) DingTalkTokenResponse {
	out := DingTalkTokenResponse{
		AccessToken:      firstNonEmpty(strVal(data, "accessToken"), strVal(data, "access_token")),
		RefreshToken:     firstNonEmpty(strVal(data, "refreshToken"), strVal(data, "refresh_token")),
		ExpiresIn:        intVal(data, "expiresIn", intVal(data, "expireIn", 7200)),
		RefreshExpiresIn: intVal(data, "refreshExpiresIn", intVal(data, "refreshTokenExpiresIn", 0)),
		CorpID:           firstNonEmpty(strVal(data, "corpId"), strVal(data, "corp_id")),
		CorpName:         firstNonEmpty(strVal(data, "corpName"), strVal(data, "corp_name"), strVal(data, "orgName")),
		UserID:           firstNonEmpty(strVal(data, "userId"), strVal(data, "user_id")),
		UserName:         firstNonEmpty(strVal(data, "userName"), strVal(data, "user_name")),
		Error:            firstNonEmpty(strVal(data, "error"), strVal(data, "errorCode")),
		ErrorDesc:        firstNonEmpty(strVal(data, "errorDescription"), strVal(data, "errorMsg"), strVal(data, "message")),
	}
	if out.AccessToken == "" && out.Error == "" {
		if code := strVal(data, "code"); code != "" {
			out.Error = code
		} else if status >= 400 {
			out.Error = fmt.Sprintf("http_%d", status)
		}
	}
	if out.AccessToken == "" && out.Error == "" {
		out.Error = "invalid_response"
	}
	return out
}

func (u *httpDingTalkUpstream) GetUserInfo(ctx context.Context, accessToken string) (DingTalkUserInfo, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, dingtalkAPIBase+dingtalkUserInfoPath, nil)
	if err != nil {
		return DingTalkUserInfo{}, err
	}
	req.Header.Set("x-acs-dingtalk-access-token", accessToken)
	resp, err := u.client.Do(req)
	if err != nil {
		return DingTalkUserInfo{}, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return DingTalkUserInfo{}, err
	}
	if resp.StatusCode >= 400 {
		return DingTalkUserInfo{}, fmt.Errorf("dingtalk user info failed: HTTP %d", resp.StatusCode)
	}
	var env struct {
		Nick   string `json:"nick"`
		Union  string `json:"unionId"`
		OpenID string `json:"openId"`
	}
	if err := json.Unmarshal(body, &env); err != nil {
		return DingTalkUserInfo{}, err
	}
	return DingTalkUserInfo{Name: strings.TrimSpace(env.Nick), UserID: firstNonEmpty(env.Union, env.OpenID)}, nil
}

func (u *httpDingTalkUpstream) ListTools(ctx context.Context, endpoint, accessToken string) ([]DingTalkMCPTool, error) {
	var out []DingTalkMCPTool
	cursor := ""
	for page := 0; page < 5; page++ {
		params := map[string]any{}
		if cursor != "" {
			params["cursor"] = cursor
		}
		result, err := u.callMCP(ctx, endpoint, accessToken, "tools/list", params)
		if err != nil {
			return nil, err
		}
		var body struct {
			Tools []struct {
				Name        string         `json:"name"`
				Description string         `json:"description"`
				InputSchema map[string]any `json:"inputSchema"`
				Annotations map[string]any `json:"annotations"`
			} `json:"tools"`
			NextCursor string `json:"nextCursor"`
		}
		if err := json.Unmarshal(result, &body); err != nil {
			return nil, fmt.Errorf("dingtalk tools/list decode: %w", err)
		}
		for _, t := range body.Tools {
			if strings.TrimSpace(t.Name) == "" {
				continue
			}
			var tags []string
			if ro, ok := t.Annotations["readOnlyHint"].(bool); ok && ro {
				tags = append(tags, "readonlyhint")
			}
			if dh, ok := t.Annotations["destructiveHint"].(bool); ok && dh {
				tags = append(tags, "destructivehint")
			}
			out = append(out, DingTalkMCPTool{
				Name:        t.Name,
				Description: t.Description,
				InputSchema: t.InputSchema,
				Tags:        tags,
			})
		}
		if body.NextCursor == "" || body.NextCursor == cursor {
			break
		}
		cursor = body.NextCursor
	}
	return out, nil
}

func (u *httpDingTalkUpstream) CallTool(ctx context.Context, endpoint, accessToken, name string, args map[string]any) (json.RawMessage, error) {
	if args == nil {
		args = map[string]any{}
	}
	return u.callMCP(ctx, endpoint, accessToken, "tools/call", map[string]any{"name": name, "arguments": args})
}

func (u *httpDingTalkUpstream) callMCP(ctx context.Context, endpoint, accessToken, method string, params map[string]any) (json.RawMessage, error) {
	payload := map[string]any{"jsonrpc": "2.0", "id": 1, "method": method}
	if params != nil {
		payload["params"] = params
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(raw))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Authorization", "Bearer "+accessToken)
	req.Header.Set("x-user-access-token", accessToken)
	resp, err := u.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	// Checked before the body: a 401 often carries a JSON-RPC error, which must
	// not hide that the token was refused.
	if resp.StatusCode == http.StatusUnauthorized {
		return nil, &DingTalkReplyError{Method: method, Status: resp.StatusCode}
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if err != nil {
		return nil, err
	}
	var env struct {
		Result json.RawMessage `json:"result"`
		Error  *struct {
			Code    int    `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(body, &env); err != nil {
		if resp.StatusCode >= 400 {
			return nil, &DingTalkReplyError{Method: method, Status: resp.StatusCode}
		}
		return nil, &DingTalkReplyError{Method: method, Status: resp.StatusCode, Message: "non-JSON reply"}
	}
	if env.Error != nil {
		return nil, &DingTalkReplyError{
			Method: method, Status: resp.StatusCode, Code: env.Error.Code,
			Message: firstNonEmpty(env.Error.Message, fmt.Sprintf("code %d", env.Error.Code)),
		}
	}
	if len(env.Result) == 0 || string(env.Result) == "null" {
		if resp.StatusCode >= 400 {
			return nil, &DingTalkReplyError{Method: method, Status: resp.StatusCode}
		}
		return nil, &DingTalkReplyError{Method: method, Status: resp.StatusCode, Message: "no result"}
	}
	return env.Result, nil
}

func (u *httpDingTalkUpstream) postFormJSON(ctx context.Context, endpoint string, form url.Values) (map[string]any, int, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := u.client.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, resp.StatusCode, err
	}
	var data map[string]any
	if err := json.Unmarshal(raw, &data); err != nil {
		return nil, resp.StatusCode, fmt.Errorf("dingtalk upstream returned non-JSON HTTP %d", resp.StatusCode)
	}
	return data, resp.StatusCode, nil
}

func (u *httpDingTalkUpstream) postJSON(ctx context.Context, endpoint string, payload map[string]string) (map[string]any, int, error) {
	raw, err := json.Marshal(payload)
	if err != nil {
		return nil, 0, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(raw))
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Content-Type", "application/json; charset=utf-8")
	resp, err := u.client.Do(req)
	if err != nil {
		return nil, 0, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, resp.StatusCode, err
	}
	data := map[string]any{}
	if len(body) > 0 {
		if err := json.Unmarshal(body, &data); err != nil {
			return nil, resp.StatusCode, fmt.Errorf("dingtalk upstream returned non-JSON HTTP %d", resp.StatusCode)
		}
	}
	return data, resp.StatusCode, nil
}

func dingtalkEnvelopeResult(data map[string]any) map[string]any {
	if r, ok := data["result"].(map[string]any); ok {
		return r
	}
	return data
}

func dingtalkEnvelopeError(data map[string]any, status int) error {
	if success, ok := data["success"].(bool); ok && !success {
		return errors.New(firstNonEmpty(strVal(data, "errorDescription"), strVal(data, "errorMsg"), strVal(data, "errorCode"), strVal(data, "error"), fmt.Sprintf("HTTP %d", status)))
	}
	if status >= 400 {
		return fmt.Errorf("HTTP %d", status)
	}
	return nil
}

// dingtalkSupport holds the server-side state for the native DingTalk app.
type dingtalkSupport struct {
	box      Sealer
	db       TxStarter
	upstream DingTalkUpstream
	servers  []DingTalkServer
	// fetchWindow bounds one round of tools/list calls.
	fetchWindow time.Duration

	mu       sync.Mutex
	tools    map[string]dingtalkServerTools // by dingtalkToolCacheKey
	clientID string
	clientAt time.Time
}

func newDingTalkSupport(cfg Config, publicBase string) *dingtalkSupport {
	if cfg.SecretBox == nil || cfg.DB == nil {
		return nil
	}
	upstream := cfg.DingTalkUpstream
	if upstream == nil {
		upstream = newHTTPDingTalkUpstream()
	}
	servers := cfg.DingTalkServers
	if servers == nil {
		servers = BuiltinDingTalkServers
	}
	return &dingtalkSupport{
		box:      cfg.SecretBox,
		db:       cfg.DB,
		upstream: upstream,
		servers:  append([]DingTalkServer(nil), servers...),
		tools:    map[string]dingtalkServerTools{},

		fetchWindow: dingtalkToolFetchWindow,
	}
}

// DingTalkAppEnabled reports whether the native DingTalk app is active.
func (s *Service) DingTalkAppEnabled() bool {
	return s.dingtalk != nil
}

// IsDingTalkApp reports whether slug is the built-in native DingTalk app.
func (s *Service) IsDingTalkApp(slug string) bool {
	return s.dingtalk != nil && NormalizeSlug(slug) == DingTalkAppSlug
}

// NativeApps lists the enabled native apps in catalog order.
func (s *Service) NativeApps() []NativeApp {
	out := s.siteAppList()
	if s.dingtalk != nil {
		out = append([]NativeApp{{
			Slug:     DingTalkAppSlug,
			Name:     DingTalkAppName,
			Category: DingTalkAppCategory,
			Provider: NativeProvider,
		}}, out...)
	}
	if s.IsWeLinkApp(welinkapp.Slug) {
		out = append([]NativeApp{{
			Slug:     welinkapp.Slug,
			Name:     welinkapp.Name,
			Category: welinkapp.Category,
			Provider: NativeProvider,
		}}, out...)
	}
	return out
}

func (s *Service) dingtalkPublicClientID(ctx context.Context) (string, error) {
	d := s.dingtalk
	d.mu.Lock()
	if d.clientID != "" && s.now().Sub(d.clientAt) < 12*time.Hour {
		id := d.clientID
		d.mu.Unlock()
		return id, nil
	}
	d.mu.Unlock()
	id, err := d.upstream.CLIClientID(ctx)
	if err != nil {
		return "", err
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return "", errors.New("dingtalk cli client id is empty")
	}
	d.mu.Lock()
	d.clientID, d.clientAt = id, s.now()
	d.mu.Unlock()
	return id, nil
}

// dingtalkConnectSession is the sealed stateless connect session payload.
type dingtalkConnectSession struct {
	Kind        string `json:"k"` // "auth"
	DeviceCode  string `json:"dc"`
	AuthMode    string `json:"am"`
	ClientID    string `json:"ci"`
	Scope       string `json:"s"`
	Owner       string `json:"o"`
	Actor       string `json:"u"`
	Workspace   string `json:"w"`
	ConnID      string `json:"cn,omitempty"`
	AuthVersion int64  `json:"av,omitempty"`
	Exp         int64  `json:"e"`
}

func (s *Service) sealDingTalkSession(st dingtalkConnectSession) (string, error) {
	raw, err := json.Marshal(st)
	if err != nil {
		return "", err
	}
	sealed, err := s.dingtalk.box.Seal(raw)
	if err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(sealed), nil
}

func (s *Service) openDingTalkSession(token, expectedKind, expectedScope string, workspaceID, ownerID pgtype.UUID) (dingtalkConnectSession, error) {
	if s.dingtalk == nil || strings.TrimSpace(token) == "" {
		return dingtalkConnectSession{}, ErrDingTalkSessionInvalid
	}
	raw, err := base64.RawURLEncoding.DecodeString(token)
	if err != nil {
		return dingtalkConnectSession{}, ErrDingTalkSessionInvalid
	}
	plain, err := s.dingtalk.box.Open(raw)
	if err != nil {
		return dingtalkConnectSession{}, ErrDingTalkSessionInvalid
	}
	var st dingtalkConnectSession
	if err := json.Unmarshal(plain, &st); err != nil {
		return dingtalkConnectSession{}, ErrDingTalkSessionInvalid
	}
	if st.Kind != expectedKind || st.Scope != expectedScope ||
		st.Workspace != util.UUIDToString(workspaceID) ||
		st.Owner != util.UUIDToString(ownerID) ||
		st.Exp <= s.now().Unix() {
		return dingtalkConnectSession{}, ErrDingTalkSessionInvalid
	}
	return st, nil
}

// DingTalkAuthBeginResult is returned to the UI to display the QR code.
type DingTalkAuthBeginResult struct {
	SessionToken    string `json:"session_token"`
	VerificationURL string `json:"verification_url"`
	UserCode        string `json:"user_code"`
	ExpiresIn       int    `json:"expires_in"`
	Interval        int    `json:"interval"`
	AuthMode        string `json:"auth_mode"`
	ClientID        string `json:"client_id"`
}

// DingTalkAuthPollResult is returned while polling the device flow.
type DingTalkAuthPollResult struct {
	Status     string                    `json:"status"` // "pending" | "connected" | "expired" | "denied" | "error"
	Interval   int                       `json:"interval,omitempty"`
	Message    string                    `json:"message,omitempty"`
	Connection *db.DingtalkAppConnection `json:"-"`
}

// SaveDingTalkManualApp stores user-supplied enterprise self-built app
// credentials (AppKey + AppSecret) so the device flow authorizes against the
// user's own DingTalk app instead of the built-in CLI client.
func (s *Service) SaveDingTalkManualApp(ctx context.Context, scope string, workspaceID, ownerID, actorID pgtype.UUID, clientID, clientSecret string) (db.DingtalkAppConnection, error) {
	if s.dingtalk == nil {
		return db.DingtalkAppConnection{}, composiointeg.ErrToolkitNotSupported
	}
	if scope != ScopePersonal {
		return db.DingtalkAppConnection{}, ErrDingTalkScopeUnsupported
	}
	clientID = strings.TrimSpace(clientID)
	clientSecret = strings.TrimSpace(clientSecret)
	if clientID == "" || clientSecret == "" {
		return db.DingtalkAppConnection{}, errors.New("client_id and client_secret are required")
	}
	sealedSecret, err := s.dingtalk.box.Seal([]byte(clientSecret))
	if err != nil {
		return db.DingtalkAppConnection{}, err
	}
	return s.q.UpsertDingTalkAppCredentials(ctx, db.UpsertDingTalkAppCredentialsParams{
		AppSlug:      DingTalkAppSlug,
		Scope:        scope,
		OwnerID:      ownerID,
		WorkspaceID:  workspaceID,
		ConnectedBy:  actorID,
		AuthMode:     dingtalkAuthModeManual,
		ClientID:     clientID,
		ClientSecret: sealedSecret,
	})
}

// BeginDingTalkAuth starts the DingTalk OAuth Device Flow (QR scan). It uses
// the saved self-built app when one exists, otherwise DingTalk's public CLI
// client so no manual app setup is required.
func (s *Service) BeginDingTalkAuth(ctx context.Context, scope string, workspaceID, ownerID, actorID pgtype.UUID) (DingTalkAuthBeginResult, error) {
	if s.dingtalk == nil {
		return DingTalkAuthBeginResult{}, composiointeg.ErrToolkitNotSupported
	}
	if scope != ScopePersonal {
		return DingTalkAuthBeginResult{}, ErrDingTalkScopeUnsupported
	}
	authMode := dingtalkAuthModeMCP
	var clientID, connID string
	var authVersion int64
	conn, err := s.q.GetDingTalkAppConnectionForScope(ctx, db.GetDingTalkAppConnectionForScopeParams{
		AppSlug: DingTalkAppSlug, Scope: scope, OwnerID: ownerID, WorkspaceID: workspaceID,
	})
	hasConn := err == nil && conn.Status != "revoked" && conn.ClientID != ""
	if hasConn && conn.AuthMode == dingtalkAuthModeManual && len(conn.ClientSecret) > 0 {
		authMode = dingtalkAuthModeManual
		clientID = conn.ClientID
		connID = util.UUIDToString(conn.ID)
		authVersion = conn.AuthVersion
	} else {
		// The public CLI client can rotate; always resolve it fresh and only
		// reuse the stored connection when it still matches.
		clientID, err = s.dingtalkPublicClientID(ctx)
		if err != nil {
			return DingTalkAuthBeginResult{}, err
		}
		if hasConn && conn.AuthMode == dingtalkAuthModeMCP && conn.ClientID == clientID {
			connID = util.UUIDToString(conn.ID)
			authVersion = conn.AuthVersion
		}
	}
	resp, err := s.dingtalk.upstream.BeginDeviceAuth(ctx, clientID)
	if err != nil {
		return DingTalkAuthBeginResult{}, err
	}
	ttl := time.Duration(resp.ExpiresIn) * time.Second
	if ttl <= 0 || ttl > dingtalkSessionTTL {
		ttl = dingtalkSessionTTL
	}
	token, err := s.sealDingTalkSession(dingtalkConnectSession{
		Kind:        "auth",
		DeviceCode:  resp.DeviceCode,
		AuthMode:    authMode,
		ClientID:    clientID,
		Scope:       scope,
		Owner:       util.UUIDToString(ownerID),
		Actor:       util.UUIDToString(actorID),
		Workspace:   util.UUIDToString(workspaceID),
		ConnID:      connID,
		AuthVersion: authVersion,
		Exp:         s.now().Add(ttl).Unix(),
	})
	if err != nil {
		return DingTalkAuthBeginResult{}, err
	}
	return DingTalkAuthBeginResult{
		SessionToken:    token,
		VerificationURL: resp.VerificationURIComplete,
		UserCode:        resp.UserCode,
		ExpiresIn:       resp.ExpiresIn,
		Interval:        resp.Interval,
		AuthMode:        authMode,
		ClientID:        clientID,
	}, nil
}

func dingtalkSessionCurrent(st dingtalkConnectSession, conn db.DingtalkAppConnection) bool {
	return conn.Status != "revoked" &&
		conn.AuthVersion == st.AuthVersion &&
		conn.AuthMode == st.AuthMode &&
		conn.ClientID == st.ClientID
}

// PollDingTalkAuth advances the device flow by one poll. On completion it
// exchanges the auth code for user tokens, seals them, and activates the
// connection. A session begun before a disconnect or app switch reports
// "expired" and writes nothing.
func (s *Service) PollDingTalkAuth(ctx context.Context, scope string, workspaceID, ownerID, actorID pgtype.UUID, sessionToken string) (DingTalkAuthPollResult, error) {
	st, err := s.openDingTalkSession(sessionToken, "auth", scope, workspaceID, ownerID)
	if err != nil {
		return DingTalkAuthPollResult{}, err
	}
	var conn db.DingtalkAppConnection
	hasConn := false
	if st.ConnID != "" {
		connID, err := util.ParseUUID(st.ConnID)
		if err != nil {
			return DingTalkAuthPollResult{}, ErrDingTalkSessionInvalid
		}
		conn, err = s.q.GetDingTalkAppConnectionForOwner(ctx, db.GetDingTalkAppConnectionForOwnerParams{
			ID: connID, Scope: scope, OwnerID: ownerID,
		})
		if err != nil {
			return DingTalkAuthPollResult{Status: "expired"}, nil
		}
		if !dingtalkSessionCurrent(st, conn) {
			return DingTalkAuthPollResult{Status: "expired"}, nil
		}
		hasConn = true
	}
	poll, err := s.dingtalk.upstream.PollDeviceToken(ctx, st.ClientID, st.DeviceCode)
	if err != nil {
		return DingTalkAuthPollResult{}, err
	}
	if poll.AuthCode == "" {
		switch poll.Error {
		case "", "authorization_pending":
			return DingTalkAuthPollResult{Status: "pending", Interval: 5}, nil
		case "slow_down":
			return DingTalkAuthPollResult{Status: "pending", Interval: 10}, nil
		case "expired_token", "invalid_grant":
			return DingTalkAuthPollResult{Status: "expired", Message: poll.ErrorDesc}, nil
		case "access_denied":
			return DingTalkAuthPollResult{Status: "denied", Message: poll.ErrorDesc}, nil
		default:
			return DingTalkAuthPollResult{Status: "error", Message: firstNonEmpty(poll.ErrorDesc, poll.Error)}, nil
		}
	}
	var clientSecret string
	if st.AuthMode == dingtalkAuthModeManual {
		if !hasConn || len(conn.ClientSecret) == 0 {
			return DingTalkAuthPollResult{}, ErrDingTalkAppNotConfigured
		}
		secretBytes, err := s.dingtalk.box.Open(conn.ClientSecret)
		if err != nil || len(secretBytes) == 0 {
			return DingTalkAuthPollResult{}, ErrDingTalkAppNotConfigured
		}
		clientSecret = string(secretBytes)
	}
	tok, err := s.dingtalk.upstream.ExchangeToken(ctx, st.AuthMode, st.ClientID, clientSecret, poll.AuthCode)
	if err != nil {
		return DingTalkAuthPollResult{}, err
	}
	if tok.AccessToken == "" {
		return DingTalkAuthPollResult{Status: "error", Message: firstNonEmpty(tok.ErrorDesc, tok.Error)}, nil
	}
	accessSealed, err := s.dingtalk.box.Seal([]byte(tok.AccessToken))
	if err != nil {
		return DingTalkAuthPollResult{}, err
	}
	var refreshSealed []byte
	if tok.RefreshToken != "" {
		if refreshSealed, err = s.dingtalk.box.Seal([]byte(tok.RefreshToken)); err != nil {
			return DingTalkAuthPollResult{}, err
		}
	}
	name := tok.UserName
	if ui, err := s.dingtalk.upstream.GetUserInfo(ctx, tok.AccessToken); err == nil {
		name = firstNonEmpty(ui.Name, name)
	}
	if !hasConn {
		// First authorization for this account: create the row, then activate
		// the version the upsert produced.
		row, err := s.q.UpsertDingTalkAppCredentials(ctx, db.UpsertDingTalkAppCredentialsParams{
			AppSlug:     DingTalkAppSlug,
			Scope:       scope,
			OwnerID:     ownerID,
			WorkspaceID: workspaceID,
			ConnectedBy: actorID,
			AuthMode:    st.AuthMode,
			ClientID:    st.ClientID,
		})
		if err != nil {
			return DingTalkAuthPollResult{}, fmt.Errorf("connectedapps: create dingtalk connection: %w", err)
		}
		conn, hasConn = row, true
		st.AuthVersion = row.AuthVersion
	}
	updated, err := s.q.ActivateDingTalkAppConnection(ctx, db.ActivateDingTalkAppConnectionParams{
		ID:               conn.ID,
		AccessToken:      accessSealed,
		RefreshToken:     refreshSealed,
		ExpiresAt:        expiry(s.now(), int64(tok.ExpiresIn)),
		RefreshExpiresAt: expiry(s.now(), int64(tok.RefreshExpiresIn)),
		CorpID:           tok.CorpID,
		CorpName:         tok.CorpName,
		UserID:           tok.UserID,
		AccountName:      name,
		AuthVersion:      st.AuthVersion,
		ClientID:         st.ClientID,
		AuthMode:         st.AuthMode,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		slog.InfoContext(ctx, "connectedapps: dropped dingtalk authorization for a disconnected or replaced app",
			"connection_id", util.UUIDToString(conn.ID))
		return DingTalkAuthPollResult{Status: "expired"}, nil
	}
	if err != nil {
		return DingTalkAuthPollResult{}, fmt.Errorf("connectedapps: activate dingtalk connection: %w", err)
	}
	s.ResolveConnectRequests(ctx, workspaceID, ownerID, DingTalkAppSlug)
	return DingTalkAuthPollResult{Status: "connected", Connection: &updated}, nil
}

// DisconnectDingTalk revokes a native DingTalk account and wipes all secrets.
func (s *Service) DisconnectDingTalk(ctx context.Context, id pgtype.UUID, scope string, owner pgtype.UUID) (db.DingtalkAppConnection, error) {
	if s.dingtalk == nil {
		return db.DingtalkAppConnection{}, composiointeg.ErrConnectionNotFound
	}
	row, err := s.q.GetDingTalkAppConnectionForOwner(ctx, db.GetDingTalkAppConnectionForOwnerParams{ID: id, Scope: scope, OwnerID: owner})
	if err != nil {
		return db.DingtalkAppConnection{}, composiointeg.ErrConnectionNotFound
	}
	if row.Status == "revoked" {
		return row, nil
	}
	if err := s.q.SetDingTalkAppConnectionStatus(ctx, db.SetDingTalkAppConnectionStatusParams{ID: row.ID, Status: "revoked"}); err != nil {
		return row, fmt.Errorf("connectedapps: revoke dingtalk account: %w", err)
	}
	s.dingtalk.dropTools(row.ID)
	row.Status = "revoked"
	return row, nil
}

func (s *Service) resolveDingTalkAccount(ctx context.Context, workspaceID, triggeredBy pgtype.UUID, scope string) (account, db.DingtalkAppConnection, error) {
	if s.dingtalk == nil {
		return account{}, db.DingtalkAppConnection{}, ErrAccountMissing
	}
	var owner pgtype.UUID
	switch scope {
	case ScopeTeam:
		owner = workspaceID
	case ScopePersonal:
		if !triggeredBy.Valid {
			return account{}, db.DingtalkAppConnection{}, ErrAccountMissing
		}
		owner = triggeredBy
	default:
		return account{}, db.DingtalkAppConnection{}, ErrAccountMissing
	}
	row, err := s.q.GetActiveDingTalkAppConnection(ctx, db.GetActiveDingTalkAppConnectionParams{
		AppSlug: DingTalkAppSlug, Scope: scope, OwnerID: owner, WorkspaceID: workspaceID,
	})
	if err != nil {
		return account{}, db.DingtalkAppConnection{}, ErrAccountMissing
	}
	acct := account{scope: scope, connectionID: row.ID, dingtalk: true}
	if scope == ScopePersonal {
		acct.owner = triggeredBy
	}
	return acct, row, nil
}

func (s *Service) dingtalkTokenFresh(row db.DingtalkAppConnection) bool {
	return len(row.AccessToken) > 0 && (!row.ExpiresAt.Valid || row.ExpiresAt.Time.After(s.now().Add(dingtalkRefreshSkew)))
}

func (s *Service) dingtalkAccessToken(ctx context.Context, id pgtype.UUID, authVersion int64, stale string) (string, db.DingtalkAppConnection, error) {
	row, err := s.q.GetDingTalkAppConnection(ctx, id)
	if err != nil || row.Status != "active" {
		return "", row, ErrAccountMissing
	}
	if row.AuthVersion != authVersion {
		return "", row, errDingTalkAuthorizationChanged
	}
	if stale == "" && s.dingtalkTokenFresh(row) {
		if plain, err := s.dingtalk.box.Open(row.AccessToken); err == nil && len(plain) > 0 {
			return string(plain), row, nil
		}
	}
	return s.refreshDingTalkToken(ctx, id, authVersion, stale)
}

func (s *Service) refreshDingTalkToken(ctx context.Context, id pgtype.UUID, authVersion int64, stale string) (string, db.DingtalkAppConnection, error) {
	tx, err := s.dingtalk.db.Begin(ctx)
	if err != nil {
		return "", db.DingtalkAppConnection{}, err
	}
	defer tx.Rollback(ctx)
	qtx := s.q.WithTx(tx)
	row, err := qtx.LockDingTalkAppConnection(ctx, id)
	if err != nil || row.Status != "active" {
		return "", row, ErrAccountMissing
	}
	if row.AuthVersion != authVersion {
		return "", row, errDingTalkAuthorizationChanged
	}
	if current, err := s.dingtalk.box.Open(row.AccessToken); err == nil && len(current) > 0 && string(current) != stale && s.dingtalkTokenFresh(row) {
		return string(current), row, tx.Commit(ctx)
	}
	expire := func(reason string) (string, db.DingtalkAppConnection, error) {
		slog.InfoContext(ctx, "connectedapps: dingtalk account sign-in expired",
			"connection_id", util.UUIDToString(row.ID), "scope", row.Scope, "reason", reason)
		if err := qtx.SetDingTalkAppConnectionStatus(ctx, db.SetDingTalkAppConnectionStatusParams{ID: row.ID, Status: "expired"}); err != nil {
			return "", row, err
		}
		if err := tx.Commit(ctx); err != nil {
			return "", row, err
		}
		return "", row, ErrAccountMissing
	}
	refreshBytes, err := s.dingtalk.box.Open(row.RefreshToken)
	if err != nil || len(refreshBytes) == 0 {
		return expire("no_refresh_token")
	}
	var clientSecret string
	if row.AuthMode == dingtalkAuthModeManual {
		secretBytes, err := s.dingtalk.box.Open(row.ClientSecret)
		if err != nil || len(secretBytes) == 0 {
			return expire("client_secret_missing")
		}
		clientSecret = string(secretBytes)
	}
	saveCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), dingtalkRefreshTimeout)
	defer cancel()
	tok, err := s.dingtalk.upstream.RefreshToken(saveCtx, row.AuthMode, row.ClientID, clientSecret, string(refreshBytes))
	if err != nil {
		return "", row, fmt.Errorf("connectedapps: dingtalk refresh token: %w", err)
	}
	if tok.AccessToken == "" {
		if dingtalkRefreshTerminal(tok.Error) {
			return expire("refresh_rejected:" + tok.Error)
		}
		return "", row, fmt.Errorf("connectedapps: dingtalk refresh failed: %s", firstNonEmpty(tok.ErrorDesc, tok.Error))
	}
	sealedAccess, err := s.dingtalk.box.Seal([]byte(tok.AccessToken))
	if err != nil {
		return "", row, err
	}
	nextRefresh := row.RefreshToken
	if tok.RefreshToken != "" {
		if nextRefresh, err = s.dingtalk.box.Seal([]byte(tok.RefreshToken)); err != nil {
			return "", row, err
		}
	}
	nextRefreshExp := row.RefreshExpiresAt
	if tok.RefreshExpiresIn > 0 {
		nextRefreshExp = expiry(s.now(), int64(tok.RefreshExpiresIn))
	}
	if err := qtx.UpdateDingTalkAppConnectionTokens(saveCtx, db.UpdateDingTalkAppConnectionTokensParams{
		ID:               row.ID,
		AccessToken:      sealedAccess,
		RefreshToken:     nextRefresh,
		ExpiresAt:        expiry(s.now(), int64(tok.ExpiresIn)),
		RefreshExpiresAt: nextRefreshExp,
	}); err != nil {
		return "", row, err
	}
	if err := tx.Commit(saveCtx); err != nil {
		return "", row, err
	}
	row.AccessToken, row.RefreshToken = sealedAccess, nextRefresh
	return tok.AccessToken, row, nil
}

func dingtalkRefreshTerminal(reason string) bool {
	switch reason {
	case "invalid_grant", "expired_token", "invalid_client", "unauthorized_client", "access_denied", "invalid_refresh_token":
		return true
	}
	return false
}

// dingtalkToolEntry is one tool with its source service and remote name.
type dingtalkToolEntry struct {
	Tool       sdk.Tool
	Server     DingTalkServer
	RemoteName string
}

func dingtalkSlugPart(s string) string {
	s = strings.ToUpper(strings.TrimSpace(s))
	var b strings.Builder
	for _, r := range s {
		switch {
		case r >= 'A' && r <= 'Z', r >= '0' && r <= '9':
			b.WriteRune(r)
		default:
			b.WriteByte('_')
		}
	}
	return strings.Trim(b.String(), "_")
}

func dingtalkServerSlugPrefix(serverID string) string {
	return "DINGTALK_" + dingtalkSlugPart(serverID) + "_"
}

func dingtalkToolSlug(serverID, remoteName string) string {
	return dingtalkServerSlugPrefix(serverID) + dingtalkSlugPart(remoteName)
}

// dingtalkEntries lists the tools servers offer to the account in row, from the
// cache where it is current. retry reports that nothing could be listed and a
// refreshed token may help; lastTry says the caller will not do that again.
func (s *Service) dingtalkEntries(ctx context.Context, row db.DingtalkAppConnection, token string, servers []DingTalkServer, lastTry bool) (entries []dingtalkToolEntry, retry bool, err error) {
	d := s.dingtalk
	now := s.now()
	lists := make([]dingtalkServerTools, len(servers))
	asked := make([]bool, len(servers))
	failed := make([]error, len(servers))
	fetchCtx, cancel := context.WithTimeout(ctx, d.fetchWindow)
	defer cancel()
	var wg sync.WaitGroup
	for i, srv := range servers {
		d.mu.Lock()
		lists[i] = d.tools[dingtalkToolCacheKey(row, srv.ID)]
		d.mu.Unlock()
		if lists[i].current(now) {
			continue
		}
		asked[i] = true
		wg.Add(1)
		go func(i int, srv DingTalkServer) {
			defer wg.Done()
			tools, err := d.upstream.ListTools(fetchCtx, srv.Endpoint, token)
			if err != nil {
				slog.Warn("connectedapps: dingtalk tools/list failed", "server", srv.ID, "error", err)
				lists[i].failedAt, lists[i].err, failed[i] = s.now(), err, err
				return
			}
			lists[i] = dingtalkServerTools{at: s.now(), tools: tools}
		}(i, srv)
	}
	wg.Wait()

	for i, srv := range servers {
		for _, t := range lists[i].tools {
			entries = append(entries, dingtalkToolEntry{
				Tool: sdk.Tool{
					Slug:            dingtalkToolSlug(srv.ID, t.Name),
					Name:            t.Name,
					Description:     t.Description,
					InputParameters: t.InputSchema,
					Tags:            t.Tags,
					Toolkit:         sdk.Toolkit{Slug: DingTalkAppSlug, Name: DingTalkAppName},
				},
				Server:     srv,
				RemoteName: t.Name,
			})
		}
		if err == nil {
			err = lists[i].err
		}
		retry = retry || dingtalkListRetryable(failed[i])
	}
	retry = retry && len(entries) == 0 && !lastTry

	d.mu.Lock()
	for key, cached := range d.tools {
		if cached.unused(now) {
			delete(d.tools, key)
		}
	}
	for i, srv := range servers {
		// A refused token says nothing about the service, a caller that gave up
		// says nothing either, and an error about to be retried is not settled.
		fail := failed[i]
		if !asked[i] || fail != nil &&
			(dingtalkAuthRejected(fail) || ctx.Err() != nil || retry && dingtalkListRetryable(fail)) {
			continue
		}
		d.tools[dingtalkToolCacheKey(row, srv.ID)] = lists[i]
	}
	d.mu.Unlock()

	if len(entries) == 0 && err != nil {
		return nil, retry, err
	}
	sort.SliceStable(entries, func(i, j int) bool { return entries[i].Tool.Slug < entries[j].Tool.Slug })
	return entries, false, nil
}

// dingtalkEntriesForAccount resolves the connected account and lists the tools
// of servers, refreshing the access token once if the DingTalk gateway answers
// with an error.
func (s *Service) dingtalkEntriesForAccount(ctx context.Context, workspaceID, triggeredBy pgtype.UUID, scope string, servers []DingTalkServer) ([]dingtalkToolEntry, account, db.DingtalkAppConnection, error) {
	acct, row, err := s.resolveDingTalkAccount(ctx, workspaceID, triggeredBy, scope)
	if err != nil {
		return nil, acct, row, err
	}
	token, row, err := s.dingtalkAccessToken(ctx, acct.connectionID, row.AuthVersion, "")
	if err != nil {
		return nil, acct, row, err
	}
	entries, retry, err := s.dingtalkEntries(ctx, row, token, servers, false)
	if err == nil || !retry {
		return entries, acct, row, err
	}
	refreshed, nextRow, refreshErr := s.refreshDingTalkToken(ctx, acct.connectionID, row.AuthVersion, token)
	if errors.Is(refreshErr, ErrAccountMissing) {
		return nil, acct, row, refreshErr
	}
	if refreshErr != nil {
		return nil, acct, row, err
	}
	entries, _, err = s.dingtalkEntries(ctx, nextRow, refreshed, servers, true)
	return entries, acct, nextRow, err
}

// ListDingTalkTools lists every tool the connected DingTalk account can use.
func (s *Service) ListDingTalkTools(ctx context.Context, workspaceID, triggeredBy pgtype.UUID, scope string) ([]sdk.Tool, error) {
	if s.dingtalk == nil {
		return nil, ErrAccountMissing
	}
	entries, _, _, err := s.dingtalkEntriesForAccount(ctx, workspaceID, triggeredBy, scope, s.dingtalk.servers)
	if err != nil {
		return nil, err
	}
	out := make([]sdk.Tool, 0, len(entries))
	for _, e := range entries {
		out = append(out, e.Tool)
	}
	return out, nil
}

func (s *Service) dingtalkFindTool(entries []dingtalkToolEntry, toolSlug string) (dingtalkToolEntry, bool) {
	for _, e := range entries {
		if strings.EqualFold(e.Tool.Slug, toolSlug) {
			return e, true
		}
	}
	return dingtalkToolEntry{}, false
}

// DingTalkTool returns one tool of the connected DingTalk account.
func (s *Service) DingTalkTool(ctx context.Context, workspaceID, triggeredBy pgtype.UUID, scope, toolSlug string) (sdk.Tool, error) {
	entry, err := s.dingtalkEntryForAccount(ctx, workspaceID, triggeredBy, scope, toolSlug)
	if err != nil {
		return sdk.Tool{}, err
	}
	return entry.Tool, nil
}

// CallDingTalkTool executes one tool of the connected DingTalk account through
// the DingTalk MCP gateway. The call is repeated, once and with a refreshed
// token, only when DingTalk refused the token; after a timeout or any other
// error the first call may already have sent or changed something.
func (s *Service) CallDingTalkTool(ctx context.Context, acct account, toolSlug string, args map[string]any) (json.RawMessage, error) {
	if s.dingtalk == nil || !acct.dingtalk {
		return nil, ErrAccountMissing
	}
	row, err := s.q.GetDingTalkAppConnection(ctx, acct.connectionID)
	if err != nil || row.Status != "active" {
		return nil, ErrAccountMissing
	}
	entry, err := s.dingtalkEntryForAccount(ctx, row.WorkspaceID, acct.owner, acct.scope, toolSlug)
	if err != nil {
		return nil, err
	}
	token, _, err := s.dingtalkAccessToken(ctx, acct.connectionID, row.AuthVersion, "")
	if err != nil {
		return nil, err
	}
	raw, err := s.dingtalk.upstream.CallTool(ctx, entry.Server.Endpoint, token, entry.RemoteName, args)
	if !dingtalkAuthRejected(err) {
		return raw, err
	}
	refreshed, nextRow, refreshErr := s.refreshDingTalkToken(ctx, acct.connectionID, row.AuthVersion, token)
	if errors.Is(refreshErr, ErrAccountMissing) {
		return nil, refreshErr
	}
	if refreshErr != nil {
		return nil, err
	}
	raw, err = s.dingtalk.upstream.CallTool(ctx, entry.Server.Endpoint, refreshed, entry.RemoteName, args)
	if dingtalkAuthRejected(err) {
		return nil, s.expireRejectedDingTalkToken(ctx, nextRow, err)
	}
	return raw, err
}

// dingtalkToolResultError inspects a raw MCP tools/call result for isError and
// returns its text content, if any.
func dingtalkToolResultError(raw json.RawMessage) (bool, string) {
	var res struct {
		IsError bool `json:"isError"`
		Content []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
	}
	if err := json.Unmarshal(raw, &res); err != nil {
		return false, ""
	}
	if !res.IsError {
		return false, ""
	}
	var parts []string
	for _, c := range res.Content {
		if strings.TrimSpace(c.Text) != "" {
			parts = append(parts, c.Text)
		}
	}
	return true, strings.Join(parts, "\n")
}
