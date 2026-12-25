// Package openconnector adapts the self-hosted OpenConnector gateway
// (https://github.com/oomol-lab/open-connector) to the SDK surface that the
// Connected Apps service consumes. It is an alternative to the hosted Composio
// backend: the same handlers, gateway, rules and UI run, while accounts,
// catalog and tool execution live in a self-hosted OpenConnector runtime.
package openconnector

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"sort"
	"strings"
	"sync"
	"time"

	sdk "github.com/multica-ai/multica/server/pkg/composio"
)

// toolkitMapping binds one Multica app slug to an OpenConnector provider
// service.
type toolkitMapping struct {
	Slug    string
	Service string
	Name    string
}

// preferredMappings pins the Multica-facing slugs and names of the apps shown
// in the Apps page's common section, in catalog order. Every other provider
// OpenConnector supports is exposed dynamically using its service name as the
// slug (see mappingsFor).
var preferredMappings = []toolkitMapping{
	{Slug: "ones", Service: "ones", Name: "Ones"},
	{Slug: "confluence", Service: "confluence", Name: "Confluence"},
	{Slug: "jira", Service: "jira", Name: "Jira"},
	{Slug: "dingtalk", Service: "dingtalk_mcp", Name: "DingTalk"},
}

func slugForService(service string) string {
	return strings.ToLower(strings.TrimSpace(service))
}

// mappingsFor builds the ordered catalog mappings: the preferred apps first in
// their pinned order, then every remaining provider sorted by display name.
func mappingsFor(providers map[string]providerInfo) []toolkitMapping {
	out := make([]toolkitMapping, 0, len(providers))
	usedSlug := make(map[string]bool, len(providers))
	usedService := make(map[string]bool, len(preferredMappings))
	for _, m := range preferredMappings {
		if _, ok := providers[m.Service]; !ok {
			continue
		}
		out = append(out, m)
		usedSlug[m.Slug] = true
		usedService[m.Service] = true
	}
	rest := make([]toolkitMapping, 0, len(providers))
	for service, p := range providers {
		if usedService[service] {
			continue
		}
		slug := slugForService(service)
		if slug == "" || usedSlug[slug] {
			continue
		}
		usedSlug[slug] = true
		name := strings.TrimSpace(p.DisplayName)
		if name == "" {
			name = service
		}
		rest = append(rest, toolkitMapping{Slug: slug, Service: service, Name: name})
	}
	sort.Slice(rest, func(i, j int) bool {
		li, lj := strings.ToLower(rest[i].Name), strings.ToLower(rest[j].Name)
		if li != lj {
			return li < lj
		}
		return rest[i].Slug < rest[j].Slug
	})
	return append(out, rest...)
}

// connectionNamePrefix namespaces OpenConnector connections created for
// Multica owners (users or workspaces). OpenConnector connection names match
// ^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$.
const connectionNamePrefix = "mu-"

// ConnectionName returns the OpenConnector connection name for a Multica
// owner id (a user UUID, or "ws_<workspaceUUID>" for a team account).
func ConnectionName(ownerID string) string {
	return connectionNamePrefix + strings.TrimSpace(ownerID)
}

func ownerFromConnectionName(name string) (string, bool) {
	if !strings.HasPrefix(name, connectionNamePrefix) {
		return "", false
	}
	owner := strings.TrimPrefix(name, connectionNamePrefix)
	return owner, owner != ""
}

// Options configures a Client.
type Options struct {
	// BaseURL is the OpenConnector runtime root, e.g. "http://open-connector:3000".
	BaseURL string
	// AdminToken authenticates /api/* and /v1/connections management calls.
	AdminToken string
	// RuntimeToken authenticates /v1 catalog and action execution calls.
	RuntimeToken string
	// StateSecret signs the connect-form token carried in the browser redirect.
	StateSecret []byte
	// PublicBaseURL is the public origin of this Multica API, used to build the
	// hosted connect form URL. Defaults to the origin of the callback URL.
	PublicBaseURL string
	HTTPClient    *http.Client
	Now           func() time.Time
}

