// Package relayprotocol defines the authenticated workspace relay wire format.
package relayprotocol

import "strings"

const MaxFrameBytes = 64 << 10

type Invoke struct {
	Type       string `json:"type"`
	ID         string `json:"id"`
	ResourceID string `json:"resource_id"`
	Kind       string `json:"kind"`
	Operation  string `json:"operation"`
}

type Auth struct {
	Mode     string            `json:"mode"`
	Username string            `json:"username,omitempty"`
	Secret   string            `json:"secret,omitempty"`
	Headers  map[string]string `json:"headers,omitempty"`
	// Token is the service token a station issued earlier for this personal
	// account; the station validates it and issues a new one when rejected.
	// Only sent once a station has issued one, so older stations never see it.
	Token string `json:"token,omitempty"`
	// PAT is a personal access token the caller supplied for this call. It
	// replaces Username/Secret when a sync source stores its own credential,
	// and the adapter authenticates the upstream service with it directly.
	PAT string `json:"pat,omitempty"`
}

// MaxPATBytes bounds a personal access token carried to a station.
const MaxPATBytes = 4 << 10

// Knowledge-base sync runs inside the station, not through an MCP server: a
// kbsync call names the provider and the read it wants, and the station talks
// to the upstream wiki itself. Reaching a new platform means teaching the
// station a provider, never installing an MCP package on it.
const (
	KBSyncKind      = "kbsync"
	ProviderOnes    = "ones"
	ProviderConflue = "confluence"
	// ProviderFeishu and ProviderDingtalk name the hosted platforms: their
	// sites are fixed API hosts, and a connection signs in an application
	// rather than a member's personal account.
	ProviderFeishu   = "feishu"
	ProviderDingtalk = "dingtalk"
	MaxKBSyncArgSize = 16 << 10
	// MaxKBSyncSiteBytes bounds the endpoint override a sync call may carry.
	MaxKBSyncSiteBytes = 2 << 10
	// MaxKBSyncReplyBytes bounds one sync read reply — a page tree or body.
	MaxKBSyncReplyBytes = 8 << 20
)

// IsKBSyncOperation reports whether op names one native sync read.
func IsKBSyncOperation(op string) bool {
	switch op {
	case "teams", "spaces", "tree", "page", "asset":
		return true
	}
	return false
}

// ValidKBSyncCall describes a native sync read: a provider, one of its reads,
// and a bounded JSON argument body. Credentials are the caller's own — a
// personal access token, or the domain account a personal station call carries.
func (r Request) ValidKBSyncCall() bool {
	if r.Kind != KBSyncKind || !IsKBSyncOperation(r.Operation) {
		return false
	}
	switch r.Provider {
	case ProviderOnes, ProviderConflue, ProviderFeishu, ProviderDingtalk:
	default:
		return false
	}
	if r.ContentLength <= 0 || r.ContentLength > MaxKBSyncArgSize {
		return false
	}
	if r.Auth.Mode != "personal" || len(r.Auth.Headers) != 0 || r.Auth.Token != "" {
		return false
	}
	if r.Auth.PAT != "" {
		if len(r.Auth.PAT) > MaxPATBytes {
			return false
		}
		for i := 0; i < len(r.Auth.PAT); i++ {
			if r.Auth.PAT[i] < 0x21 || r.Auth.PAT[i] > 0x7e {
				return false
			}
		}
	}
	if r.Repository != "" || r.Query != "" || r.ActivityPath != "" || r.VersionTwo || r.ReleaseSHA256 != "" {
		return false
	}
	return true
}

// MaxTokenBytes bounds a cached service token in either direction.
const MaxTokenBytes = 16 << 10

// ValidToken reports whether a station-issued token is safe to cache.
func ValidToken(token string) bool {
	if token == "" || len(token) > MaxTokenBytes {
		return false
	}
	for i := 0; i < len(token); i++ {
		if token[i] < 0x21 || token[i] > 0x7e {
			return false
		}
	}
	return true
}

