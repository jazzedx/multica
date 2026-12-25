package cli

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// DaemonCredentialPrefix marks the credential a daemon trades its user login
// for (see the server's /api/daemon/credential).
const DaemonCredentialPrefix = "mdc_"

const daemonCredentialFileName = "daemon_credential.json"

// DaemonCredential is the daemon's own login, kept next to the profile config.
// LoginFingerprint ties it to the user login it was issued for: after
// `multica login` switches accounts or servers the daemon trades the new login
// instead of acting as the old one.
type DaemonCredential struct {
	ServerURL        string `json:"server_url"`
	DaemonID         string `json:"daemon_id"`
	LoginFingerprint string `json:"login_fingerprint"`
	Token            string `json:"token"`
}

// LoginFingerprint identifies a user login without storing it twice.
func LoginFingerprint(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

func daemonCredentialPath(profile string) (string, error) {
	dir, err := ProfileDir(profile)
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, daemonCredentialFileName), nil
}

// LoadDaemonCredential returns the stored credential, or ok=false when there
// is none or it cannot be read.
func LoadDaemonCredential(profile string) (DaemonCredential, bool) {
	path, err := daemonCredentialPath(profile)
	if err != nil {
		return DaemonCredential{}, false
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return DaemonCredential{}, false
	}
	var cred DaemonCredential
	if json.Unmarshal(data, &cred) != nil || !strings.HasPrefix(cred.Token, DaemonCredentialPrefix) {
		return DaemonCredential{}, false
	}
	return cred, true
}

// SaveDaemonCredential writes the credential atomically, readable only by the
// owner.
func SaveDaemonCredential(profile string, cred DaemonCredential) error {
	path, err := daemonCredentialPath(profile)
	if err != nil {
		return err
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("create daemon credential directory: %w", err)
	}
	data, err := json.MarshalIndent(cred, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".daemon-credential-*.tmp")
	if err != nil {
		return fmt.Errorf("create temp daemon credential file: %w", err)
	}
	tmpPath := tmp.Name()
	if err := tmp.Chmod(0o600); err != nil {
		tmp.Close()
		os.Remove(tmpPath)
		return fmt.Errorf("chmod temp daemon credential file: %w", err)
	}
	if _, err := tmp.Write(append(data, '\n')); err != nil {
		tmp.Close()
		os.Remove(tmpPath)
		return fmt.Errorf("write temp daemon credential file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmpPath)
		return fmt.Errorf("close temp daemon credential file: %w", err)
	}
	if err := os.Rename(tmpPath, path); err != nil {
		os.Remove(tmpPath)
		return fmt.Errorf("rename daemon credential file: %w", err)
	}
	return nil
}

// ClearDaemonCredential removes the stored credential.
func ClearDaemonCredential(profile string) error {
	path, err := daemonCredentialPath(profile)
	if err != nil {
		return err
	}
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}