// Client implements the Composio SDK interfaces over the OpenConnector HTTP API.
type Client struct {
	baseURL      string
	adminToken   string
	runtimeToken string
	secret       []byte
	publicBase   string
	http         *http.Client
	now          func() time.Time

	mu          sync.Mutex
	providers   map[string]providerInfo
	mappings    []toolkitMapping
	providersAt time.Time
	actions     map[string]actionInfo // toolkit slug -> cached actions
}

type providerInfo struct {
	Service     string
	DisplayName string
	IconURL     string
	AuthTypes   []string
	Categories  []providerCategory
}

type providerCategory struct {
	ID          string `json:"id"`
	DisplayName string `json:"displayName"`
}

// NewClient returns a Client. Empty BaseURL is rejected.
func NewClient(opts Options) (*Client, error) {
	base := strings.TrimRight(strings.TrimSpace(opts.BaseURL), "/")
	if base == "" {
		return nil, errors.New("openconnector: BaseURL is required")
	}
	hc := opts.HTTPClient
	if hc == nil {
		hc = &http.Client{Timeout: 30 * time.Second}
	}
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	return &Client{
		baseURL:      base,
		adminToken:   strings.TrimSpace(opts.AdminToken),
		runtimeToken: strings.TrimSpace(opts.RuntimeToken),
		secret:       opts.StateSecret,
		publicBase:   strings.TrimRight(strings.TrimSpace(opts.PublicBaseURL), "/"),
		http:         hc,
		now:          now,
		providers:    map[string]providerInfo{},
	}, nil
}

// FromEnv builds a Client from OPEN_CONNECTOR_* variables.
func FromEnv(stateSecret []byte, publicBase string) (*Client, error) {
	base := strings.TrimSpace(os.Getenv("OPEN_CONNECTOR_URL"))
	if base == "" {
		return nil, errors.New("openconnector: OPEN_CONNECTOR_URL is not set")
	}
	return NewClient(Options{
		BaseURL:       base,
		AdminToken:    os.Getenv("OPEN_CONNECTOR_ADMIN_TOKEN"),
		RuntimeToken:  os.Getenv("OPEN_CONNECTOR_RUNTIME_TOKEN"),
		StateSecret:   stateSecret,
		PublicBaseURL: publicBase,
	})
}

type envelope struct {
	Success   bool            `json:"success"`
	Message   string          `json:"message"`
	Data      json.RawMessage `json:"data"`
	ErrorCode string          `json:"errorCode"`
}

func (c *Client) request(ctx context.Context, method, path, token string, body any, out any) error {
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return fmt.Errorf("openconnector: encode %s: %w", path, err)
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, reader)
	if err != nil {
		return fmt.Errorf("openconnector: build %s: %w", path, err)
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("openconnector: %s %s: %w", method, path, err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return fmt.Errorf("openconnector: read %s: %w", path, err)
	}
	if resp.StatusCode >= 400 {
		msg := strings.TrimSpace(string(raw))
		var env envelope
		if json.Unmarshal(raw, &env) == nil && env.Message != "" {
			msg = env.Message
		}
		apiErr := &sdk.APIError{HTTPStatus: resp.StatusCode, Message: msg, RawBody: raw}
		return apiErr
	}
	if out != nil {
		if err := json.Unmarshal(raw, out); err != nil {
			return fmt.Errorf("openconnector: decode %s: %w", path, err)
		}
	}
	return nil
}

// requestEnvelope performs a runtime call and unwraps the {success,data}
// envelope, returning the API's error message when success is false.
func (c *Client) requestEnvelope(ctx context.Context, method, path, token string, body any, out any) error {
	var env envelope
	if err := c.request(ctx, method, path, token, body, &env); err != nil {
		return err
	}
	if !env.Success {
		msg := env.Message
		if msg == "" {
			msg = "request failed"
		}
		return &sdk.APIError{HTTPStatus: http.StatusBadGateway, Message: msg, Slug: env.ErrorCode}
	}
	if out != nil && len(env.Data) > 0 {
		if err := json.Unmarshal(env.Data, out); err != nil {
			return fmt.Errorf("openconnector: decode %s data: %w", path, err)
		}
	}
	return nil
}

