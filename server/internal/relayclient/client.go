//go:build linux || windows

// Package relayclient maintains the authenticated outbound connection for a workspace relay.
package relayclient

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const maxIdentityBytes = 64 << 10

type Client struct {
	Version     string // CLI build version reported by relay run.
	directory   string
	roots       *x509.CertPool
	idleTimeout time.Duration
	retryDelay  time.Duration
}

func New(profileDir string) *Client {
	return &Client{directory: filepath.Join(profileDir, "relay"), idleTimeout: 90 * time.Second, retryDelay: time.Second}
}

type identity struct {
	ServerURL string `json:"server_url"`
	RelayID   string `json:"relay_id"`
	Token     string `json:"token"`
}

func validToken(s string) bool {
	if len(s) == 0 || len(s) > 8192 {
		return false
	}
	for i := range len(s) {
		if s[i] < 0x21 || s[i] > 0x7e {
			return false
		}
	}
	return true
}

func serverBase(raw string) (string, error) {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return "", errors.New("relay server requires an HTTPS base URL without credentials, query or fragment")
	}
	return strings.TrimRight(u.String(), "/"), nil
}

func (c *Client) Enroll(ctx context.Context, serverURL, code string) error {
	base, err := serverBase(serverURL)
	if err != nil {
		return err
	}
	if !validToken(code) {
		return errors.New("invalid relay enrollment code")
	}
	dir, err := openRelayDirectory(c.directory, true)
	if err != nil {
		return err
	}
	defer dir.Close()
	// Allocate the private destination before redeeming the single-use code.
	f, err := createIdentityTemp(dir)
	if err != nil {
		return err
	}
	published := false
	defer func() {
		if !published {
			discardIdentityTemp(dir, f)
		}
		f.Close()
	}()
	body, err := json.Marshal(map[string]string{"enrollment_token": code, "platform": runtime.GOOS})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, base+"/api/relay/enroll", bytes.NewReader(body))
	if err != nil {
		return errors.New("invalid enrollment endpoint")
	}
	req.Header.Set("Content-Type", "application/json")
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.TLSClientConfig = &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: c.roots}
	defer transport.CloseIdleConnections()
	client := &http.Client{Transport: transport, Timeout: 30 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("contact relay enrollment endpoint: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("relay enrollment rejected (HTTP %d)", resp.StatusCode)
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, maxIdentityBytes+1))
	if err != nil {
		return errors.New("could not read relay enrollment response")
	}
	var id identity
	if len(data) > maxIdentityBytes || json.Unmarshal(data, &id) != nil || !validToken(id.Token) || !validToken(id.RelayID) {
		return errors.New("invalid relay enrollment response")
	}
	id.ServerURL = base
	data, err = json.Marshal(id)
	if err != nil {
		return err
	}
	data, err = protect(data)
	if err != nil {
		return err
	}
	if _, err := f.Write(data); err != nil {
		return err
	}
	if err := f.Sync(); err != nil {
		return err
	}
	if err := publishIdentity(dir, f); err != nil {
		return err
	}
	published = true
	return nil
}

func loadIdentity(dir string) (identity, error) {
	data, err := readSiteFile(dir, "identity", maxIdentityBytes)
	if err != nil {
		return identity{}, err
	}
	if len(data) == 0 || len(data) > maxIdentityBytes {
		return identity{}, errors.New("invalid relay identity file")
	}
	data, err = unprotect(data)
	if err != nil {
		return identity{}, err
	}
	var id identity
	if json.Unmarshal(data, &id) != nil || !validToken(id.Token) || !validToken(id.RelayID) {
		return identity{}, errors.New("invalid stored relay identity")
	}
	id.ServerURL, err = serverBase(id.ServerURL)
	return id, err
}
