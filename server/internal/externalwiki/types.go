// Package externalwiki reads an external knowledge base (ONES Wiki,
// Confluence, Feishu/Lark wiki, DingTalk docs) over that platform's own HTTPS
// API. It is the one place that knows each platform's protocol, shared by the
// relay station (which runs the reads on the member's side) and by the
// Multica server itself (which reads the platform directly when a sync source
// is configured for a direct connection).
//
// Every read returns the same neutral JSON shapes, so a provider added here is
// usable by both connection modes without another layer.
package externalwiki

import (
	"errors"
	"fmt"
	"net/url"
	"strings"
)

// Provider names one supported knowledge base platform.
type Provider string

const (
	ProviderOnes       Provider = "ones"
	ProviderConfluence Provider = "confluence"
	ProviderFeishu     Provider = "feishu"
	ProviderDingtalk   Provider = "dingtalk"
)

// DefaultSite is the platform's public site. A source may name its own
// endpoint; a self-hosted ONES or Confluence always does, a SaaS platform
// usually does not.
func DefaultSite(provider Provider) string {
	switch provider {
	case ProviderOnes:
		return "https://ones.poissonsoft.com"
	case ProviderConfluence:
		return "https://wiki.poissonsoft.com"
	case ProviderFeishu:
		return "https://open.feishu.cn"
	case ProviderDingtalk:
		return "https://api.dingtalk.com"
	default:
		return ""
	}
}

// Supported reports whether the provider names a platform this package reads.
func Supported(provider Provider) bool {
	switch provider {
	case ProviderOnes, ProviderConfluence, ProviderFeishu, ProviderDingtalk:
		return true
	default:
		return false
	}
}

// Hosted reports whether the provider is a hosted SaaS platform, whose site is
// a fixed API host rather than something a member points at a wiki.
func Hosted(provider Provider) bool {
	return provider == ProviderFeishu || provider == ProviderDingtalk
}

// Credential is what one connection authenticates with. Which field is used
// depends on the provider: ONES reads only with a personal access token,
// Confluence accepts a token or a domain account, Feishu and DingTalk sign in
// an application with its id and secret.
type Credential struct {
	// PAT is a personal access token, or an application secret for the hosted
	// platforms.
	PAT string
	// Username and Secret are a domain account, Confluence only.
	Username string
	Secret   string
	// AppID names the application for the hosted platforms (Feishu app_id,
	// DingTalk app_key).
	AppID string
}

// Args is the bounded request body of one read. Only the fields the operation
// needs may be set.
type Args struct {
	Team    string
	SpaceID string
	RootID  string
	PageID  string
	AssetID string
	// ParentToken resumes a paginated child listing (Feishu wiki nodes).
	ParentToken string
	// PageToken resumes any other paginated listing.
	PageToken string
}

// The JSON shapes below are the wire contract between the station and the
// server, so their field names stay stable across providers.

// Space is one remote space: a Confluence space, an ONES page group, a Feishu
// wiki space or a DingTalk knowledge base.
type Space struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	RootID string `json:"root_id,omitempty"`
}

// Team is one ONES team a personal access token belongs to.
type Team struct {
	ID   string `json:"id"`
	Name string `json:"name,omitempty"`
}

// Node is one page in a remote tree.
type Node struct {
	ID        string `json:"id"`
	ParentID  string `json:"parent_id,omitempty"`
	Title     string `json:"title"`
	UpdatedAt string `json:"updated_at,omitempty"`
	HasChild  bool   `json:"has_child,omitempty"`
}

// Attachment is one file attached to a page.
type Attachment struct {
	ID          string `json:"id"`
	Filename    string `json:"filename"`
	ContentType string `json:"content_type,omitempty"`
	SizeBytes   int64  `json:"size_bytes,omitempty"`
}

// Page is one page body, in the format the provider returned it. Format names
// how the caller must read Body: "storage" is Confluence storage HTML,
// "blocks" is ONES collaboration JSON, "markdown" is Markdown already (Feishu
// blocks converted, DingTalk sections).
type Page struct {
	ID          string
	Title       string
	UpdatedAt   string
	Format      string
	Body        string
	Attachments []Attachment
}

