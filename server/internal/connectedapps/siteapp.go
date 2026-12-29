package connectedapps

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	composiointeg "github.com/multica-ai/multica/server/internal/integrations/composio"
	"github.com/multica-ai/multica/server/internal/relay"
	"github.com/multica-ai/multica/server/internal/util"
	sdk "github.com/multica-ai/multica/server/pkg/composio"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

// Native site apps (VTX-282): Ones, Confluence and SonarQube; VTX-295 adds
// Nexus, the internal dependency repository bridged through the relay station.
//
// A member connects one of these apps with the site address and their own
// domain account. The server signs in through the same built-in relay adapters
// the MCP integration uses (ones, ones-wiki, confluence, sonarqube, nexus),
// creates the service tokens those adapters issue and stores them sealed.
// Every tool call then runs through the adapter bundle — on the workspace
// relay station when the connection is bound to one, otherwise locally. Ones
// merges the official ONES MCP and the ones-mcp-plus wiki toolset into a
// single app.
const (
	SiteAppOnes       = "ones"
	SiteAppConfluence = "confluence"
	SiteAppSonarQube  = "sonarqube"
	SiteAppDevOps     = "devops"
	SiteAppRBT        = "rbt"
	SiteAppNexus      = "nexus"

	// siteProvisionTool is the synthetic adapter tool that signs in and creates
	// the service tokens for a site app. An older adapter bundle answers
	// JSON-RPC -32602, which the connect flow treats as unsupported and falls
	// back to a tools/list probe.
	siteProvisionTool = "site_provision"

	siteAppToolCacheTTL = 10 * time.Minute
	// siteAppPartialToolCacheTTL is how long an incomplete tool list is reused:
	// long enough for one search and call, short enough to recover soon.
	siteAppPartialToolCacheTTL = 30 * time.Second
	siteProvisionWindow        = 75 * time.Second
	siteMaxReplyBytes          = 2 << 20
)

// ErrSiteAppUnsupported means the app slug is not one of the native site apps.
var ErrSiteAppUnsupported = errors.New("connectedapps: unsupported site app")

// ErrSiteAppRelayUnavailable means the connection is bound to a relay that the
// deployment no longer allows to run the app adapter.
var ErrSiteAppRelayUnavailable = errors.New("connectedapps: relay unavailable for site app")

type siteAppSpec struct {
	Slug     string
	Name     string
	Category string
	// Host is the site the built-in adapter reaches. A member-entered site
	// address must name this host.
	Host string
	// Adapters are the relay adapter names behind this app, in call order.
	Adapters []string
}

var siteApps = []siteAppSpec{
	{Slug: SiteAppOnes, Name: "Ones", Category: "productivity", Host: "ones.poissonsoft.com", Adapters: []string{"ones", "ones-wiki"}},
	{Slug: SiteAppConfluence, Name: "Confluence", Category: "documents", Host: "wiki.poissonsoft.com", Adapters: []string{"confluence"}},
	{Slug: SiteAppSonarQube, Name: "SonarQube", Category: "developer_tools", Host: "sonar.poissonsoft.com", Adapters: []string{"sonarqube"}},
	{Slug: SiteAppDevOps, Name: "DevOps", Category: "developer_tools", Host: "devops.poissonsoft.com", Adapters: []string{"devops"}},
	{Slug: SiteAppRBT, Name: "RBT", Category: "developer_tools", Host: "rb.poissonsoft.com", Adapters: []string{"rbt"}},
	{Slug: SiteAppNexus, Name: "Nexus", Category: "developer_tools", Host: "nexus.poissonsoft.com", Adapters: []string{"nexus"}},
}

func siteAppBySlug(slug string) (siteAppSpec, bool) {
	slug = NormalizeSlug(slug)
	for _, spec := range siteApps {
		if spec.Slug == slug {
			return spec, true
		}
	}
	return siteAppSpec{}, false
}

// SiteAppDefaultSite returns the site address the connect form prefills.
func SiteAppDefaultSite(slug string) string {
	if spec, ok := siteAppBySlug(slug); ok {
		return "https://" + spec.Host
	}
	return ""
}

// SiteAppPersonalLogin derives the directory login only for apps that use
// short names. The domain comes from the built-in host, never a submitted URL.
// Explicit logins and the shared personal account remain unchanged.
func SiteAppPersonalLogin(slug, username string) string {
	spec, ok := siteAppBySlug(slug)
	if !ok {
		return username
	}
	switch spec.Slug {
	case SiteAppConfluence, SiteAppOnes, SiteAppSonarQube, SiteAppDevOps:
	default:
		return username
	}
	_, domain, qualified := strings.Cut(spec.Host, ".")
	login, suffix, email := strings.Cut(username, "@")
	if !qualified || domain == "" || !email || strings.ToLower(suffix) != domain || login == "" ||
		strings.ContainsAny(login, " :\t\r\n\\/") {
		return username
	}
	return login
}

// SiteAdapterRunner executes one JSON-RPC request against the bundled adapter
// for adapter, authenticating with the account pair or a personal access token.
// It returns the JSON-RPC reply and any service token the adapter issued.
type SiteAdapterRunner func(ctx context.Context, adapter, username, secret, token, pat string, rpc json.RawMessage) (json.RawMessage, string, error)

