package serverconn

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/elliptic"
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
	"time"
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
	ln := startTestSSHServer(t, &cfg)
	target := Target{Name: "fixture", Protocol: "ssh", Host: "127.0.0.1", Port: ln.Addr().(*net.TCPAddr).Port, Username: "fixture", AuthType: "password"}
	ctx := context.Background()
	for _, protocol := range []string{"ssh", "sftp"} {
		unconfirmed := target
		unconfirmed.Protocol = protocol
		observed, err := probeHostKey(ctx, unconfirmed, loopDial)
		if err != nil || observed != ssh.FingerprintSHA256(signer.PublicKey()) || passwords.Load() != 0 {
			t.Fatalf("%s key exchange did not return the unauthenticated fingerprint: %v", protocol, err)
		}
	}
	run := func(op, p string) (any, error) {
		return execute(ctx, target, "fixture-pw", Operation{Operation: op, Path: p}, loopDial)
	}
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
	if _, e = execute(ctx, target, "fixture-pw", Operation{Operation: "exec", Command: "fixture-fail"}, loopDial); !errors.Is(e, ErrOperation) {
		t.Fatalf("sftp exec: %v", e)
	}
}

func TestSSHExec(t *testing.T) {
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		t.Fatal(err)
	}
	cfg := ssh.ServerConfig{PasswordCallback: func(ssh.ConnMetadata, []byte) (*ssh.Permissions, error) { return nil, nil }}
	cfg.AddHostKey(signer)
	ln := startTestSSHServer(t, &cfg)
	target := Target{Name: "fixture", Protocol: "ssh", Host: "127.0.0.1", Port: ln.Addr().(*net.TCPAddr).Port, Username: "fixture", AuthType: "password", Fingerprint: ssh.FingerprintSHA256(signer.PublicKey())}
	v, err := execute(t.Context(), target, "pw", Operation{Operation: "exec", Command: "fixture-fail"}, loopDial)
	if err != nil {
		t.Fatal(err)
	}
	if r := v.(ExecResult); r.ExitCode != 3 || r.Stdout != "partial\n" || r.Stderr != "boom\n" || r.TimedOut {
		t.Fatalf("exec result %+v", r)
	}
	start := time.Now()
	v, err = execute(t.Context(), target, "pw", Operation{Operation: "exec", Command: "fixture-hang", Timeout: 1}, loopDial)
	if err != nil {
		t.Fatal(err)
	}
	if r := v.(ExecResult); !r.TimedOut || r.ExitCode != -1 || r.Stdout != "started\n" || time.Since(start) > 5*time.Second {
		t.Fatalf("timeout result %+v after %v", r, time.Since(start))
	}
	telnet := target
	telnet.Protocol, telnet.Fingerprint = "telnet", ""
	for _, op := range []Operation{{Operation: "exec"}, {Operation: "exec", Command: "x", Path: "/"}, {Operation: "exec", Command: "x", Timeout: MaxExecSeconds + 1}, {Operation: "list", Path: "/", Command: "x"}} {
		if op.Validate() == nil {
			t.Fatalf("accepted %+v", op)
		}
	}
	if _, err := execute(t.Context(), telnet, "pw", Operation{Operation: "exec", Command: "id"}, loopDial); !errors.Is(err, ErrOperation) {
		t.Fatalf("telnet exec: %v", err)
	}
}

