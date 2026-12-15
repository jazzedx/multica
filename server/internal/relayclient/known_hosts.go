//go:build linux || windows

package relayclient

import (
	"bytes"
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base64"
	"io"
	"net"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"github.com/multica-ai/multica/server/internal/serverconn"
	"golang.org/x/crypto/ssh"
	"golang.org/x/crypto/ssh/knownhosts"
)

func currentKnownHostKeys(t serverconn.Target) ([]ssh.PublicKey, error) {
	home, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(home) {
		return nil, serverconn.ErrSSHHostUntrusted
	}
	f, err := openKnownHosts(home)
	if err != nil {
		return nil, serverconn.ErrSSHHostUntrusted
	}
	defer f.Close()
	const maxKnownHosts = 8 << 20
	data, err := io.ReadAll(io.LimitReader(f, maxKnownHosts+1))
	if err != nil || len(data) > maxKnownHosts {
		return nil, serverconn.ErrSSHHostUntrusted
	}
	return exactKnownHostKeys(data, t.Host, t.Port)
}

func exactKnownHostKeys(data []byte, host string, port int) ([]ssh.PublicKey, error) {
	endpoint := knownhosts.Normalize(net.JoinHostPort(strings.ToLower(host), strconv.Itoa(port)))
	var keys []ssh.PublicKey
	revoked := make(map[string]bool)
	for line := range bytes.Lines(data) {
		line = bytes.TrimSpace(line)
		if len(line) == 0 || line[0] == '#' {
			continue
		}
		marker, hosts, key, _, _, err := ssh.ParseKnownHosts(line)
		if err != nil {
			return nil, serverconn.ErrSSHHostUntrusted
		}
		if marker == "revoked" {
			revoked[string(key.Marshal())] = true
			continue
		}
		if line[0] == '@' {
			continue
		}
		if _, cert := key.(*ssh.Certificate); cert {
			continue
		}
		// Negated host lists cannot provide an independent affirmative binding.
		if slices.ContainsFunc(hosts, func(h string) bool { return strings.HasPrefix(h, "!") }) {
			continue
		}
		if slices.ContainsFunc(hosts, func(h string) bool { return matchesExactHost(h, endpoint) }) {
			keys = append(keys, key)
		}
	}
	keys = slices.DeleteFunc(keys, func(key ssh.PublicKey) bool { return revoked[string(key.Marshal())] })
	if len(keys) == 0 {
		return nil, serverconn.ErrSSHHostUntrusted
	}
	return keys, nil
}

func matchesExactHost(entry, endpoint string) bool {
	if strings.EqualFold(entry, endpoint) {
		return true
	}
	// OpenSSH |1| entries use HMAC-SHA1 over the normalized host and port.
	parts := strings.Split(entry, "|")
	if len(parts) != 4 || parts[0] != "" || parts[1] != "1" {
		return false
	}
	salt, err := base64.StdEncoding.DecodeString(parts[2])
	if err != nil || len(salt) != sha1.Size {
		return false
	}
	expected, err := base64.StdEncoding.DecodeString(parts[3])
	if err != nil {
		return false
	}
	mac := hmac.New(sha1.New, salt)
	mac.Write([]byte(endpoint))
	return hmac.Equal(expected, mac.Sum(nil))
}