type siteAppSupport struct {
	box       Sealer
	db        TxStarter
	run       SiteAdapterRunner
	relays    *relay.Sessions
	relayPool func(ctx context.Context, workspaceID, bound pgtype.UUID) ([]string, error)

	mu    sync.Mutex
	tools map[string]siteToolCache
}

type siteToolCache struct {
	at      time.Time
	entries []siteToolEntry
	// partial marks a list some of the app's tools are missing from.
	partial bool
}

func (c siteToolCache) fresh(now time.Time) bool {
	ttl := siteAppToolCacheTTL
	if c.partial {
		ttl = siteAppPartialToolCacheTTL
	}
	return now.Sub(c.at) < ttl
}

func newSiteAppSupport(cfg Config) *siteAppSupport {
	if cfg.SecretBox == nil || cfg.DB == nil {
		return nil
	}
	runner := cfg.SiteAdapterRunner
	if runner == nil {
		runner = localSiteAdapterRPC
	}
	return &siteAppSupport{
		box: cfg.SecretBox, db: cfg.DB, run: runner, relays: cfg.RelaySessions,
		relayPool: cfg.RelayPool, tools: map[string]siteToolCache{},
	}
}

// SiteAppEnabled reports whether the native site apps are active.
func (s *Service) SiteAppEnabled() bool { return s.site != nil }

// IsSiteApp reports whether slug is one of the built-in native site apps.
func (s *Service) IsSiteApp(slug string) bool {
	if s.site == nil {
		return false
	}
	_, ok := siteAppBySlug(slug)
	return ok
}

// SiteAppName returns the display name of a site app slug.
func (s *Service) SiteAppName(slug string) string {
	if spec, ok := siteAppBySlug(slug); ok {
		return spec.Name
	}
	return slug
}

func (s *Service) siteAppList() []NativeApp {
	if s.site == nil {
		return nil
	}
	out := make([]NativeApp, 0, len(siteApps))
	for _, spec := range siteApps {
		out = append(out, NativeApp{Slug: spec.Slug, Name: spec.Name, Category: spec.Category, Provider: NativeProvider})
	}
	return out
}

// siteAppConnection is the plaintext view of one connection used to call the
// adapters. Secrets are only held in memory for the duration of a call.
type siteAppConnection struct {
	ID             pgtype.UUID
	WorkspaceID    pgtype.UUID
	OwnerID        pgtype.UUID
	AppSlug        string
	SiteURL        string
	Username       string
	Password       string
	McpToken       string
	ApiKey         string
	AccessToken    string
	RelayID        pgtype.UUID
	ConnectionMode string
	AuthVersion    int64
}

func (s *Service) openSiteConnection(row db.SiteAppConnection) (siteAppConnection, error) {
	if s.site == nil {
		return siteAppConnection{}, ErrSiteAppUnsupported
	}
	out := siteAppConnection{
		ID: row.ID, WorkspaceID: row.WorkspaceID, OwnerID: row.OwnerID,
		AppSlug: row.AppSlug, SiteURL: row.SiteUrl, Username: row.Username,
		RelayID: row.RelayID, ConnectionMode: connectionModeOrDirect(row.ConnectionMode), AuthVersion: row.AuthVersion,
	}
	open := func(sealed []byte) (string, error) {
		if len(sealed) == 0 {
			return "", nil
		}
		plain, err := s.site.box.Open(sealed)
		if err != nil {
			return "", err
		}
		return string(plain), nil
	}
	var err error
	if out.Password, err = open(row.Password); err != nil {
		return siteAppConnection{}, err
	}
	if out.McpToken, err = open(row.McpToken); err != nil {
		return siteAppConnection{}, err
	}
	if out.ApiKey, err = open(row.ApiKey); err != nil {
		return siteAppConnection{}, err
	}
	if out.AccessToken, err = open(row.AccessToken); err != nil {
		return siteAppConnection{}, err
	}
	return out, nil
}

func (s *Service) sealSiteSecret(plain string) ([]byte, error) {
	if plain == "" {
		return nil, nil
	}
	return s.site.box.Seal([]byte(plain))
}

// normalizeSiteURL accepts an HTTPS site root on the adapter's host and
// returns its origin. The built-in adapter talks to its own fixed site, so an
// address on another host would silently connect somewhere else.
func normalizeSiteURL(spec siteAppSpec, raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		raw = "https://" + spec.Host
	}
	if len(raw) > 512 || strings.ContainsAny(raw, "\\\r\n") {
		return "", siteAddressError("the site address is not valid")
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return "", siteAddressError("the site address must be an HTTPS URL")
	}
	if !strings.EqualFold(u.Hostname(), spec.Host) {
		return "", siteAddressError(fmt.Sprintf("%s connects to https://%s; enter that site address", spec.Name, spec.Host))
	}
	return "https://" + spec.Host, nil
}

// SiteAppLogin carries exactly one credential type for a new connection.
type SiteAppLogin struct {
	Username, Password string
	OnesMCPToken       string
	OnesAPIKey         string
	ConfluencePAT      string
}

