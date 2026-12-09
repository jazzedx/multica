package serverconn

import (
	"encoding/json"

	"github.com/google/uuid"
)

// RelayResourceID identifies a provisioned server account before a workspace record exists.
// Excluding the fingerprint lets SSH and SFTP probe the same account before confirmation.
func (t Target) RelayResourceID() string {
	data, _ := json.Marshal([]any{"multica/workspace-server", t.Protocol, t.Host, t.Port, t.Username, t.AuthType, t.Root})
	return uuid.NewSHA1(uuid.NameSpaceURL, data).String()
}

type RelayCall struct {
	Target  Target `json:"target"`
	Path    string `json:"path,omitempty"`
	Command string `json:"command,omitempty"`
	Timeout int    `json:"timeout_seconds,omitempty"`
	Secret  string `json:"secret"`
}