// Asset is one downloaded attachment.
type Asset struct {
	Filename      string
	ContentType   string
	ContentBase64 string
	TooLarge      bool
}

// SpacesReply, TeamsReply, TreeReply and PageReply are the JSON shapes a read
// returns. Field names are the wire contract between the station and the
// server, so they stay stable across providers.
type SpacesReply struct {
	Account string  `json:"account,omitempty"`
	Spaces  []Space `json:"spaces"`
}

type TeamsReply struct {
	Teams []Team `json:"teams"`
}

type TreeReply struct {
	Account string `json:"account,omitempty"`
	Nodes   []Node `json:"nodes"`
	// NextParent/NextPage resume a listing the provider paginates. Empty means
	// the tree is complete.
	NextParent string `json:"next_parent,omitempty"`
	NextPage   string `json:"next_page,omitempty"`
}

type PagePayload struct {
	ID          string       `json:"id"`
	Title       string       `json:"title"`
	UpdatedAt   string       `json:"updated_at,omitempty"`
	Format      string       `json:"format"`
	Body        string       `json:"body"`
	Attachments []Attachment `json:"attachments,omitempty"`
}

// Errors a caller turns into a message. A provider refusal carries its own
// status and words so the same failure reads the same way in both connection
// modes.
var (
	// ErrUnreachable means the read could not be completed: a transport error,
	// a body that does not parse, or an upstream status that says nothing about
	// the credential.
	ErrUnreachable = errors.New("external knowledge base is unreachable")
	// ErrTooLarge means the object exceeds the caller's size limit.
	ErrTooLarge = errors.New("object exceeds the size limit")
	// ErrCredentialRejected means the platform itself answered 401/403: the
	// credential is wrong, so retrying or rephrasing cannot help.
	ErrCredentialRejected = errors.New("the knowledge base rejected the credential")
)

// Failure is a refused read that keeps its status and its own explanation.
type Failure struct {
	Status  int
	Message string
}

func (e *Failure) Error() string { return e.Message }

func failf(status int, format string, args ...any) error {
	return &Failure{Status: status, Message: fmt.Sprintf(format, args...)}
}

// NormalizeSite turns a configured endpoint into the base URL reads are made
// against. An empty endpoint means the platform's default site. Only a plain
// http(s) origin with an optional path is accepted: a query, fragment or
// embedded credential would change which request is made.
func NormalizeSite(provider Provider, raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		trimmed = DefaultSite(provider)
	}
	if trimmed == "" {
		return "", fmt.Errorf("unsupported knowledge base provider %q", provider)
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || (parsed.Scheme != "https" && parsed.Scheme != "http") ||
		parsed.Hostname() == "" || parsed.User != nil ||
		parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", errors.New("the sync endpoint is not a plain http(s) URL")
	}
	return strings.TrimSuffix(parsed.String(), "/"), nil
}

// ValidID bounds an identifier the way every platform's opaque ids fit.
func ValidID(value string) bool {
	if len(value) == 0 || len(value) > 200 {
		return false
	}
	for _, char := range value {
		if !('a' <= char && char <= 'z' || 'A' <= char && char <= 'Z' || '0' <= char && char <= '9' ||
			char == '-' || char == '_' || char == '.' || char == ':' || char == '=') {
			return false
		}
	}
	return true
}

// Read performs one read for a provider. site is the base URL
// (NormalizeSite's answer); an empty site means the provider's default.
func Read(client Doer, provider Provider, site, operation string, args Args, cred Credential) (any, error) {
	if !Supported(provider) {
		return nil, fmt.Errorf("unsupported knowledge base provider %q", provider)
	}
	base, err := NormalizeSite(provider, site)
	if err != nil {
		return nil, err
	}
	switch provider {
	case ProviderOnes:
		return onesRead(client, base, operation, args, cred)
	case ProviderConfluence:
		return confluenceRead(client, base, operation, args, cred)
	case ProviderFeishu:
		return feishuRead(client, base, operation, args, cred)
	case ProviderDingtalk:
		return dingtalkRead(client, base, operation, args, cred)
	}
	return nil, fmt.Errorf("unsupported knowledge base provider %q", provider)
}
