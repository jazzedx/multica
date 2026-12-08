// Package relayprotocol defines the authenticated workspace relay wire format.
package relayprotocol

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
}

// Server credentials can exceed the metadata frame size after JSON escaping.
// The bounded request body carries them along with the fixed SSH target.
const MaxServerCallBytes = 512 << 10
const MaxServerResultBytes = 2 << 20

// SSHHostUntrusted is the JSON error code of a station's dynamic SSH trust denial.
const SSHHostUntrusted = "ssh_host_untrusted"

func IsServerOperation(op string) bool {
	switch op {
	case "test", "sample", "list", "read":
		return true
	default:
		return false
	}
}

func (r Request) ValidServerCall() bool {
	return r.Kind == "server" && IsServerOperation(r.Operation) && r.Auth.Mode == "fixed" && r.Auth.Username == "" && r.Auth.Secret == "" && len(r.Auth.Headers) == 0 && r.ContentLength > 0 && r.ContentLength <= MaxServerCallBytes && r.Target == "" && r.Adapter == "" && r.Repository == "" && r.Query == "" && r.ActivityPath == "" && !r.VersionTwo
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
