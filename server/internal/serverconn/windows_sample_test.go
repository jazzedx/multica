package serverconn

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"io"
	"net"
	"strings"
	"testing"
	"unicode/utf16"

	"golang.org/x/crypto/ssh"
)

const windowsFixtureSample = "@cpu\n37.5\n" +
	"@memory\n17179869184|8589934592\n" +
	"@disk\nC:|107374182400|53687091200\n" +
	"@services\ndocker|Running|Auto\nredis|Stopped|Auto\nSchedule|Stopped|Manual\n" +
	"@services-ok\n" +
	"@ports\ntcp|445|0.0.0.0\ntcp|445|0.0.0.0\nudp|5353|::\n" +
	"@ports-ok\n" +
	"@docker\n2ed73ee16861|runner|gitea/runner:5.4.1|Up 10 days\n" +
	"@docker-ok\n" +
	"@end\n"

func TestParseWindowsSample(t *testing.T) {
	s := parseWindowsSample(Target{Protocol: "ssh"}, windowsFixtureSample)
	if s.Status != "available" || s.Reason != "" {
		t.Fatalf("status %s reason %q", s.Status, s.Reason)
	}
	if s.CPU == nil || *s.CPU != 37.5 {
		t.Fatalf("cpu %v", s.CPU)
	}
	if s.Memory == nil || s.Memory.Total != 17179869184 || s.Memory.Used != 8589934592 {
		t.Fatalf("memory %+v", s.Memory)
	}
	if len(s.Storage) != 1 || s.Storage[0].Mount != "C:" || s.Storage[0].Total != 107374182400 || s.Storage[0].Used != 53687091200 {
		t.Fatalf("storage %+v", s.Storage)
	}
	if len(s.Services) != 3 || s.Services[0].State != "active" || s.Services[1].State != "failed" || s.Services[1].Health != "unhealthy" || s.Services[2].State != "inactive" {
		t.Fatalf("services %+v", s.Services)
	}
	if len(s.Ports) != 2 || s.Ports[0].Port != 445 || s.Ports[0].Address != "0.0.0.0" || s.Ports[1].Protocol != "udp" || s.Ports[1].Address != "::" {
		t.Fatalf("ports %+v", s.Ports)
	}
	if !s.ServicesAvailable || !s.PortsAvailable || !s.ContainersAvailable || len(s.Containers) != 1 {
		t.Fatalf("availability %+v containers %+v", s, s.Containers)
	}
	if s.LoadAverage != nil {
		t.Fatalf("Windows sample must not invent a load average: %+v", s.LoadAverage)
	}
}

func TestParseWindowsSamplePartial(t *testing.T) {
	s := parseWindowsSample(Target{Protocol: "ssh"}, "@cpu\n12\n@memory\n100|40\n@end\n")
	if s.Status != "partial" || s.Reason != "incomplete_system_data" || s.LastSuccess == nil {
		t.Fatalf("sample %+v", s)
	}
	if s.CPU == nil || *s.CPU != 12 || s.Memory == nil || s.Memory.Used != 60 {
		t.Fatalf("sample %+v", s)
	}
	for _, raw := range []string{"", "@end\n", "@cpu\nnot-a-number\n@memory\n100|200\n@disk\nC:|0|0\n"} {
		bad := parseWindowsSample(Target{Protocol: "ssh"}, raw)
		if bad.Status != "unavailable" || bad.Reason != "system_data_unavailable" {
			t.Fatalf("%q: %+v", raw, bad)
		}
	}
}

func TestWindowsSampleCommandIsEncodedPowerShell(t *testing.T) {
	cmd := windowsSampleCommand()
	if !strings.HasPrefix(cmd, "powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ") {
		t.Fatalf("command: %q", cmd)
	}
	encoded := strings.TrimPrefix(cmd, "powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ")
	raw, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(raw)%2 != 0 {
		t.Fatalf("encoded command: %v", err)
	}
	units := make([]uint16, len(raw)/2)
	for i := range units {
		units[i] = uint16(raw[2*i]) | uint16(raw[2*i+1])<<8
	}
	script := string(utf16.Decode(units))
	for _, want := range []string{"@cpu", "@memory", "@disk", "@services", "@services-ok", "@ports", "@ports-ok", "@docker", "@end", windowsSampleScript} {
		if !strings.Contains(script, want) {
			t.Fatalf("script misses %q", want)
		}
	}
}

// startWindowsSSHServer emulates a Windows OpenSSH host whose default shell is
// cmd.exe: POSIX sample commands exit non-zero with no output, while the
// encoded PowerShell sample command returns fixture data.
func startWindowsSSHServer(t *testing.T, windowsOutput string) (net.Listener, ssh.PublicKey) {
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
							status := uint32(0)
							switch body.Cmd {
							case "echo connected":
								io.WriteString(chanIO, "connected\r\n")
							case sampleCommand:
								io.WriteString(chanIO.Stderr(), "'LC_ALL' is not recognized as an internal or external command\r\n")
								status = 1
							case windowsSampleCommand():
								io.WriteString(chanIO, windowsOutput)
							default:
								io.WriteString(chanIO.Stderr(), "'p' is not recognized as an internal or external command\r\n")
								status = 1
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

func TestWindowsSSHSampleFallback(t *testing.T) {
	ln, pub := startWindowsSSHServer(t, windowsFixtureSample)
	target := Target{Name: "win-fixture", Protocol: "ssh", Host: "127.0.0.1", Port: ln.Addr().(*net.TCPAddr).Port, Username: "administrator", AuthType: "password", Fingerprint: ssh.FingerprintSHA256(pub)}
	v, err := execute(context.Background(), target, "fixture-pw", Operation{Operation: "sample"}, loopDial)
	if err != nil {
		t.Fatalf("sample on a Windows SSH host: %v", err)
	}
	s := v.(Sample)
	if s.Status != "available" || s.CPU == nil || *s.CPU != 37.5 || s.Memory == nil || len(s.Storage) != 1 || len(s.Services) != 3 || len(s.Ports) != 2 {
		t.Fatalf("unexpected sample %+v", s)
	}
}

func TestWindowsSSHSampleUnavailableWithoutPowerShell(t *testing.T) {
	ln, pub := startWindowsSSHServer(t, "")
	target := Target{Name: "win-fixture", Protocol: "ssh", Host: "127.0.0.1", Port: ln.Addr().(*net.TCPAddr).Port, Username: "administrator", AuthType: "password", Fingerprint: ssh.FingerprintSHA256(pub)}
	v, err := execute(context.Background(), target, "fixture-pw", Operation{Operation: "sample"}, loopDial)
	if err != nil {
		t.Fatalf("sample: %v", err)
	}
	s := v.(Sample)
	if s.Status != "unavailable" || s.Reason != "system_data_unavailable" {
		t.Fatalf("unexpected sample %+v", s)
	}
}