func (c *Client) runtimeProviders(ctx context.Context) (map[string]providerInfo, error) {
	c.mu.Lock()
	if len(c.providers) > 0 && c.now().Before(c.providersAt.Add(5*time.Minute)) {
		out := make(map[string]providerInfo, len(c.providers))
		for k, v := range c.providers {
			out[k] = v
		}
		c.mu.Unlock()
		return out, nil
	}
	c.mu.Unlock()

	// Fetch every provider OpenConnector supports; the catalog exposes all of
	// them, not just the preferred apps.
	var list []struct {
		Service     string             `json:"service"`
		DisplayName string             `json:"displayName"`
		IconURL     string             `json:"iconUrl"`
		AuthTypes   []string           `json:"authTypes"`
		Categories  []providerCategory `json:"categories"`
	}
	if err := c.requestEnvelope(ctx, http.MethodGet, "/v1/providers", c.runtimeToken, nil, &list); err != nil {
		return nil, err
	}
	out := map[string]providerInfo{}
	for _, p := range list {
		service := strings.TrimSpace(p.Service)
		if service == "" {
			continue
		}
		out[service] = providerInfo{
			Service:     service,
			DisplayName: p.DisplayName,
			IconURL:     p.IconURL,
			AuthTypes:   p.AuthTypes,
			Categories:  p.Categories,
		}
	}
	c.mu.Lock()
	c.providers = out
	c.mappings = mappingsFor(out)
	c.providersAt = c.now()
	c.mu.Unlock()
	return out, nil
}

// allMappings returns the current provider mappings in catalog order.
func (c *Client) allMappings(ctx context.Context) ([]toolkitMapping, error) {
	if _, err := c.runtimeProviders(ctx); err != nil {
		return nil, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]toolkitMapping, len(c.mappings))
	copy(out, c.mappings)
	return out, nil
}

// mappingForSlug resolves one app slug to its OpenConnector provider.
func (c *Client) mappingForSlug(ctx context.Context, slug string) (toolkitMapping, bool, error) {
	slug = strings.ToLower(strings.TrimSpace(slug))
	if slug == "" {
		return toolkitMapping{}, false, nil
	}
	list, err := c.allMappings(ctx)
	if err != nil {
		return toolkitMapping{}, false, err
	}
	for _, m := range list {
		if m.Slug == slug {
			return m, true, nil
		}
	}
	return toolkitMapping{}, false, nil
}

// AppName returns the display name for slug, falling back to the slug itself.
func (c *Client) AppName(ctx context.Context, slug string) string {
	if m, ok, err := c.mappingForSlug(ctx, slug); err == nil && ok {
		return m.Name
	}
	return slug
}

func authSchemeFor(p providerInfo) string {
	if acceptsCredentials(p) {
		return "API_KEY"
	}
	return "OAUTH2"
}

func toolkitFromProvider(m toolkitMapping, p providerInfo) sdk.Toolkit {
	name := m.Name
	if name == "" {
		name = p.DisplayName
	}
	tk := sdk.Toolkit{
		Slug:        m.Slug,
		Name:        name,
		LogoURL:     p.IconURL,
		AuthSchemes: []string{authSchemeFor(p)},
	}
	if len(p.Categories) > 0 {
		cats := make([]any, 0, len(p.Categories))
		for _, cat := range p.Categories {
			cats = append(cats, map[string]any{"id": cat.ID, "name": cat.DisplayName})
		}
		tk.Meta = map[string]any{"categories": cats}
	}
	return tk
}

// ---- Composio SDK interface -----------------------------------------------

// ListToolkits returns every OpenConnector provider in catalog order, with the
// preferred apps pinned first.
func (c *Client) ListToolkits(ctx context.Context, _ sdk.ListToolkitsRequest) (*sdk.ListToolkitsResponse, error) {
	mappings, err := c.allMappings(ctx)
	if err != nil {
		return nil, err
	}
	providers, err := c.runtimeProviders(ctx)
	if err != nil {
		return nil, err
	}
	items := make([]sdk.Toolkit, 0, len(mappings))
	for _, m := range mappings {
		p, ok := providers[m.Service]
		if !ok {
			continue
		}
		items = append(items, toolkitFromProvider(m, p))
	}
	return &sdk.ListToolkitsResponse{Items: items, TotalItems: len(items)}, nil
}