// ConnectSiteApp signs in to the site app with the member's own credentials,
// creates its service tokens and stores the connection. A valid relayID binds
// the workspace relay station that forwards requests; otherwise the server
// calls the bundled adapter directly.
func (s *Service) ConnectSiteApp(ctx context.Context, slug string, workspaceID, ownerID, actorID pgtype.UUID, siteURL string, login SiteAppLogin, relayID pgtype.UUID, connectionMode string) (db.SiteAppConnection, error) {
	if s.site == nil {
		return db.SiteAppConnection{}, ErrSiteAppUnsupported
	}
	spec, ok := siteAppBySlug(slug)
	if !ok {
		return db.SiteAppConnection{}, ErrSiteAppUnsupported
	}
	username, password := strings.TrimSpace(login.Username), login.Password
	mcpToken, apiKey, confluencePAT := login.OnesMCPToken, login.OnesAPIKey, login.ConfluencePAT
	switch {
	case confluencePAT != "":
		if spec.Slug != SiteAppConfluence || login.Username != "" || password != "" || mcpToken != "" || apiKey != "" {
			return db.SiteAppConnection{}, invalidConfluencePAT()
		}
		if len(confluencePAT) > relayprotocol.MaxPATBytes || !relayprotocol.ValidToken(confluencePAT) {
			return db.SiteAppConnection{}, invalidConfluencePAT()
		}
	case mcpToken != "" || apiKey != "":
		if spec.Slug != SiteAppOnes || !relayID.Valid || ownerID != actorID || login.Username != "" || password != "" {
			return db.SiteAppConnection{}, invalidOnesToken()
		}
		for _, token := range []string{mcpToken, apiKey} {
			if token != "" && (len(token) > relayprotocol.MaxPATBytes || !relayprotocol.ValidToken(token)) {
				return db.SiteAppConnection{}, invalidOnesToken()
			}
		}
		owner, err := s.q.GetUser(ctx, ownerID)
		if err != nil || owner.Email == "" {
			return db.SiteAppConnection{}, invalidOnesToken()
		}
		username = owner.Email
	default:
		if username == "" || len(username) > 512 || strings.ContainsAny(username, ":\r\n") {
			return db.SiteAppConnection{}, &SiteAppInputError{Code: SiteAppCodeUsernameInvalid, Message: "enter a valid username"}
		}
		if password == "" || len(password) > 4096 {
			return db.SiteAppConnection{}, &SiteAppInputError{Code: SiteAppCodePasswordInvalid, Message: "enter a valid password"}
		}
	}
	site, err := normalizeSiteURL(spec, siteURL)
	if err != nil {
		return db.SiteAppConnection{}, err
	}
	if relayID.Valid {
		rows, err := s.q.ListWorkspaceRelays(ctx, db.ListWorkspaceRelaysParams{WorkspaceID: workspaceID, RelayID: relayID})
		if err != nil {
			return db.SiteAppConnection{}, fmt.Errorf("connectedapps: check relay: %w", err)
		}
		if len(rows) == 0 || rows[0].Status == "revoked" || rows[0].Status == "pending" {
			return db.SiteAppConnection{}, &SiteAppInputError{Code: SiteAppCodeRelayUnavailable, Message: "the relay is unavailable in this workspace"}
		}
	}
	if connectionMode == "" {
		if relayID.Valid {
			connectionMode = connectionModeRelay
		} else {
			connectionMode = connectionModeDirect
		}
	}
	conn := siteAppConnection{
		ID:          pgtype.UUID{Bytes: uuid.New(), Valid: true},
		WorkspaceID: workspaceID, OwnerID: ownerID, AppSlug: spec.Slug,
		SiteURL: site, Username: username, Password: password, RelayID: relayID,
		ConnectionMode: connectionMode, McpToken: mcpToken, ApiKey: apiKey, AccessToken: confluencePAT,
	}
	tokens, err := s.provisionSiteApp(ctx, conn, spec)
	if err != nil {
		return db.SiteAppConnection{}, err
	}
	conn.McpToken, conn.ApiKey, conn.AccessToken = tokens.McpToken, tokens.ApiKey, tokens.AccessToken
	sealedPassword, err := s.sealSiteSecret(password)
	if err != nil {
		return db.SiteAppConnection{}, err
	}
	sealedMCP, err := s.sealSiteSecret(conn.McpToken)
	if err != nil {
		return db.SiteAppConnection{}, err
	}
	sealedAPI, err := s.sealSiteSecret(conn.ApiKey)
	if err != nil {
		return db.SiteAppConnection{}, err
	}
	sealedAccess, err := s.sealSiteSecret(conn.AccessToken)
	if err != nil {
		return db.SiteAppConnection{}, err
	}
	row, err := s.saveSiteAppConnection(ctx, db.UpsertSiteAppConnectionParams{
		AppSlug: spec.Slug, Scope: ScopePersonal, OwnerID: ownerID, WorkspaceID: workspaceID,
		ConnectedBy: actorID, SiteUrl: site, Username: username,
		Password: sealedPassword, McpToken: sealedMCP, ApiKey: sealedAPI, AccessToken: sealedAccess,
		RelayID: relayID, ConnectionMode: connectionMode,
	})
	if err != nil {
		return db.SiteAppConnection{}, err
	}
	s.ResolveConnectRequests(ctx, workspaceID, ownerID, spec.Slug)
	return row, nil
}

