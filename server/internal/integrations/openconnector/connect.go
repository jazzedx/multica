package openconnector

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"

	sdk "github.com/multica-ai/multica/server/pkg/composio"
)

// ConnectFormPath is the public Multica route hosting the credential form
// OpenConnector connections are created from.
const ConnectFormPath = "/api/integrations/openconnector/connect"

const connectTokenTTL = 15 * time.Minute

// ConnectClaims is the signed payload carried by the connect-form URL.
type ConnectClaims struct {
	Slug     string `json:"slug"`
	OwnerID  string `json:"owner"`
	Callback string `json:"callback"`
	Exp      int64  `json:"exp"`
}

// SignConnectToken signs claims with the client's state secret.
func (c *Client) SignConnectToken(claims ConnectClaims) (string, error) {
	if len(c.secret) == 0 {
		return "", errors.New("openconnector: no state secret configured for connect tokens")
	}
	payload, err := json.Marshal(claims)
	if err != nil {
		return "", err
	}
	encoded := base64.RawURLEncoding.EncodeToString(payload)
	mac := hmac.New(sha256.New, c.secret)
	mac.Write([]byte(encoded))
	sig := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	return encoded + "." + sig, nil
}

// VerifyConnectToken verifies the HMAC and expiry and returns the claims.
func (c *Client) VerifyConnectToken(token string) (ConnectClaims, error) {
	if len(c.secret) == 0 {
		return ConnectClaims{}, errors.New("openconnector: no state secret configured")
	}
	encoded, sig, ok := strings.Cut(token, ".")
	if !ok {
		return ConnectClaims{}, errors.New("openconnector: malformed connect token")
	}
	mac := hmac.New(sha256.New, c.secret)
	mac.Write([]byte(encoded))
	expected := base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
	if !hmac.Equal([]byte(sig), []byte(expected)) {
		return ConnectClaims{}, errors.New("openconnector: invalid connect token signature")
	}
	raw, err := base64.RawURLEncoding.DecodeString(encoded)
	if err != nil {
		return ConnectClaims{}, errors.New("openconnector: malformed connect token payload")
	}
	var claims ConnectClaims
	if err := json.Unmarshal(raw, &claims); err != nil {
		return ConnectClaims{}, errors.New("openconnector: malformed connect token payload")
	}
	if c.now().Unix() > claims.Exp {
		return ConnectClaims{}, errors.New("openconnector: connect token expired")
	}
	if strings.TrimSpace(claims.Slug) == "" {
		return ConnectClaims{}, errors.New("openconnector: unknown app")
	}
	return claims, nil
}

// SetupField is one credential input rendered on the connect form.
type SetupField struct {
	Key         string `json:"key"`
	Label       string `json:"label"`
	InputType   string `json:"inputType"`
	Required    bool   `json:"required"`
	Secret      bool   `json:"secret"`
	Placeholder string `json:"placeholder"`
	Description string `json:"description"`
}

type setupAuth struct {
	Type   string       `json:"type"`
	Fields []SetupField `json:"fields"`
}

// ProviderSetup is the credential contract OpenConnector reports for a service.
type ProviderSetup struct {
	Service string      `json:"service"`
	Auth    []setupAuth `json:"auth"`
}

// credentialAuthType reports whether the connect form can collect this auth
// type. The catalog, the connect link and the form all follow this one rule.
func credentialAuthType(t string) bool {
	return t == "api_key" || t == "custom_credential"
}

func acceptsCredentials(p providerInfo) bool {
	return slices.ContainsFunc(p.AuthTypes, credentialAuthType)
}

// connectable reports whether slug names a provider members can connect.
func (c *Client) connectable(ctx context.Context, slug string) (bool, error) {
	m, ok, err := c.mappingForSlug(ctx, slug)
	if err != nil || !ok {
		return false, err
	}
	providers, err := c.runtimeProviders(ctx)
	if err != nil {
		return false, err
	}
	return acceptsCredentials(providers[m.Service]), nil
}

// CredentialForm returns the first credential-entry auth type (API key or
// custom credential) and its fields for slug. OAuth-only providers return
// ok=false.
func (c *Client) CredentialForm(ctx context.Context, slug string) (authType string, fields []SetupField, ok bool, err error) {
	m, found, err := c.mappingForSlug(ctx, slug)
	if err != nil {
		return "", nil, false, err
	}
	if !found {
		return "", nil, false, errors.New("openconnector: unknown app")
	}
	var setup ProviderSetup
	path := "/v1/providers/" + url.PathEscape(m.Service) + "/setup"
	if err := c.requestEnvelope(ctx, http.MethodGet, path, c.adminToken, nil, &setup); err != nil {
		return "", nil, false, err
	}
	for _, a := range setup.Auth {
		if credentialAuthType(a.Type) {
			return a.Type, a.Fields, true, nil
		}
	}
	return "", nil, false, nil
}

// CreateConnection stores credentials in OpenConnector for the given owner
// (personal user id or "ws_<workspaceUUID>") and returns the connection id.
func (c *Client) CreateConnection(ctx context.Context, slug, ownerID, authType string, values map[string]string) (string, error) {
	m, found, err := c.mappingForSlug(ctx, slug)
	if err != nil {
		return "", err
	}
	if !found {
		return "", errors.New("openconnector: unknown app")
	}
	if !credentialAuthType(authType) {
		return "", errors.New("openconnector: unsupported auth type")
	}
	body := map[string]any{
		"authType":       authType,
		"connectionName": ConnectionName(ownerID),
		"values":         values,
	}
	var summary connectionSummary
	path := "/api/connections/" + url.PathEscape(m.Service)
	if err := c.request(ctx, http.MethodPut, path, c.adminToken, body, &summary); err != nil {
		return "", err
	}
	if summary.ID == "" {
		return "", &sdk.APIError{HTTPStatus: http.StatusBadGateway, Message: fmt.Sprintf("openconnector: %s connection returned no id", m.Service)}
	}
	return summary.ID, nil
}