// GetToolkit returns one OpenConnector provider as a toolkit.
func (c *Client) GetToolkit(ctx context.Context, slug string) (*sdk.Toolkit, error) {
	m, ok, err := c.mappingForSlug(ctx, slug)
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, &sdk.APIError{HTTPStatus: http.StatusNotFound, Message: "toolkit not found"}
	}
	providers, err := c.runtimeProviders(ctx)
	if err != nil {
		return nil, err
	}
	p, ok := providers[m.Service]
	if !ok {
		return nil, &sdk.APIError{HTTPStatus: http.StatusNotFound, Message: "toolkit not found"}
	}
	tk := toolkitFromProvider(m, p)
	return &tk, nil
}

// ListAuthConfigs returns one synthetic, always-enabled auth config per
// toolkit members can connect with credentials; an app is offered only when it
// has one, so OAuth-only providers stay out of the catalog. OpenConnector keeps credentials per connection, not per auth
// config, so the id just carries the slug.
func (c *Client) ListAuthConfigs(ctx context.Context, req sdk.ListAuthConfigsRequest) (*sdk.ListAuthConfigsResponse, error) {
	mappings, err := c.allMappings(ctx)
	if err != nil {
		return nil, err
	}
	providers, err := c.runtimeProviders(ctx)
	if err != nil {
		return nil, err
	}
	allow := map[string]bool{}
	for _, s := range req.ToolkitSlugs {
		allow[strings.ToLower(strings.TrimSpace(s))] = true
	}
	items := []sdk.AuthConfig{}
	for _, m := range mappings {
		p, ok := providers[m.Service]
		if !ok {
			continue
		}
		if len(allow) > 0 && !allow[m.Slug] {
			continue
		}
		if !acceptsCredentials(p) {
			continue
		}
		items = append(items, sdk.AuthConfig{
			ID:            authConfigID(m.Slug),
			Name:          m.Name,
			Toolkit:       sdk.Toolkit{Slug: m.Slug, Name: m.Name},
			AuthScheme:    authSchemeFor(p),
			Status:        "ENABLED",
			LastUpdatedAt: c.now().UTC().Format(time.RFC3339),
		})
	}
	return &sdk.ListAuthConfigsResponse{Items: items, TotalItems: len(items)}, nil
}

// authConfigID encodes the app slug in the synthetic auth config id.
func authConfigID(slug string) string { return "oc:" + slug }

func slugFromAuthConfigID(id string) (string, bool) {
	slug, ok := strings.CutPrefix(id, "oc:")
	if !ok || slug == "" {
		return "", false
	}
	return slug, true
}

// CreateManagedAuthConfig and CreateCustomAuthConfig are no-ops: the
// synthetic auth config already exists for every toolkit members can connect.
func (c *Client) CreateManagedAuthConfig(ctx context.Context, toolkitSlug string) (string, error) {
	slug := strings.ToLower(strings.TrimSpace(toolkitSlug))
	if ok, err := c.connectable(ctx, slug); err != nil {
		return "", err
	} else if !ok {
		return "", &sdk.APIError{HTTPStatus: http.StatusNotFound, Message: "toolkit not found or not connectable with credentials"}
	}
	return authConfigID(slug), nil
}

// CreateCustomAuthConfig implements the customAuthCreator seam.
func (c *Client) CreateCustomAuthConfig(ctx context.Context, toolkitSlug, _, _ string) (string, error) {
	return c.CreateManagedAuthConfig(ctx, toolkitSlug)
}

// CreateLink returns the URL of Multica's own credential form for this app,
// carrying a signed token that names the app, owner and the original callback.
func (c *Client) CreateLink(ctx context.Context, req sdk.CreateLinkRequest) (*sdk.CreateLinkResponse, error) {
	slug, ok := slugFromAuthConfigID(req.AuthConfigID)
	if !ok {
		return nil, &sdk.APIError{HTTPStatus: http.StatusBadRequest, Message: "unknown auth config"}
	}
	if ok, err := c.connectable(ctx, slug); err != nil {
		return nil, err
	} else if !ok {
		return nil, &sdk.APIError{HTTPStatus: http.StatusBadRequest, Message: "unknown auth config"}
	}
	if strings.TrimSpace(req.UserID) == "" || strings.TrimSpace(req.CallbackURL) == "" {
		return nil, errors.New("openconnector: CreateLink: UserID and CallbackURL are required")
	}
	token, err := c.SignConnectToken(ConnectClaims{
		Slug:     slug,
		OwnerID:  req.UserID,
		Callback: req.CallbackURL,
		Exp:      c.now().Add(connectTokenTTL).Unix(),
	})
	if err != nil {
		return nil, err
	}
	base := c.publicBase
	if base == "" {
		parsed, perr := url.Parse(req.CallbackURL)
		if perr != nil || parsed.Scheme == "" || parsed.Host == "" {
			return nil, errors.New("openconnector: cannot resolve public base URL")
		}
		base = parsed.Scheme + "://" + parsed.Host
	}
	return &sdk.CreateLinkResponse{
		RedirectURL: base + ConnectFormPath + "?t=" + url.QueryEscape(token),
	}, nil
}

