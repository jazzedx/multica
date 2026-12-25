package handler

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"strings"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/serverconn"
)

// A sampling key is bound to a single direct SSH destination, never to an
// address supplied by a request. Tasks and connection tests keep using the
// workspace's original credential.
type sshSampler struct {
	Workspace   string `json:"workspace_id"`
	ID          string `json:"server_id"`
	Host        string `json:"host"`
	Port        int    `json:"port"`
	Fingerprint string `json:"host_fingerprint"`
	Username    string `json:"username"`
	PrivateKey  string `json:"private_key"`
}

var errSamplerConfig = errors.New("invalid SSH sampler configuration")

// ConfigureSSHSamplers runs before serving requests. Reject an invalid file
// rather than silently reverting the configured monitors to task credentials.
func (h *Handler) ConfigureSSHSamplers(path string) error {
	if path == "" {
		return nil
	}
	f, err := os.Open(path)
	if err != nil {
		return errSamplerConfig
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() || st.Mode().Perm()&0077 != 0 || st.Size() > 4<<20 {
		return errSamplerConfig
	}
	data, err := io.ReadAll(io.LimitReader(f, (4<<20)+1))
	if err != nil || len(data) > 4<<20 {
		return errSamplerConfig
	}
	var rows []sshSampler
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if dec.Decode(&rows) != nil || dec.Decode(new(any)) != io.EOF || len(rows) == 0 {
		return errSamplerConfig
	}
	entries := make(map[string]sshSampler, len(rows))
	for _, row := range rows {
		id, e1 := uuid.Parse(row.ID)
		ws, e2 := uuid.Parse(row.Workspace)
		_, duplicate := entries[row.ID]
		target := serverconn.Target{Name: "Sampler", Host: row.Host, Port: row.Port, Protocol: "ssh", AuthType: "private_key", Username: row.Username, Fingerprint: row.Fingerprint}
		if e1 != nil || e2 != nil || id == uuid.Nil || ws == uuid.Nil || id.String() != row.ID || ws.String() != row.Workspace || duplicate ||
			row.Fingerprint == "" || strings.EqualFold(strings.TrimSpace(row.Username), "root") || target.Validate() != nil || target.ValidateCredential(row.PrivateKey) != nil {
			return errSamplerConfig
		}
		entries[row.ID] = row
	}
	h.sshSamplers = entries
	return nil
}

func (h *Handler) samplingConnection(s savedServer) (savedServer, string, error) {
	if cfg, ok := h.sshSamplers[s.ID]; ok {
		if s.RelayID.Valid || s.Protocol != "ssh" || s.Workspace != cfg.Workspace || s.Host != cfg.Host || s.Port != cfg.Port || s.Fingerprint != cfg.Fingerprint {
			return savedServer{}, "", errSamplerConfig
		}
		s.Username = cfg.Username
		s.AuthType = "private_key"
		s.cipher = nil
		return s, cfg.PrivateKey, nil
	}
	if h.VCSSecretBox == nil {
		return savedServer{}, "", errSamplerConfig
	}
	secret, err := h.VCSSecretBox.OpenWithAAD(s.cipher, s.aad())
	if err != nil {
		return savedServer{}, "", err
	}
	return s, string(secret), nil
}
