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
}

type Request struct {
	Type          string `json:"type"`
	ResourceID    string `json:"resource_id"`
	Kind          string `json:"kind"`
	Operation     string `json:"operation"`
	Target        string `json:"target"`
	Adapter       string `json:"adapter,omitempty"`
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

func IsServerOperation(op string) bool {
	switch op {
	case "test", "sample", "list", "read", "exec":
		return true
	default:
		return false
	}
}

func (r Request) ValidServerCall() bool {
	return r.Kind == "server" && IsServerOperation(r.Operation) && r.Auth.Mode == "fixed" && r.Auth.Username == "" && r.Auth.Secret == "" && len(r.Auth.Headers) == 0 && r.ContentLength > 0 && r.ContentLength <= MaxServerCallBytes && r.Target == "" && r.Adapter == "" && r.Repository == "" && r.Query == "" && r.ActivityPath == "" && !r.VersionTwo && r.ReleaseSHA256 == ""
}

// MaxStationUpgradeBytes bounds the CLI archive a station installs.
const MaxStationUpgradeBytes = 80 << 20

// ValidStationUpgrade describes a station replacing its own executable with
// the server's CLI archive. Target names the station's "goos/goarch" and the
// resource is the station's own relay ID.
func (r Request) ValidStationUpgrade() bool {
	goos, goarch, _ := strings.Cut(r.Target, "/")
	return r.Kind == "station" && r.Operation == "upgrade" && r.Auth.Mode == "fixed" && r.Auth.Username == "" && r.Auth.Secret == "" && len(r.Auth.Headers) == 0 && r.ContentLength > 0 && r.ContentLength <= MaxStationUpgradeBytes && SupportedPlatform(goos, goarch) && validSHA256(r.ReleaseSHA256) && r.Adapter == "" && r.Repository == "" && r.Query == "" && r.ActivityPath == "" && !r.VersionTwo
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
}

type End struct {
	Type string `json:"type"`
}
