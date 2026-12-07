package serverconn

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/pem"
	"errors"
	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
	"io"
	"net"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
)

func loopDial(ctx context.Context, network, addr string) (net.Conn, error) {
	var d net.Dialer
	return d.DialContext(ctx, network, addr)
}

const fixtureSample = "\n@cpu\ncpu 10 0 0 90 0 0 0 0 0 0\ncpu 15 0 0 95 0 0 0 0 0 0\n@load\n0.25 1.25 2.50 1/112 90\n@memory\nMemTotal: 100 kB\nMemAvailable: 25 kB\n@storage\nfs 1000 500 500 50% /srv\n@units\nId=app.service\nMainPID=42\nActiveState=active\n\nId=stopped.service\nActiveState=inactive\n\n@units-ok\n@ports\ntcp LISTEN 0 511 0.0.0.0:80 0.0.0.0:* users:((\"app\",pid=42,fd=3))\n@ports-ok\n@end\n"

func TestSSHAndSFTP(t *testing.T) {
	_, priv, e := ed25519.GenerateKey(rand.Reader)
	if e != nil {
		t.Fatal(e)
	}
	signer, e := ssh.NewSignerFromKey(priv)
	if e != nil {
		t.Fatal(e)
	}
	var passwords atomic.Int32
	cfg := ssh.ServerConfig{PasswordCallback: func(_ ssh.ConnMetadata, p []byte) (*ssh.Permissions, error) {
		passwords.Add(1)
		if string(p) != "fixture-pw" {
			return nil, errors.New("denied")
		}
		return nil, nil
	}}
	_, userPrivate, e := ed25519.GenerateKey(rand.Reader)
	if e != nil {
		t.Fatal(e)
	}
	userSigner, e := ssh.NewSignerFromKey(userPrivate)
	if e != nil {
		t.Fatal(e)
	}
	userPEM, e := ssh.MarshalPrivateKey(userPrivate, "")
	if e != nil {
		t.Fatal(e)
	}
	cfg.PublicKeyCallback = func(_ ssh.ConnMetadata, key ssh.PublicKey) (*ssh.Permissions, error) {
		if !bytes.Equal(userSigner.PublicKey().Marshal(), key.Marshal()) {
			return nil, errors.New("denied")
		}
		return nil, nil
	}
	cfg.AddHostKey(signer)
	ln, e := net.Listen("tcp", "127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	defer ln.Close()
	go func() {
		for {
			raw, e := ln.Accept()
			if e != nil {
				return
			}
			go func() {
				defer raw.Close()
				c, ch, req, e := ssh.NewServerConn(raw, &cfg)
				if e != nil {
					return
				}
				defer c.Close()
				go ssh.DiscardRequests(req)
				for incoming := range ch {
					chanIO, requests, e := incoming.Accept()
					if e != nil {
						return
					}
					go func() {
						defer chanIO.Close()
						for r := range requests {
							var body struct{ Cmd string }
							ssh.Unmarshal(r.Payload, &body)
							switch r.Type {
							case "subsystem":
								r.Reply(true, nil)
								srv, e := sftp.NewServer(chanIO, sftp.ReadOnly())
								if e == nil {
									srv.Serve()
									srv.Close()
								}
								return
							case "exec":
								var output string
								switch body.Cmd {
								case sampleCommand:
									output = fixtureSample
								case "printf 'connected\\n'":
									output = "connected\n"
								case procList:
									output = "meminfo\nuptime\n"
								case procReads["/uptime"]:
									output = "10.25 9.00\n"
								default:
									r.Reply(false, nil)
									return
								}
								r.Reply(true, nil)
								io.WriteString(chanIO, output)
								chanIO.SendRequest("exit-status", false, ssh.Marshal(struct{ Status uint32 }{0}))
								return
							default:
								r.Reply(false, nil)
							}
						}
					}()
				}
			}()
		}
	}()
	target := Target{Name: "fixture", Protocol: "ssh", Host: "127.0.0.1", Port: ln.Addr().(*net.TCPAddr).Port, Username: "fixture", AuthType: "password"}
	ctx := context.Background()
	run := func(op, p string) (any, error) { return execute(ctx, target, "fixture-pw", Operation{op, p}, loopDial) }
	_, e = run("test", "")
	var key *HostKey
	if !errors.As(e, &key) || key.Fingerprint != ssh.FingerprintSHA256(signer.PublicKey()) {
		t.Fatalf("unexpected host key %v", e)
	}
	target.Fingerprint = ssh.FingerprintSHA256(userSigner.PublicKey())
	if _, err := run("test", ""); !errors.As(err, &key) || passwords.Load() != 0 {
		t.Fatal("unconfirmed host authenticated")
	}
	target.Fingerprint = key.Fingerprint
	target.AuthType = "private_key"
	if _, e := execute(ctx, target, string(pem.EncodeToMemory(userPEM)), Operation{Operation: "test"}, loopDial); e != nil {
		t.Fatal(e)
	}
	target.AuthType = "password"
	if _, e = run("test", ""); e != nil {
		t.Fatal(e)
	}
	if _, e = execute(ctx, target, "wrong", Operation{Operation: "test"}, loopDial); e == nil {
		t.Fatal("bad password accepted")
	}
	v, e := run("sample", "")
	if e != nil {
		t.Fatal(e)
	}
	s := v.(Sample)
	if s.Status != "available" || s.LoadAverage == nil || *s.LoadAverage != (LoadAverage{0.25, 1.25, 2.5}) || *s.CPU != 50 || s.Memory.Used != 75*1024 || len(s.Services) != 2 || len(s.Services[0].Ports) != 1 || s.Services[0].Health != "unknown" || len(s.Services[1].Ports) != 0 {
		t.Fatalf("sample %+v", s)
	}
	if _, e := run("read", "/random"); e == nil {
		t.Fatal("read outside allowlist")
	}
	v, e = run("read", "/uptime")
	if e != nil || string(v.(File).Content) != "10.25 9.00\n" {
		t.Fatal(v, e)
	}
	root := t.TempDir()
	if e := os.WriteFile(filepath.Join(root, "report.txt"), []byte("contents"), 0600); e != nil {
		t.Fatal(e)
	}
	if e := os.Symlink("/etc/passwd", filepath.Join(root, "outside")); e != nil {
		t.Fatal(e)
	}
	target.Protocol = "sftp"
	target.Root = root
	v, e = run("list", "/")
	if e != nil || len(v.(Listing).Entries) != 1 {
		t.Fatal(v, e)
	}
	v, e = run("read", "/report.txt")
	if e != nil || string(v.(File).Content) != "contents" {
		t.Fatal(v, e)
	}
	if _, e = run("read", "/outside"); e == nil {
		t.Fatal("followed symlink")
	}
	v, e = run("sample", "")
	if e != nil || v.(Sample).Reason != "file_transfer_only" {
		t.Fatal(v, e)
	}
}