type Request struct {
	Type       string `json:"type"`
	ResourceID string `json:"resource_id"`
	Kind       string `json:"kind"`
	Operation  string `json:"operation"`
	Target     string `json:"target"`
	Adapter    string `json:"adapter,omitempty"`
	// Provider names the code host API behind a gitlab-kind call: empty for
	// GitLab, "gitea" or "forgejo" otherwise. Older stations know only GitLab.
	Provider      string `json:"provider,omitempty"`
	Repository    string `json:"repository,omitempty"`
	Query         string `json:"query,omitempty"`
	ActivityPath  string `json:"activity_path,omitempty"`
	VersionTwo    bool   `json:"version_two,omitempty"`
	ContentLength int64  `json:"content_length"`
	Auth          Auth   `json:"auth"`
	// ReleaseSHA256 is the archive digest of a station upgrade.
	ReleaseSHA256 string `json:"release_sha256,omitempty"`
}

// Server credentials can exceed the metadata frame size after JSON escaping.
// The bounded request body carries them along with the fixed SSH target.
const MaxServerCallBytes = 512 << 10
const MaxServerResultBytes = 2 << 20

// SSHHostUntrusted is the JSON error code of a station's dynamic SSH trust denial.
const SSHHostUntrusted = "ssh_host_untrusted"

// WorkspaceConnectionsDisabled is the JSON error code of a station that turned
// down a call only because its operator has not enabled workspace connections.
const WorkspaceConnectionsDisabled = "workspace_connections_disabled"

// CodeHostTokenScope is the JSON error code of a code host that answered a
// station's token check with a permission denial instead of an unknown token.
const CodeHostTokenScope = "code_host_token_scope"

func IsServerOperation(op string) bool {
	switch op {
	case "test", "sample", "list", "read", "exec":
		return true
	default:
		return false
	}
}

func (r Request) ValidServerCall() bool {
	return r.Kind == "server" && IsServerOperation(r.Operation) && r.Auth.Mode == "fixed" && r.Auth.Username == "" && r.Auth.Secret == "" && len(r.Auth.Headers) == 0 && r.Auth.Token == "" && r.ContentLength > 0 && r.ContentLength <= MaxServerCallBytes && r.Target == "" && r.Adapter == "" && r.Provider == "" && r.Repository == "" && r.Query == "" && r.ActivityPath == "" && !r.VersionTwo && r.ReleaseSHA256 == ""
}

// MaxStationUpgradeBytes bounds the CLI archive a station installs.
const MaxStationUpgradeBytes = 80 << 20

// ValidStationUpgrade describes a station replacing its own executable with
// the server's CLI archive. Target names the station's "goos/goarch" and the
// resource is the station's own relay ID.
func (r Request) ValidStationUpgrade() bool {
	goos, goarch, _ := strings.Cut(r.Target, "/")
	return r.Kind == "station" && r.Operation == "upgrade" && r.Auth.Mode == "fixed" && r.Auth.Username == "" && r.Auth.Secret == "" && len(r.Auth.Headers) == 0 && r.Auth.Token == "" && r.ContentLength > 0 && r.ContentLength <= MaxStationUpgradeBytes && SupportedPlatform(goos, goarch) && validSHA256(r.ReleaseSHA256) && r.Adapter == "" && r.Provider == "" && r.Repository == "" && r.Query == "" && r.ActivityPath == "" && !r.VersionTwo
}

func validSHA256(s string) bool {
	if len(s) != 64 {
		return false
	}
	for _, c := range s {
		if !('0' <= c && c <= '9' || 'a' <= c && c <= 'f') {
			return false
		}
	}
	return true
}

type Response struct {
	Type        string `json:"type"`
	Status      int    `json:"status"`
	ContentType string `json:"content_type"`
	// Absent when pagination is unknown, zero on a known last page.
	ActivityNextPage *int `json:"activity_next_page,omitempty"`
	// Token is a service token the station issued during this call for the
	// personal account; the server caches it for the next call.
	Token string `json:"token,omitempty"`
	// UpstreamStatus is the code host's own HTTP status when the station
	// reports a non-2xx response from it, so the server can distinguish an
	// upstream 5xx from a relay forwarding failure.
	UpstreamStatus int `json:"upstream_status,omitempty"`
}

// IssuedTokenHeader carries an issued token from a station operation to the
// response head; writers move it into Response.Token and never forward it.
const IssuedTokenHeader = "X-Relay-Issued-Token"

type End struct {
	Type  string `json:"type"`
	Error string `json:"error,omitempty"`
}