// DisconnectSiteApp revokes a native site app account and wipes its secrets.
func (s *Service) DisconnectSiteApp(ctx context.Context, id pgtype.UUID, scope string, owner pgtype.UUID) (db.SiteAppConnection, error) {
	if s.site == nil {
		return db.SiteAppConnection{}, composiointeg.ErrConnectionNotFound
	}
	row, err := s.q.GetSiteAppConnectionForOwner(ctx, db.GetSiteAppConnectionForOwnerParams{ID: id, Scope: scope, OwnerID: owner})
	if err != nil {
		return db.SiteAppConnection{}, composiointeg.ErrConnectionNotFound
	}
	if row.Status == "revoked" {
		return row, nil
	}
	if err := s.q.SetSiteAppConnectionStatus(ctx, db.SetSiteAppConnectionStatusParams{ID: row.ID, Status: "revoked"}); err != nil {
		return row, fmt.Errorf("connectedapps: revoke site app connection: %w", err)
	}
	row.Status = "revoked"
	s.site.mu.Lock()
	delete(s.site.tools, siteToolCacheKey(row.ID, row.AuthVersion, row.RelayID))
	s.site.mu.Unlock()
	return row, nil
}

type siteProvisionTokens struct {
	McpToken    string `json:"mcp_token"`
	ApiKey      string `json:"api_key"`
	AccessToken string `json:"access_token"`
}

var onesMemberID = regexp.MustCompile(`^[a-zA-Z0-9_-]{1,128}$`)

// OnesIdentityMatches binds a personal grant to the authenticated user.
func OnesIdentityMatches(expected, actual, id string) bool {
	return expected != "" && strings.EqualFold(expected, actual) && onesMemberID.MatchString(id)
}

func invalidConfluencePAT() error {
	return &SiteAppInputError{Code: "confluence_pat_invalid", Message: "could not verify the Confluence personal access token"}
}

func invalidOnesToken() error {
	return &SiteAppInputError{Code: "ones_token_invalid", Message: "could not verify the personal ONES token"}
}

func invalidOnesAPIKey() error {
	return &SiteAppInputError{Code: "ones_api_key_invalid", Message: "could not verify the personal ONES API key"}
}

// Verify the personal tokens the member supplied. Never try a password,
// another relay or a different upstream when verification fails.
func (s *Service) verifyOnesTokens(ctx context.Context, conn siteAppConnection) (siteProvisionTokens, error) {
	tokens := siteProvisionTokens{McpToken: conn.McpToken, ApiKey: conn.ApiKey}
	if conn.McpToken != "" {
		if err := s.verifyOnesMCPToken(ctx, conn); err != nil {
			return siteProvisionTokens{}, err
		}
	}
	if conn.ApiKey != "" {
		if err := s.verifyOnesAPIKey(ctx, conn); err != nil {
			return siteProvisionTokens{}, err
		}
	}
	return tokens, nil
}

func (s *Service) verifyOnesMCPToken(ctx context.Context, conn siteAppConnection) error {
	rpc := json.RawMessage(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"who_am_i","arguments":{}}}`)
	reply, _, err := s.dispatchSiteRelay(ctx, conn, SiteAppOnes, rpc)
	if err != nil {
		return err
	}
	var envelope struct {
		ID     int
		Error  json.RawMessage
		Result struct {
			IsError           bool
			StructuredContent struct{ Email, UUID string }
		}
	}
	if json.Unmarshal(reply, &envelope) != nil || envelope.ID != 1 || envelope.Error != nil || envelope.Result.IsError {
		return invalidOnesToken()
	}
	me := envelope.Result.StructuredContent
	if !OnesIdentityMatches(conn.Username, me.Email, me.UUID) {
		return invalidOnesToken()
	}
	return nil
}

// verifyOnesAPIKey checks the personal API key through the wiki adapter: it
// must list the key's teams and read the first team's wiki spaces.
func (s *Service) verifyOnesAPIKey(ctx context.Context, conn siteAppConnection) error {
	rpc := json.RawMessage(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"site_provision","arguments":{}}}`)
	reply, _, err := s.siteAdapterCall(ctx, conn, "ones-wiki", rpc)
	if err != nil {
		return err
	}
	var envelope struct {
		ID     int
		Error  json.RawMessage
		Result struct {
			IsError bool `json:"isError"`
			Content []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		} `json:"result"`
	}
	if json.Unmarshal(reply, &envelope) != nil || envelope.ID != 1 || envelope.Error != nil || envelope.Result.IsError {
		return invalidOnesAPIKey()
	}
	text := siteAppResultText(envelope.Result.Content)
	var tokens struct {
		APIKey string   `json:"api_key"`
		Teams  []string `json:"teams"`
	}
	if text == "" || json.Unmarshal([]byte(text), &tokens) != nil || tokens.APIKey != conn.ApiKey || len(tokens.Teams) == 0 {
		return invalidOnesAPIKey()
	}
	return nil
}

