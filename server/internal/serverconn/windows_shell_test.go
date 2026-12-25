package serverconn

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"io"
	"net"
	"testing"

	"golang.org/x/crypto/ssh"
)

// startCmdSSHServer emulates a Windows OpenSSH target whose default shell is
// cmd.exe: "echo" is a builtin, while the POSIX commands this package sends are
// not, so the server starts the channel and reports a non-zero exit status with
// no output instead of refusing the request.
func startCmdSSHServer(t *testing.T) (net.Listener, ssh.PublicKey) {
	t.Helper()
	_, priv, e := ed25519.GenerateKey(rand.Reader)
	if e != nil {
		t.Fatal(e)
	}
	signer, e := ssh.NewSignerFromKey(priv)
	if e != nil {
		t.Fatal(e)
	}
	cfg := &ssh.ServerConfig{PasswordCallback: func(ssh.ConnMetadata, []byte) (*ssh.Permissions, error) { return nil, nil }}
	cfg.AddHostKey(signer)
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
							if r.Type != "exec" {
								r.Reply(false, nil)
								return
							}
							r.Reply(true, nil)
							status := uint32(1)
							if body.Cmd == "echo connected" {
								io.WriteString(chanIO, "connected\r\n")
								status = 0
							} else {
								io.WriteString(chanIO.Stderr(), "'"+body.Cmd[:1]+"' is not recognized as an internal or external command\r\n")
							}
							chanIO.SendRequest("exit-status", false, ssh.Marshal(struct{ Status uint32 }{status}))
							return
						}
					}()
				}
			}()
		}
	}()
	return ln, signer.PublicKey()
}


// A Windows host answers the connection test, because the probe must not depend
// on a POSIX shell.
func TestCmdShellConnectionTest(t *testing.T) {
	ln, pub := startCmdSSHServer(t)
	target := Target{Name: "win-fixture", Protocol: "ssh", Host: "127.0.0.1", Port: ln.Addr().(*net.TCPAddr).Port, Username: "administrator", AuthType: "password", Fingerprint: ssh.FingerprintSHA256(pub)}
	v, err := execute(context.Background(), target, "fixture-pw", Operation{Operation: "test"}, loopDial)
	if err != nil {
		t.Fatalf("connection test on a cmd shell: %v", err)
	}
	if status := v.(map[string]string)["status"]; status != "connected" {
		t.Fatalf("unexpected test result %#v", v)
	}
}

// A reachable host with a non-POSIX shell must not be reported as a failed
// connection: it simply has no system metrics to read.
func TestCmdShellSampleIsSystemDataUnavailable(t *testing.T) {
	ln, pub := startCmdSSHServer(t)
	target := Target{Name: "win-fixture", Protocol: "ssh", Host: "127.0.0.1", Port: ln.Addr().(*net.TCPAddr).Port, Username: "administrator", AuthType: "password", Fingerprint: ssh.FingerprintSHA256(pub)}
	v, err := execute(context.Background(), target, "fixture-pw", Operation{Operation: "sample"}, loopDial)
	if err != nil {
		t.Fatalf("sample on a cmd shell: %v", err)
	}
	s := v.(Sample)
	if s.Status != "unavailable" || s.Reason != "system_data_unavailable" {
		t.Fatalf("unexpected sample %+v", s)
	}
}

func TestCmdShellProcListIsEmpty(t *testing.T) {
	ln, pub := startCmdSSHServer(t)
	target := Target{Name: "win-fixture", Protocol: "ssh", Host: "127.0.0.1", Port: ln.Addr().(*net.TCPAddr).Port, Username: "administrator", AuthType: "password", Fingerprint: ssh.FingerprintSHA256(pub)}
	v, err := execute(context.Background(), target, "fixture-pw", Operation{Operation: "list", Path: "/"}, loopDial)
	if err != nil {
		t.Fatalf("list on a cmd shell: %v", err)
	}
	if l := v.(Listing); len(l.Entries) != 0 {
		t.Fatalf("unexpected listing %+v", l)
	}
	if _, err := execute(context.Background(), target, "fixture-pw", Operation{Operation: "read", Path: "/uptime"}, loopDial); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("read on a cmd shell: %v", err)
	}
}
