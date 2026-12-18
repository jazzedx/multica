package handler

import (
	"bytes"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/json"
	"encoding/pem"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/serverconn"
	"github.com/multica-ai/multica/server/internal/util/secretbox"
	"golang.org/x/crypto/ssh"
)

func TestSSHSamplerIsolation(t *testing.T) {
	_, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	block, err := ssh.MarshalPrivateKey(key, "test")
	if err != nil {
		t.Fatal(err)
	}
	cfg := sshSampler{Workspace: uuid.NewString(), ID: uuid.NewString(), Host: "node.example.test", Port: 22, Username: "viewer", Fingerprint: "SHA256:" + strings.Repeat("A", 43), PrivateKey: string(pem.EncodeToMemory(block))}
	path := filepath.Join(t.TempDir(), "keys")
	write := func(rows ...sshSampler) {
		b, err := json.Marshal(rows)
		if err != nil {
			t.Fatal(err)
		}
		if err = os.WriteFile(path, b, 0600); err != nil {
			t.Fatal(err)
		}
	}
	box, err := secretbox.New(bytes.Repeat([]byte{7}, 32))
	if err != nil {
		t.Fatal(err)
	}
	h := &Handler{VCSSecretBox: box}
	write(cfg)
	if err = h.ConfigureSSHSamplers(path); err != nil {
		t.Fatal(err)
	}
	s := savedServer{serverSummary: serverSummary{Workspace: cfg.Workspace, ID: cfg.ID, Target: serverconn.Target{Host: cfg.Host, Port: cfg.Port, Fingerprint: cfg.Fingerprint, Protocol: "ssh", AuthType: "password", Username: "admin"}}}
	seal := func(x *savedServer) {
		var err error
		x.cipher, err = box.SealWithAAD([]byte("fixture"), x.aad())
		if err != nil {
			t.Fatal(err)
		}
	}
	seal(&s)
	monitor, secret, err := h.samplingConnection(s)
	if err != nil || monitor.Username != cfg.Username || monitor.AuthType != "private_key" || monitor.cipher != nil || secret != cfg.PrivateKey {
		t.Fatal("monitor did not receive the dedicated key")
	}
	if s.Username != "admin" || s.AuthType != "password" {
		t.Fatal("task credentials changed")
	}
	if task, err := box.OpenWithAAD(s.cipher, s.aad()); err != nil || string(task) != "fixture" {
		t.Fatal("task credential became unreadable")
	}
	for _, change := range []func(*savedServer){
		func(x *savedServer) { x.Host = "other.example.test" }, func(x *savedServer) { x.Workspace = uuid.NewString() }, func(x *savedServer) { x.Port++ }, func(x *savedServer) { x.Protocol = "sftp" }, func(x *savedServer) { x.Fingerprint = "" }, func(x *savedServer) { x.RelayID.Valid = true },
	} {
		other := s
		change(&other)
		seal(&other)
		if _, secret, err = h.samplingConnection(other); err == nil || secret != "" {
			t.Fatal("changed binding did not fail closed")
		}
	}
	s.ID = uuid.NewString()
	seal(&s)
	if orig, secret, err := h.samplingConnection(s); err != nil || secret != "fixture" || orig.Username != "admin" {
		t.Fatal("unconfigured server changed")
	}
	write(cfg, cfg)
	if h.ConfigureSSHSamplers(path) == nil {
		t.Fatal("duplicate accepted")
	}
	bad := cfg
	bad.Username = "root"
	write(bad)
	if h.ConfigureSSHSamplers(path) == nil {
		t.Fatal("root sampler accepted")
	}
	bad = cfg
	bad.PrivateKey = "invalid"
	write(bad)
	if h.ConfigureSSHSamplers(path) == nil {
		t.Fatal("invalid key accepted")
	}
	write(cfg)
	if err = os.Chmod(path, 0644); err != nil {
		t.Fatal(err)
	}
	if h.ConfigureSSHSamplers(path) == nil {
		t.Fatal("readable file accepted")
	}
}