// verifyConfluencePAT checks a personal access token through the adapter's
// provision probe, which reads the token's own Confluence account.
func (s *Service) verifyConfluencePAT(ctx context.Context, conn siteAppConnection) (siteProvisionTokens, error) {
	rpc := json.RawMessage(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"site_provision","arguments":{}}}`)
	reply, _, err := s.siteAdapterCall(ctx, conn, "confluence", rpc)
	if err != nil {
		return siteProvisionTokens{}, err
	}
	var envelope struct {
		ID     int
		Error  json.RawMessage
		Result struct {
			IsError bool `json:"isError"`
			Content []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		} `json:"result"`
	}
	if json.Unmarshal(reply, &envelope) != nil || envelope.ID != 1 || envelope.Error != nil || envelope.Result.IsError {
		return siteProvisionTokens{}, invalidConfluencePAT()
	}
	tokens := siteProvisionTokens{AccessToken: conn.AccessToken}
	if text := siteAppResultText(envelope.Result.Content); text != "" {
		var returned siteProvisionTokens
		if json.Unmarshal([]byte(text), &returned) == nil && returned.AccessToken != "" {
			tokens.AccessToken = returned.AccessToken
		}
	}
	return tokens, nil
}

// provisionSiteApp signs in and creates the app's service tokens. A newer
// adapter bundle answers the synthetic provision tool; an older one returns
// JSON-RPC -32602, in which case a tools/list probe verifies the login (and
// lets the adapter create its own cached token).
func (s *Service) provisionSiteApp(ctx context.Context, conn siteAppConnection, spec siteAppSpec) (siteProvisionTokens, error) {
	ctx, cancel := context.WithTimeout(ctx, siteProvisionWindow)
	defer cancel()
	if spec.Slug == SiteAppOnes && (conn.McpToken != "" || conn.ApiKey != "") {
		return s.verifyOnesTokens(ctx, conn)
	}
	if spec.Slug == SiteAppConfluence && conn.AccessToken != "" {
		return s.verifyConfluencePAT(ctx, conn)
	}
	primary := spec.Adapters[0]
	rpc, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "tools/call",
		"params": map[string]any{"name": siteProvisionTool, "arguments": map[string]any{}},
	})
	reply, issued, err := s.siteAdapterCall(ctx, conn, primary, rpc)
	if err == nil {
		var envelope struct {
			Result struct {
				IsError bool `json:"isError"`
				Content []struct {
					Type string `json:"type"`
					Text string `json:"text"`
				} `json:"content"`
			} `json:"result"`
			Error *struct {
				Code    int    `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		if json.Unmarshal(reply, &envelope) == nil {
			if envelope.Error == nil {
				var tokens siteProvisionTokens
				if envelope.Result.IsError {
					message := siteAppResultText(envelope.Result.Content)
					if spec.Slug == SiteAppOnes && strings.HasPrefix(message, "ONES requires a CAPTCHA for this sign-in.") {
						return tokens, &SiteAppInputError{Code: "ones_captcha_required", Message: "ONES requires verification for this sign-in"}
					}
					return tokens, errors.New(message)
				}
				if text := siteAppResultText(envelope.Result.Content); text != "" {
					if err := json.Unmarshal([]byte(text), &tokens); err != nil {
						return tokens, errors.New("unexpected adapter response")
					}
				}
				if tokens.AccessToken == "" && issued != "" {
					tokens.AccessToken = issued
				}
				return tokens, nil
			}
			if envelope.Error.Code != -32602 {
				return siteProvisionTokens{}, errors.New(siteAppErrorMessage(envelope.Error.Message))
			}
		}
	} else if !errors.Is(err, errSiteAdapterUnsupported) {
		return siteProvisionTokens{}, err
	}
	// Older adapter bundle: verify by listing the adapter's tools.
	probe, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
	_, issued, err = s.siteAdapterCall(ctx, conn, primary, probe)
	if err != nil {
		return siteProvisionTokens{}, err
	}
	tokens := siteProvisionTokens{}
	if issued != "" {
		tokens.AccessToken = issued
	}
	return tokens, nil
}

func siteAppResultText(content []struct {
	Type string `json:"type"`
	Text string `json:"text"`
}) string {
	for _, part := range content {
		if part.Type == "text" && strings.TrimSpace(part.Text) != "" {
			return strings.TrimSpace(part.Text)
		}
	}
	return ""
}

func siteAppErrorMessage(msg string) string {
	msg = strings.TrimSpace(msg)
	if msg == "" {
		return "the app rejected the sign-in"
	}
	if len(msg) > 400 {
		msg = msg[:400]
	}
	return msg
}

// errSiteAdapterUnsupported marks an adapter reply the server cannot use
// because the adapter bundle is older than this server.
var errSiteAdapterUnsupported = errors.New("connectedapps: adapter operation unsupported")

const (
	connectionModeRelay  = "relay"
	connectionModeDirect = "direct"
)

func connectionModeOrDirect(mode string) string {
	switch mode {
	case connectionModeRelay, connectionModeDirect:
		return mode
	default:
		return connectionModeDirect
	}
}

// siteAdapterCall runs one JSON-RPC request for conn through adapter. Direct
// connections use the local bundle; relay connections use the workspace relay
// pool (or the legacy bound station).
func (s *Service) siteAdapterCall(ctx context.Context, conn siteAppConnection, adapter string, rpc json.RawMessage) (json.RawMessage, string, error) {
	if connectionModeOrDirect(conn.ConnectionMode) == connectionModeDirect {
		return s.runSiteAdapterLocal(ctx, conn, adapter, rpc)
	}
	return s.dispatchSiteRelay(ctx, conn, adapter, rpc)
}