// ListConnectedAccounts maps OpenConnector connections to Composio connected
// accounts. Only connections created by Multica (connectionName prefix "mu-")
// are visible.
func (c *Client) ListConnectedAccounts(ctx context.Context, req sdk.ListConnectedAccountsRequest) (*sdk.ListConnectedAccountsResponse, error) {
	conns, err := c.listConnections(ctx)
	if err != nil {
		return nil, err
	}
	mappings, err := c.allMappings(ctx)
	if err != nil {
		return nil, err
	}
	byService := make(map[string]toolkitMapping, len(mappings))
	for _, m := range mappings {
		byService[m.Service] = m
	}
	idFilter := toSet(req.ConnectedAccountIDs)
	userFilter := toSet(req.UserIDs)
	toolkitFilter := toSetNormalized(req.ToolkitSlugs)
	authFilter := toSet(req.AuthConfigIDs)

	items := []sdk.ConnectedAccount{}
	for _, conn := range conns {
		m, ok := byService[conn.Service]
		if !ok || conn.Virtual {
			continue
		}
		owner, ok := ownerFromConnectionName(conn.ConnectionName)
		if !ok {
			continue
		}
		slug := m.Slug
		if len(toolkitFilter) > 0 && !toolkitFilter[slug] {
			continue
		}
		if len(authFilter) > 0 && !authFilter[authConfigID(slug)] {
			continue
		}
		if len(userFilter) > 0 && !userFilter[owner] {
			continue
		}
		if len(idFilter) > 0 && !idFilter[conn.ID] {
			continue
		}
		status := "INACTIVE"
		if conn.Configured {
			status = "ACTIVE"
		}
		items = append(items, sdk.ConnectedAccount{
			ID:     conn.ID,
			UserID: owner,
			AuthConfig: sdk.AuthConfigRef{
				ID:         authConfigID(slug),
				AuthScheme: "API_KEY",
			},
			Toolkit: sdk.Toolkit{Slug: slug},
			Status:  status,
		})
	}
	return &sdk.ListConnectedAccountsResponse{Items: items, TotalItems: len(items)}, nil
}

type connectionSummary struct {
	ID             string `json:"id"`
	Service        string `json:"service"`
	ConnectionName string `json:"connectionName"`
	AuthType       string `json:"authType"`
	Configured     bool   `json:"configured"`
	Virtual        bool   `json:"virtual"`
	Default        bool   `json:"default"`
	Profile        struct {
		AccountID   string `json:"accountId"`
		DisplayName string `json:"displayName"`
	} `json:"profile"`
}

func (c *Client) listConnections(ctx context.Context) ([]connectionSummary, error) {
	var conns []connectionSummary
	if err := c.request(ctx, http.MethodGet, "/api/connections", c.adminToken, nil, &conns); err != nil {
		return nil, err
	}
	return conns, nil
}

// RevokeConnection is a no-op: OpenConnector local connections hold no
// revocable OAuth grant at the gateway; delete removes the stored credential.
func (c *Client) RevokeConnection(_ context.Context, _ string) error { return nil }

// DeleteConnectedAccount removes the OpenConnector connection behind id.
// A missing connection is treated as already deleted.
func (c *Client) DeleteConnectedAccount(ctx context.Context, connectedAccountID string) error {
	conns, err := c.listConnections(ctx)
	if err != nil {
		return err
	}
	for _, conn := range conns {
		if conn.ID != connectedAccountID {
			continue
		}
		body := map[string]any{"connectionName": conn.ConnectionName}
		if err := c.request(ctx, http.MethodDelete, "/api/connections/"+url.PathEscape(conn.Service), c.adminToken, body, nil); err != nil {
			var apiErr *sdk.APIError
			if errors.As(err, &apiErr) && apiErr.IsNotFound() {
				return nil
			}
			return err
		}
		return nil
	}
	return nil
}

