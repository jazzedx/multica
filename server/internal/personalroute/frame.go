// Package personalroute seals one-shot personal tool calls for a single enrolled host.
package personalroute

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"encoding/hex"
	"encoding/json"
	"errors"
	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/pkg/protocol"
	"io"
	"os"
	"path/filepath"
	"runtime"
)

const (
	Capability      = "personal-query-v1"
	Proof           = "daemon:personal_query_proof"
	ChallengeHeader = "X-Multica-Personal-Challenge"
	Request         = "daemon:personal_query"
	Response        = "daemon:personal_query_result"
	MaxInput        = 32 << 10
	MaxOutput       = 2 << 20
	MaxFrame        = 3 << 20
)

var ErrUnavailable = errors.New("personal query runtime unavailable")

type Route struct {
	RuntimeID string
	key       cipher.AEAD
}
type Frame struct {
	ID      string `json:"id"`
	Runtime string `json:"runtime"`
	Data    []byte `json:"data"`
}

// Load reads a deployment-enrolled key. The process never accepts key material from the network.
func Load(id, path string) (*Route, error) {
	if parsed, err := uuid.Parse(id); err != nil || parsed.String() != id || !filepath.IsAbs(path) {
		return nil, ErrUnavailable
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, ErrUnavailable
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || (runtime.GOOS != "windows" && info.Mode().Perm()&0077 != 0) {
		return nil, ErrUnavailable
	}
	raw, err := io.ReadAll(io.LimitReader(f, 129))
	if err != nil || len(raw) > 128 {
		return nil, ErrUnavailable
	}
	defer clear(raw)
	key := make([]byte, 32)
	encoded := bytes.TrimSpace(raw)
	if len(encoded) != 64 {
		return nil, ErrUnavailable
	}
	if _, err = hex.Decode(key, encoded); err != nil {
		return nil, ErrUnavailable
	}
	defer clear(key)
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, ErrUnavailable
	}
	aead, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return nil, ErrUnavailable
	}
	return &Route{id, aead}, nil
}
func aad(kind, id, runtime string) []byte {
	return []byte(Capability + "\x00" + kind + "\x00" + runtime + "\x00" + id)
}
func limit(kind string) int {
	if kind == Proof {
		return 0
	}
	if kind == Request {
		return MaxInput
	}
	if kind == Response {
		return MaxOutput
	}
	return -1
}
func (r *Route) Seal(kind, id string, data []byte) ([]byte, error) {
	if _, err := uuid.Parse(id); err != nil || len(data) > limit(kind) {
		return nil, ErrUnavailable
	}
	f := Frame{id, r.RuntimeID, r.key.Seal(nil, nil, data, aad(kind, id, r.RuntimeID))}
	p, err := json.Marshal(f)
	if err != nil {
		return nil, ErrUnavailable
	}
	return json.Marshal(protocol.Message{Type: kind, Payload: p})
}
func (r *Route) Open(kind string, f Frame) ([]byte, error) {
	max := limit(kind)
	if max < 0 || len(f.Data) < r.key.Overhead() || len(f.Data) > max+r.key.Overhead() || f.Runtime != r.RuntimeID {
		return nil, ErrUnavailable
	}
	if _, err := uuid.Parse(f.ID); err != nil {
		return nil, ErrUnavailable
	}
	data, err := r.key.Open(nil, nil, f.Data, aad(kind, f.ID, f.Runtime))
	if err != nil {
		return nil, ErrUnavailable
	}
	return data, nil
}
