package kbsync

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/multica-ai/multica/server/internal/externalwiki"
)

// DirectClient performs the sync reads from the server itself, without a relay
// station: a source configured for a direct connection reaches the platform's
// API directly, so a workspace with no station can still mirror a wiki.
type DirectClient struct {
	provider Provider
	site     string
	cred     externalwiki.Credential
}

// directHTTPClient is the client every direct read shares. Reads are bounded
// by the per-request timeout in the provider layer; this only keeps a hung
// connection from outliving a run.
var directHTTPClient = &http.Client{Timeout: 60 * time.Second}

// NewDirectClient binds one source's endpoint and credential. An empty site
// means the provider's default endpoint.
func NewDirectClient(provider Provider, site string, cred externalwiki.Credential) (*DirectClient, error) {
	if !Supported(provider) {
		return nil, fmt.Errorf("%w: %q", ErrUnsupportedProvider, provider)
	}
	base, err := externalwiki.NormalizeSite(externalwiki.Provider(provider), site)
	if err != nil {
		return nil, fmt.Errorf("同步地址无效：%w", err)
	}
	return &DirectClient{provider: provider, site: base, cred: cred}, nil
}

// Read performs one read and returns its JSON reply, in the same shape the
// station returns, so the sync engine cannot tell the two modes apart.
func (c *DirectClient) Read(ctx context.Context, provider Provider, action string, arguments map[string]any) (json.RawMessage, error) {
	if provider == "" {
		provider = c.provider
	}
	args := externalwiki.Args{
		Team:        directText(arguments, "team"),
		SpaceID:     directText(arguments, "space_id"),
		RootID:      directText(arguments, "root_id"),
		PageID:      directText(arguments, "page_id"),
		AssetID:     directText(arguments, "asset_id"),
		ParentToken: directText(arguments, "parent"),
	}
	reply, err := externalwiki.Read(directHTTPClient, externalwiki.Provider(provider), c.site, action, args, c.cred)
	if err != nil {
		return nil, directSyncError(err)
	}
	data, err := json.Marshal(reply)
	if err != nil {
		return nil, errors.New("外部知识库返回了无法读取的响应")
	}
	return json.RawMessage(data), nil
}

// directSyncError explains a refused read the way the relay path does, so a
// source reads the same whichever connection mode it uses.
func directSyncError(err error) error {
	var failure *externalwiki.Failure
	var denied *externalwiki.PermissionDenied
	switch {
	case errors.Is(err, externalwiki.ErrTooLarge):
		return errors.New("附件超过大小上限")
	case errors.As(err, &denied):
		// The credential was accepted; the application lacks a scope. Show the
		// platform's own words (which name the scope) instead of blaming the
		// token, which would send the member hunting for a new one.
		return errors.New(denied.Message)
	case errors.As(err, &failure):
		switch {
		case failure.Status == http.StatusUnauthorized || failure.Status == http.StatusForbidden:
			return errors.New("外部知识库拒绝了这组凭据，请检查个人访问令牌、应用凭据或域账号")
		case failure.Status == http.StatusTooManyRequests:
			return errors.New("外部知识库限流了这次读取（HTTP 429），请稍后重试")
		case failure.Status == http.StatusGatewayTimeout:
			return errors.New("外部知识库响应超时（HTTP 504），请稍后重试")
		case failure.Status >= http.StatusInternalServerError:
			return fmt.Errorf("外部知识库暂时不可用（HTTP %d），请稍后重试", failure.Status)
		default:
			return errors.New(failure.Message)
		}
	case errors.Is(err, externalwiki.ErrUnreachable):
		return errors.New("无法连接外部知识库，请检查对接地址、网络与证书")
	default:
		return errors.New(err.Error())
	}
}

// directText reads one string argument.
func directText(arguments map[string]any, key string) string {
	value, ok := arguments[key].(string)
	if !ok {
		return ""
	}
	return strings.TrimSpace(value)
}