// CreateSession returns an empty session: Connected Apps reach tools through
// the Multica MCP gateway, not a vendor-hosted session URL.
func (c *Client) CreateSession(_ context.Context, _ sdk.CreateSessionRequest) (*sdk.CreateSessionResponse, error) {
	return &sdk.CreateSessionResponse{}, nil
}

// MCPAuthHeaders returns no headers; no vendor MCP session is exposed.
func (c *Client) MCPAuthHeaders() map[string]string { return map[string]string{} }

// ---- ToolSDK interface ----------------------------------------------------

type actionInfo struct {
	ID            string         `json:"id"`
	Service       string         `json:"service"`
	Name          string         `json:"name"`
	Description   string         `json:"description"`
	OperationType string         `json:"operationType"`
	InputSchema   map[string]any `json:"inputSchema"`
}

func toolSlugFor(slug, name string) string {
	return strings.ToUpper(slug + "_" + name)
}

func actionInfoToTool(m toolkitMapping, a actionInfo) sdk.Tool {
	desc := a.Description
	if desc == "" {
		desc = a.Name
	}
	// The classifier reads MCP hints, not operation types. Only the exact value
	// "read" is trusted to make a tool available to read-only agents.
	tags := []string{}
	if a.OperationType == "read" {
		tags = append(tags, "readOnlyHint")
	}
	return sdk.Tool{
		Slug:            toolSlugFor(m.Slug, a.Name),
		Name:            a.Name,
		Description:     desc,
		InputParameters: a.InputSchema,
		Tags:            tags,
		Toolkit:         sdk.Toolkit{Slug: m.Slug, Name: m.Name},
	}
}

func (c *Client) serviceActions(ctx context.Context, m toolkitMapping) ([]actionInfo, error) {
	q := url.Values{}
	q.Set("service", m.Service)
	var actions []actionInfo
	if err := c.requestEnvelope(ctx, http.MethodGet, "/v1/actions?"+q.Encode(), c.runtimeToken, nil, &actions); err != nil {
		return nil, err
	}
	return actions, nil
}

// ListTools returns the actions of the provider as tools.
func (c *Client) ListTools(ctx context.Context, req sdk.ListToolsRequest) (*sdk.ListToolsResponse, error) {
	m, ok, err := c.mappingForSlug(ctx, req.ToolkitSlug)
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, &sdk.APIError{HTTPStatus: http.StatusNotFound, Message: "toolkit not found"}
	}
	actions, err := c.serviceActions(ctx, m)
	if err != nil {
		return nil, err
	}
	items := make([]sdk.Tool, 0, len(actions))
	for _, a := range actions {
		items = append(items, actionInfoToTool(m, a))
	}
	return &sdk.ListToolsResponse{Items: items, TotalItems: len(items)}, nil
}

// GetTool finds one action by its Multica tool slug.
func (c *Client) GetTool(ctx context.Context, toolSlug string) (*sdk.Tool, error) {
	upper := strings.ToUpper(strings.TrimSpace(toolSlug))
	mappings, err := c.allMappings(ctx)
	if err != nil {
		return nil, err
	}
	candidates := make([]toolkitMapping, 0, 1)
	for _, m := range mappings {
		if strings.HasPrefix(upper, strings.ToUpper(m.Slug)+"_") {
			candidates = append(candidates, m)
		}
	}
	// Try the longest slug prefix first so "github_actions_*" wins over "github_*".
	sort.Slice(candidates, func(i, j int) bool { return len(candidates[i].Slug) > len(candidates[j].Slug) })
	for _, m := range candidates {
		actions, err := c.serviceActions(ctx, m)
		if err != nil {
			return nil, err
		}
		for _, a := range actions {
			tool := actionInfoToTool(m, a)
			if strings.EqualFold(tool.Slug, upper) {
				return &tool, nil
			}
		}
	}
	return nil, &sdk.APIError{HTTPStatus: http.StatusNotFound, Message: "tool not found"}
}