func siteAdapterAuth(conn siteAppConnection, adapter string) relay.Auth {
	switch {
	case adapter == "ones" && conn.McpToken != "":
		return relay.Auth{Mode: "personal", PAT: conn.McpToken}
	case adapter == "ones-wiki" && conn.ApiKey != "":
		return relay.Auth{Mode: "personal", PAT: conn.ApiKey}
	case adapter == "confluence" && conn.AccessToken != "" && conn.Password != "":
		return relay.Auth{Mode: "personal", Username: conn.Username, Secret: conn.Password, Token: conn.AccessToken}
	case adapter == "confluence" && conn.AccessToken != "":
		return relay.Auth{Mode: "personal", PAT: conn.AccessToken}
	case adapter == "devops" && conn.AccessToken != "":
		return relay.Auth{Mode: "personal", Username: conn.Username, Secret: conn.Password, Token: conn.AccessToken}
	case adapter == "sonarqube":
		return relay.Auth{Mode: "personal", Username: conn.Username, Secret: conn.Password, Token: conn.AccessToken}
	default:
		return relay.Auth{Mode: "personal", Username: conn.Username, Secret: conn.Password}
	}
}

func (s *Service) runSiteAdapterLocal(ctx context.Context, conn siteAppConnection, adapter string, rpc json.RawMessage) (json.RawMessage, string, error) {
	auth := siteAdapterAuth(conn, adapter)
	return s.site.run(ctx, adapter, auth.Username, auth.Secret, auth.Token, auth.PAT, rpc)
}

func (s *Service) dispatchSiteRelay(ctx context.Context, conn siteAppConnection, adapter string, payload []byte) (json.RawMessage, string, error) {
	if s.site.relays == nil {
		return nil, "", ErrSiteAppRelayUnavailable
	}
	stations := s.siteRelayStations(ctx, conn)
	if len(stations) == 0 {
		return nil, "", ErrSiteAppRelayUnavailable
	}
	var lastErr error
	for _, station := range stations {
		reply, issued, err := s.dispatchSiteRelayTo(ctx, conn, station, adapter, payload)
		if err == nil {
			return reply, issued, nil
		}
		lastErr = err
		if !errors.Is(err, relay.ErrOffline) {
			break
		}
	}
	return nil, "", lastErr
}

// siteRelayStations lists the relay stations a site app connection may use.
// The workspace relay pool is always consulted first; when it has no online
// station the bound station still receives the call so the failure reports
// that station as offline instead of unavailable.
func (s *Service) siteRelayStations(ctx context.Context, conn siteAppConnection) []string {
	if s.site.relayPool != nil {
		if ids, err := s.site.relayPool(ctx, conn.WorkspaceID, conn.RelayID); err == nil && len(ids) > 0 {
			return ids
		}
	}
	if conn.RelayID.Valid {
		return []string{util.UUIDToString(conn.RelayID)}
	}
	return nil
}

func (s *Service) dispatchSiteRelayTo(ctx context.Context, conn siteAppConnection, relayID, adapter string, payload []byte) (json.RawMessage, string, error) {
	if !siteAdapterAllowed(relayID, adapter) {
		return nil, "", ErrSiteAppRelayUnavailable
	}
	resource := util.UUIDToString(conn.ID)
	if resource == "" {
		resource = uuid.NewString()
	}
	req := relay.Request{
		Kind: "mcp", Operation: "rpc", ResourceID: resource, Adapter: adapter,
		ContentLength: int64(len(payload)), Auth: siteAdapterAuth(conn, adapter),
	}
	var issued string
	ctx = relay.WithIssuedToken(ctx, func(token string) { issued = token })
	res, err := s.site.relays.Dispatch(ctx, util.UUIDToString(conn.WorkspaceID), relayID, req, io.NopCloser(bytes.NewReader(payload)))
	if err != nil {
		return nil, "", siteRelayDispatchError(err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, siteMaxReplyBytes+1))
	if err != nil {
		return nil, "", siteRelayDispatchError(err)
	}
	if len(body) > siteMaxReplyBytes {
		return nil, "", errors.New("the app reply is too large")
	}
	if res.StatusCode != http.StatusOK {
		if res.StatusCode == http.StatusUnauthorized {
			return nil, "", errors.New("the app rejected the sign-in")
		}
		return nil, "", fmt.Errorf("the app adapter returned HTTP %d", res.StatusCode)
	}
	if len(body) > 0 && body[0] != '{' {
		return nil, "", errors.New("unexpected adapter reply")
	}
	return json.RawMessage(body), issued, nil
}

// siteAdapterAllowed mirrors the server's personal-relay allow list for the
// built-in adapters: a registered station runs them unless explicitly opted out.
func siteAdapterAllowed(relayID, adapter string) bool {
	id, err := uuid.Parse(relayID)
	if err != nil || !slices.Contains([]string{"ones", "ones-wiki", "confluence", "sonarqube", "devops", "rbt", "nexus"}, adapter) {
		return false
	}
	var bindings map[string][]string
	_ = json.Unmarshal([]byte(os.Getenv("MULTICA_RELAY_PERSONAL_TARGETS")), &bindings)
	target := "adapter:" + adapter
	listed, explicit := bindings[id.String()]
	if slices.Contains(listed, target) || slices.Contains(bindings["*"], target) {
		return true
	}
	return !explicit
}

// --- tool listing and calling ----------------------------------------------

type siteToolEntry struct {
	Tool       sdk.Tool
	Adapter    string
	RemoteName string
}

type siteAppTool struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
	Annotations map[string]any `json:"annotations"`
}

