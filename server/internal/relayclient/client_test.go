//go:build windows || linux

package relayclient

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync/atomic"
	"testing"
)

func TestEnrollPersistsIssuedIdentityAndRejectsUsedCode(t *testing.T) {
	code, token := rand.Text(), rand.Text()
	var calls atomic.Int32
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != "POST" || r.URL.Path != "/api/relay/enroll" || r.Header.Get("Authorization") != "" {
			t.Error("unexpected registration request")
		}
		var req map[string]string
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil || len(req) != 2 || req["enrollment_token"] != code || req["platform"] != runtime.GOOS {
			t.Error("incorrect registration fields")
		}
		if calls.Add(1) > 1 {
			http.Error(w, code, http.StatusUnauthorized)
			return
		}
		json.NewEncoder(w).Encode(map[string]string{"relay_id": "site-1", "token": token})
	}))
	defer server.Close()
	client := New(t.TempDir())
	client.roots = server.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
	if err := client.Enroll(context.Background(), server.URL, code); err != nil {
		t.Fatal(err)
	}
	if err := client.Enroll(context.Background(), server.URL, code); err == nil || strings.Contains(err.Error(), code) {
		t.Fatal("reused registration should fail without disclosing the code")
	}
	id, err := loadIdentity(client.directory)
	if err != nil || id.ServerURL != server.URL || id.RelayID != "site-1" || id.Token != token {
		t.Fatal("issued identity was not preserved")
	}
	path := filepath.Join(client.directory, "identity")
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(data, []byte(code)) {
		t.Fatal("enrollment code was retained")
	}
	if runtime.GOOS == "windows" {
		if bytes.Contains(data, []byte(token)) || bytes.Contains(data, []byte(server.URL)) {
			t.Fatal("stored identity must be encrypted")
		}
	} else {
		info, err := os.Stat(path)
		if err != nil || info.Mode().Perm() != 0600 {
			t.Fatal("identity must be private")
		}
		if err := os.Chmod(path, 0644); err != nil {
			t.Fatal(err)
		}
		if _, err := loadIdentity(client.directory); err == nil {
			t.Fatal("unsafe identity permissions accepted")
		}
	}
}

func TestCredentialsRequireTLSAndAreNeverRedirected(t *testing.T) {
	var leaked atomic.Bool
	dest := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { leaked.Store(true) }))
	defer dest.Close()
	source := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, dest.URL, http.StatusTemporaryRedirect)
	}))
	defer source.Close()
	c := New(t.TempDir())
	code := rand.Text()
	for _, base := range []string{"http://127.0.0.1", "ws://example.org", "https://user@example.org", "https://example.org?secret=1"} {
		if err := c.Enroll(t.Context(), base, code); err == nil {
			t.Error("accepted invalid server base")
		}
	}
	if err := c.Enroll(t.Context(), source.URL, code); err == nil {
		t.Fatal("accepted untrusted TLS certificate")
	}
	c.roots = source.Client().Transport.(*http.Transport).TLSClientConfig.RootCAs
	if err := c.Enroll(t.Context(), source.URL, code); err == nil || leaked.Load() {
		t.Fatal("enrollment redirect accepted")
	}
	enrolledClient := enrolled(t, func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, dest.URL, http.StatusTemporaryRedirect)
	})
	if err := enrolledClient.Run(t.Context()); err == nil || leaked.Load() {
		t.Fatal("connection redirect accepted")
	}
	enrolledClient.roots = nil
	if err := enrolledClient.Run(t.Context()); err == nil {
		t.Fatal("connected to untrusted TLS server")
	}
}