// ExecuteTool runs an action through the OpenConnector runtime against the
// connection named by req.ConnectedAccountID.
func (c *Client) ExecuteTool(ctx context.Context, toolSlug string, req sdk.ExecuteToolRequest) (*sdk.ExecuteToolResponse, error) {
	tool, err := c.GetTool(ctx, toolSlug)
	if err != nil {
		return nil, err
	}
	m, ok, err := c.mappingForSlug(ctx, tool.Toolkit.Slug)
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, &sdk.APIError{HTTPStatus: http.StatusNotFound, Message: "toolkit not found"}
	}
	actions, err := c.serviceActions(ctx, m)
	if err != nil {
		return nil, err
	}
	actionID := ""
	for _, a := range actions {
		if strings.EqualFold(toolSlugFor(m.Slug, a.Name), tool.Slug) {
			actionID = a.ID
			break
		}
	}
	if actionID == "" {
		return nil, &sdk.APIError{HTTPStatus: http.StatusNotFound, Message: "action not found"}
	}
	if strings.TrimSpace(req.ConnectedAccountID) == "" {
		return &sdk.ExecuteToolResponse{Successful: false, Error: "connection is not specified"}, nil
	}
	input := req.Arguments
	if input == nil {
		input = map[string]any{}
	}
	var out json.RawMessage
	body := map[string]any{"input": input}
	path := "/v1/actions/" + url.PathEscape(actionID)
	if err := c.requestWithAppID(ctx, http.MethodPost, path, c.runtimeToken, req.ConnectedAccountID, body, &out); err != nil {
		var apiErr *sdk.APIError
		if errors.As(err, &apiErr) {
			return &sdk.ExecuteToolResponse{Successful: false, Error: apiErr.Message}, nil
		}
		return nil, err
	}
	data := map[string]any{}
	if len(out) > 0 && string(out) != "null" {
		if err := json.Unmarshal(out, &data); err != nil {
			data = map[string]any{"result": json.RawMessage(out)}
		}
	}
	return &sdk.ExecuteToolResponse{Successful: true, Data: data}, nil
}

// requestWithAppID performs an envelope request pinned to one connection via
// the x-oo-connector-app-id header (stable connection id, never falling back
// to a default connection).
func (c *Client) requestWithAppID(ctx context.Context, method, path, token, appID string, body any, out *json.RawMessage) error {
	var env envelope
	if err := c.requestWithHeader(ctx, method, path, token, "x-oo-connector-app-id", appID, body, &env); err != nil {
		return err
	}
	if !env.Success {
		msg := env.Message
		if msg == "" {
			msg = "request failed"
		}
		return &sdk.APIError{HTTPStatus: http.StatusBadGateway, Message: msg, Slug: env.ErrorCode}
	}
	*out = env.Data
	return nil
}

func (c *Client) requestWithHeader(ctx context.Context, method, path, token, headerName, headerValue string, body any, out any) error {
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return fmt.Errorf("openconnector: encode %s: %w", path, err)
		}
		reader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, reader)
	if err != nil {
		return fmt.Errorf("openconnector: build %s: %w", path, err)
	}
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if headerName != "" && headerValue != "" {
		req.Header.Set(headerName, headerValue)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("openconnector: %s %s: %w", method, path, err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return fmt.Errorf("openconnector: read %s: %w", path, err)
	}
	if resp.StatusCode >= 400 {
		msg := strings.TrimSpace(string(raw))
		var env envelope
		if json.Unmarshal(raw, &env) == nil && env.Message != "" {
			msg = env.Message
		}
		return &sdk.APIError{HTTPStatus: resp.StatusCode, Message: msg, RawBody: raw}
	}
	if out != nil {
		if err := json.Unmarshal(raw, out); err != nil {
			return fmt.Errorf("openconnector: decode %s: %w", path, err)
		}
	}
	return nil
}

func toSet(items []string) map[string]bool {
	out := make(map[string]bool, len(items))
	for _, v := range items {
		if v != "" {
			out[v] = true
		}
	}
	return out
}

func toSetNormalized(items []string) map[string]bool {
	out := make(map[string]bool, len(items))
	for _, v := range items {
		if v = strings.ToLower(strings.TrimSpace(v)); v != "" {
			out[v] = true
		}
	}
	return out
}