func siteToolSlug(appSlug, remoteName string) string {
	sanitize := func(s string) string {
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
	return strings.ToUpper(appSlug) + "_" + sanitize(remoteName)
}

// siteToolTags passes the adapter's MCP annotations on in the form Classify
// reads. Destructive comes first so that a contradictory pair stays restricted.
// A tool without annotations gets no tag and is classified by its name.
func siteToolTags(annotations map[string]any) []string {
	var tags []string
	if v, ok := annotations["destructiveHint"].(bool); ok && v {
		tags = append(tags, "destructiveHint")
	}
	if v, ok := annotations["readOnlyHint"].(bool); ok && v {
		tags = append(tags, "readOnlyHint")
	}
	return tags
}

func siteToolCacheKey(id pgtype.UUID, authVersion int64, relayID pgtype.UUID) string {
	return util.UUIDToString(id) + ":" + fmt.Sprint(authVersion) + ":" + util.UUIDToString(relayID)
}

func (s *Service) siteToolEntries(ctx context.Context, conn siteAppConnection, spec siteAppSpec) ([]siteToolEntry, error) {
	key := siteToolCacheKey(conn.ID, conn.AuthVersion, conn.RelayID)
	now := s.now()
	s.site.mu.Lock()
	if cached, ok := s.site.tools[key]; ok && cached.fresh(now) {
		entries := cached.entries
		s.site.mu.Unlock()
		return entries, nil
	}
	s.site.mu.Unlock()
	var entries []siteToolEntry
	var firstErr error
	partial := false
	for i, adapter := range spec.Adapters {
		// A token-mode connection only offers the tool sets its tokens can
		// authenticate; a password connection can still fall back to the
		// domain login for either adapter.
		if adapter == "ones" && conn.McpToken == "" && conn.Password == "" {
			continue
		}
		if adapter == "ones-wiki" && conn.ApiKey == "" && conn.Password == "" {
			continue
		}
		if adapter == "confluence" && conn.AccessToken == "" && conn.Password == "" {
			continue
		}
		rpc, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/list"})
		reply, _, err := s.siteAdapterCall(ctx, conn, adapter, rpc)
		if err != nil {
			if i == 0 {
				firstErr = err
				break
			}
			partial = true
			slog.Warn("connectedapps: site app secondary adapter tools/list failed", "app", spec.Slug, "adapter", adapter, "error", err)
			continue
		}
		var envelope struct {
			Result struct {
				Tools []siteAppTool `json:"tools"`
				// The adapter sets this when it could not reach the app's own
				// tool list and advertises its built-in subset instead.
				Meta struct {
					Partial bool `json:"multica/partial"`
				} `json:"_meta"`
			} `json:"result"`
			Error *struct {
				Code    int    `json:"code"`
				Message string `json:"message"`
			} `json:"error"`
		}
		if json.Unmarshal(reply, &envelope) != nil || envelope.Error != nil {
			msg := "could not list the app's tools"
			if envelope.Error != nil && envelope.Error.Message != "" {
				msg = envelope.Error.Message
			}
			if i == 0 {
				firstErr = errors.New(msg)
				break
			}
			partial = true
			slog.Warn("connectedapps: site app secondary adapter tools/list refused", "app", spec.Slug, "adapter", adapter, "error", msg)
			continue
		}
		partial = partial || envelope.Result.Meta.Partial
		for _, tool := range envelope.Result.Tools {
			name := strings.TrimSpace(tool.Name)
			if name == "" {
				continue
			}
			entries = append(entries, siteToolEntry{
				Tool: sdk.Tool{
					Slug:            siteToolSlug(spec.Slug, name),
					Name:            name,
					Description:     tool.Description,
					InputParameters: tool.InputSchema,
					Tags:            siteToolTags(tool.Annotations),
					Toolkit:         sdk.Toolkit{Slug: spec.Slug, Name: spec.Name},
				},
				Adapter:    adapter,
				RemoteName: name,
			})
		}
	}
	if len(entries) == 0 && firstErr != nil {
		return nil, firstErr
	}
	sort.SliceStable(entries, func(i, j int) bool { return entries[i].Tool.Slug < entries[j].Tool.Slug })
	s.site.mu.Lock()
	s.site.tools[key] = siteToolCache{at: now, entries: entries, partial: partial}
	s.site.mu.Unlock()
	return entries, nil
}

// resolveSiteAppConnection finds the member's active site app account.
func (s *Service) resolveSiteAppConnection(ctx context.Context, workspaceID, triggeredBy pgtype.UUID, slug, scope string) (account, siteAppConnection, error) {
	if s.site == nil || scope != ScopePersonal || !triggeredBy.Valid {
		return account{}, siteAppConnection{}, ErrAccountMissing
	}
	row, err := s.q.GetActiveSiteAppConnection(ctx, db.GetActiveSiteAppConnectionParams{
		AppSlug: NormalizeSlug(slug), Scope: ScopePersonal, OwnerID: triggeredBy, WorkspaceID: workspaceID,
	})
	if err != nil {
		return account{}, siteAppConnection{}, ErrAccountMissing
	}
	conn, err := s.openSiteConnection(row)
	if err != nil {
		return account{}, siteAppConnection{}, ErrAccountMissing
	}
	return account{scope: ScopePersonal, owner: triggeredBy, connectionID: row.ID, site: true}, conn, nil
}

func (s *Service) siteEntriesForAccount(ctx context.Context, workspaceID, triggeredBy pgtype.UUID, slug, scope string) ([]siteToolEntry, account, error) {
	acct, conn, err := s.resolveSiteAppConnection(ctx, workspaceID, triggeredBy, slug, scope)
	if err != nil {
		return nil, acct, err
	}
	spec, ok := siteAppBySlug(slug)
	if !ok {
		return nil, acct, ErrSiteAppUnsupported
	}
	entries, err := s.siteToolEntries(ctx, conn, spec)
	return entries, acct, err
}

// ListSiteAppTools lists the tools of slug for the connected member account.
func (s *Service) ListSiteAppTools(ctx context.Context, workspaceID, triggeredBy pgtype.UUID, slug, scope string) ([]sdk.Tool, error) {
	entries, _, err := s.siteEntriesForAccount(ctx, workspaceID, triggeredBy, slug, scope)
	if err != nil {
		return nil, err
	}
	out := make([]sdk.Tool, 0, len(entries))
	for _, e := range entries {
		out = append(out, e.Tool)
	}
	return out, nil
}

// SiteAppTool returns one tool of the connected site app account.
func (s *Service) SiteAppTool(ctx context.Context, workspaceID, triggeredBy pgtype.UUID, slug, scope, toolSlug string) (sdk.Tool, error) {
	entries, _, err := s.siteEntriesForAccount(ctx, workspaceID, triggeredBy, slug, scope)
	if err != nil {
		return sdk.Tool{}, err
	}
	for _, e := range entries {
		if strings.EqualFold(e.Tool.Slug, toolSlug) {
			return e.Tool, nil
		}
	}
	return sdk.Tool{}, errors.New("tool not found")
}

// CallSiteAppTool executes one tool of the connected site app account through
// its adapter and returns the tool's value. A tool error is returned as an
// error whose message is safe to show.
func (s *Service) CallSiteAppTool(ctx context.Context, acct account, slug, toolSlug string, args map[string]any) (any, error) {
	if s.site == nil || !acct.site {
		return nil, ErrAccountMissing
	}
	row, err := s.q.GetSiteAppConnection(ctx, acct.connectionID)
	if err != nil || row.Status != "active" {
		return nil, ErrAccountMissing
	}
	spec, ok := siteAppBySlug(slug)
	if !ok {
		return nil, ErrSiteAppUnsupported
	}
	conn, err := s.openSiteConnection(row)
	if err != nil {
		return nil, ErrAccountMissing
	}
	entries, err := s.siteToolEntries(ctx, conn, spec)
	if err != nil {
		return nil, err
	}
	var entry *siteToolEntry
	for i := range entries {
		if strings.EqualFold(entries[i].Tool.Slug, toolSlug) {
			entry = &entries[i]
			break
		}
	}
	if entry == nil {
		return nil, errors.New("tool not found")
	}
	if args == nil {
		args = map[string]any{}
	}
	rpc, err := json.Marshal(map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "tools/call",
		"params": map[string]any{"name": entry.RemoteName, "arguments": args},
	})
	if err != nil {
		return nil, err
	}
	callConn := conn
	// Directory reads and page moves need the member's web session, which a
	// personal API key cannot open. A password connection keeps that fallback
	// for just these two tools; every other wiki call reuses the stored key.
	if entry.Adapter == "ones-wiki" && conn.Password != "" &&
		(entry.RemoteName == "wiki_read_page_tree" || entry.RemoteName == "wiki_move_page") {
		callConn.ApiKey = ""
	}
	reply, issued, err := s.siteAdapterCall(ctx, callConn, entry.Adapter, rpc)
	if err != nil {
		return nil, err
	}
	if issued != "" && issued != conn.AccessToken && (entry.Adapter == "sonarqube" || entry.Adapter == "devops" || entry.Adapter == "confluence") {
		if sealed, serr := s.sealSiteSecret(issued); serr == nil {
			if uerr := s.q.UpdateSiteAppConnectionTokens(ctx, db.UpdateSiteAppConnectionTokensParams{
				ID: row.ID, McpToken: row.McpToken, ApiKey: row.ApiKey, AccessToken: sealed, AuthVersion: row.AuthVersion,
			}); uerr != nil {
				slog.Warn("connectedapps: save issued site app token failed", "app", spec.Slug, "error", uerr)
			}
		}
	}
	var envelope struct {
		Result *struct {
			IsError bool `json:"isError"`
			Content []struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"content"`
		} `json:"result"`
		Error *struct {
			Code    int    `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(reply, &envelope); err != nil {
		return nil, errors.New("unexpected adapter reply")
	}
	if envelope.Error != nil {
		return nil, errors.New(siteAppErrorMessage(envelope.Error.Message))
	}
	if envelope.Result == nil {
		return nil, errors.New("unexpected adapter reply")
	}
	text := siteAppResultText(envelope.Result.Content)
	if envelope.Result.IsError {
		if text == "" {
			text = "the app returned an error"
		}
		return nil, errors.New(text)
	}
	var value any
	if text != "" && json.Unmarshal([]byte(text), &value) == nil {
		return value, nil
	}
	if text == "" {
		return map[string]any{}, nil
	}
	return text, nil
}