func TestKnownHostNegotiationAndPin(t *testing.T) {
	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ed, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		t.Fatal(err)
	}
	ecPriv, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	ec, err := ssh.NewSignerFromKey(ecPriv)
	if err != nil {
		t.Fatal(err)
	}
	var auth atomic.Int32
	cfg := ssh.ServerConfig{PasswordCallback: func(ssh.ConnMetadata, []byte) (*ssh.Permissions, error) { auth.Add(1); return nil, nil }}
	cfg.AddHostKey(ec)
	cfg.AddHostKey(ed)
	ln := startTestSSHServer(t, &cfg)
	target := Target{Name: "fixture", Protocol: "ssh", Host: "127.0.0.1", Port: ln.Addr().(*net.TCPAddr).Port, Username: "reader", AuthType: "password"}
	trusted := []ssh.PublicKey{ed.PublicKey()}
	run := func(op Operation, secret string, keys []ssh.PublicKey) (any, error) {
		return executeKnownHostSSH(t.Context(), target, secret, op, keys, loopDial)
	}
	test := Operation{Operation: "test"}
	var observed *HostKey
	if _, err := run(test, "", trusted); !errors.As(err, &observed) || observed.Fingerprint != ssh.FingerprintSHA256(ed.PublicKey()) || auth.Load() != 0 {
		t.Fatalf("unexpected key exchange: %v", err)
	}
	target.Fingerprint = observed.Fingerprint
	if _, err := run(test, "fixture", []ssh.PublicKey{ec.PublicKey(), ed.PublicKey()}); err != nil || auth.Load() != 1 {
		t.Fatalf("pinned credentialed test: %v", err)
	}
	if result, err := run(Operation{Operation: "read", Path: "/uptime"}, "fixture", trusted); err != nil || string(result.(File).Content) != "10.25 9.00\n" {
		t.Fatalf("read: %v", err)
	}
	if _, err := run(test, "fixture", []ssh.PublicKey{ec.PublicKey()}); !errors.Is(err, ErrSSHHostUntrusted) {
		t.Fatalf("removed pin: %v", err)
	}
	other, _, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	otherKey, err := ssh.NewPublicKey(other)
	if err != nil {
		t.Fatal(err)
	}
	target.Fingerprint = ssh.FingerprintSHA256(otherKey)
	if _, err := run(test, "fixture", []ssh.PublicKey{otherKey}); !errors.Is(err, ErrSSHHostUntrusted) || auth.Load() != 2 {
		t.Fatalf("same algorithm with different key: %v, auth count %d", err, auth.Load())
	}
	target.Fingerprint = ""
	ecOnly := ssh.ServerConfig{NoClientAuth: true}
	ecOnly.AddHostKey(ec)
	target.Port = startTestSSHServer(t, &ecOnly).Addr().(*net.TCPAddr).Port
	if _, err := run(test, "", trusted); !errors.Is(err, ErrSSHHostUntrusted) {
		t.Fatalf("server removed trusted algorithm: %v", err)
	}
	denyDial := func(context.Context, string, string) (net.Conn, error) {
		t.Fatal("dialed before authorization")
		return nil, nil
	}
	target.Fingerprint = ssh.FingerprintSHA256(ed.PublicKey())
	for _, op := range []Operation{{Operation: "exec"}, {Operation: "read", Path: "/passwd"}, {Operation: "list", Path: "/etc"}, {Operation: "sample", Path: "/unexpected"}} {
		if _, err := executeKnownHostSSH(t.Context(), target, "fixture", op, trusted, denyDial); err == nil {
			t.Fatalf("accepted %+v", op)
		}
	}
}

func startTestSSHServer(t *testing.T, cfg *ssh.ServerConfig) net.Listener {
	t.Helper()
	ln, e := net.Listen("tcp", "127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			raw, e := ln.Accept()
			if e != nil {
				return
			}
			go func() {
				defer raw.Close()
				c, ch, req, e := ssh.NewServerConn(raw, cfg)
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
								case "echo connected":
									output = "connected\n"
								case procList:
									output = "meminfo\nuptime\n"
								case procReads["/uptime"]:
									output = "10.25 9.00\n"
								case "fixture-fail":
									r.Reply(true, nil)
									io.WriteString(chanIO, "partial\n")
									io.WriteString(chanIO.Stderr(), "boom\n")
									chanIO.SendRequest("exit-status", false, ssh.Marshal(struct{ Status uint32 }{3}))
									return
								case "fixture-hang":
									r.Reply(true, nil)
									io.WriteString(chanIO, "started\n")
									for range requests {
									}
									return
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
	return ln
}

// A host whose last sample came through PowerShell is asked through
// PowerShell first, without the POSIX script that can only fail there, and a
// host that stopped answering PowerShell still falls back to POSIX.
func TestSampleOrdersProbesByRecordedPlatform(t *testing.T) {
	sample := func(platform string, outputs map[string]string) (Sample, []string) {
		t.Helper()
		var sent []string
		v, err := shellOp(Target{Protocol: "ssh"}, Operation{Operation: "sample", Platform: platform}, func(cmd string) ([]byte, error) {
			sent = append(sent, cmd)
			out, ok := outputs[cmd]
			if !ok {
				return nil, errCommandExit
			}
			return []byte(out), nil
		})
		if err != nil {
			t.Fatalf("sample: %v", err)
		}
		return v.(Sample), sent
	}
	windows := map[string]string{windowsSampleCommand(): windowsFixtureSample}
	posix := map[string]string{sampleCommand: fixtureSample}

	s, sent := sample("", windows)
	if s.Platform != "windows" || len(sent) != 2 || sent[0] != sampleCommand {
		t.Fatalf("first windows sample = %q after %d commands", s.Platform, len(sent))
	}
	s, sent = sample("windows", windows)
	if s.Platform != "windows" || len(sent) != 1 || sent[0] != windowsSampleCommand() {
		t.Fatalf("recorded windows sample = %q after %d commands", s.Platform, len(sent))
	}
	s, sent = sample("windows", posix)
	if s.Platform != "posix" || s.Status != "available" || len(sent) != 2 || sent[1] != sampleCommand {
		t.Fatalf("windows hint on a posix host = %q/%q after %d commands", s.Platform, s.Status, len(sent))
	}
	s, sent = sample("", posix)
	if s.Platform != "posix" || len(sent) != 1 {
		t.Fatalf("posix sample = %q after %d commands", s.Platform, len(sent))
	}
	if s, sent = sample("windows", nil); s.Status != "unavailable" || len(sent) != 2 {
		t.Fatalf("unreadable host = %q after %d commands", s.Status, len(sent))
	}
}
