package serverconn

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net"
	"regexp"
	"strings"
	"testing"
)

func localFixture(t *testing.T, protocol string, session func(net.Conn)) Target {
	t.Helper()
	ln, e := net.Listen("tcp", "127.0.0.1:0")
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			c, e := ln.Accept()
			if e != nil {
				return
			}
			go func() { defer c.Close(); session(c) }()
		}
	}()
	return Target{Name: "fixture", Host: "127.0.0.1", Port: ln.Addr().(*net.TCPAddr).Port, Protocol: protocol, Username: "viewer", AuthType: "password"}
}
func TestTelnetActualOperations(t *testing.T) {
	marker := regexp.MustCompile(`start%s\\n' ([0-9a-f]{24});`)
	target := localFixture(t, "telnet", func(c net.Conn) {
		in := bufio.NewReader(c)
		c.Write([]byte{255, 251, 1})
		io.WriteString(c, "Login:")
		var decline [3]byte
		if _, e := io.ReadFull(in, decline[:]); e != nil || decline != [3]byte{255, 254, 1} {
			return
		}
		u, _ := in.ReadString('\n')
		io.WriteString(c, "Password:")
		p, _ := in.ReadString('\n')
		if strings.TrimSpace(u) != "viewer" || strings.TrimSpace(p) != "test-pw" {
			return
		}
		io.WriteString(c, "\r\nfixture$ ")
		cmd, _ := in.ReadString('\n')
		m := marker.FindStringSubmatch(cmd)
		if len(m) != 2 {
			return
		}
		var out string
		switch {
		case strings.Contains(cmd, sampleCommand):
			out = fixtureSample
		case strings.Contains(cmd, procList):
			out = "uptime\nmeminfo\n"
		case strings.Contains(cmd, procReads["/uptime"]):
			out = "12.34 5.67\n"
		case strings.Contains(cmd, "printf 'connected"):
			out = "connected\n"
		default:
			return
		}
		fmt.Fprintf(c, "%s\r\nstart%s\r\n%s\r\nend%s 0\r\n", cmd, m[1], out, m[1])
	})
	for _, o := range []Operation{{Operation: "test"}, {Operation: "list", Path: "/"}, {Operation: "read", Path: "uptime"}, {Operation: "sample"}} {
		v, e := execute(context.Background(), target, "test-pw", o, loopDial)
		if e != nil {
			t.Fatal(o, e)
		}
		switch v := v.(type) {
		case Listing:
			if len(v.Entries) != 2 {
				t.Fatal(v)
			}
		case File:
			if string(v.Content) != "12.34 5.67\n" {
				t.Fatal(v)
			}
		case Sample:
			if v.Status != "available" {
				t.Fatal(v)
			}
		}
	}
	if _, e := execute(context.Background(), target, "bad", Operation{Operation: "test"}, loopDial); e == nil {
		t.Fatal("bad telnet credential accepted")
	}
}
func TestFTPActualOperations(t *testing.T) {
	target := localFixture(t, "ftp", func(c net.Conn) {
		io.WriteString(c, "220 fixture\r\n")
		in := bufio.NewScanner(c)
		var data net.Listener
		defer func() {
			if data != nil {
				data.Close()
			}
		}()
		for in.Scan() {
			cmd := in.Text()
			reply := ""
			switch {
			case cmd == "USER viewer":
				reply = "331 password required"
			case cmd == "PASS test-pw":
				reply = "230 logged in"
			case strings.HasPrefix(cmd, "PASS "):
				reply = "530 denied"
			case cmd == "MLST /srv" || cmd == "MLST /srv/multica":
				reply = "250-Object\r\n type=dir; " + cmd[5:] + "\r\n250 End"
			case cmd == "MLST /srv/multica/report.txt":
				reply = "250-Object\r\n type=file; report.txt\r\n250 End"
			case cmd == "MLST /srv/multica/link":
				reply = "250-Object\r\n type=OS.unix=slink; link\r\n250 End"
			case cmd == "TYPE I":
				reply = "200 binary"
			case cmd == "EPSV":
				var e error
				data, e = net.Listen("tcp", "127.0.0.1:0")
				if e != nil {
					return
				}
				reply = fmt.Sprintf("229 Entering (|||%d|)", data.Addr().(*net.TCPAddr).Port)
			case cmd == "MLSD /srv/multica" || cmd == "RETR /srv/multica/report.txt":
				io.WriteString(c, "150 transfer\r\n")
				d, e := data.Accept()
				if e != nil {
					return
				}
				if strings.HasPrefix(cmd, "RETR") {
					io.WriteString(d, "hello")
				} else {
					io.WriteString(d, "type=file; report.txt\r\ntype=OS.unix=slink; link\r\n")
				}
				d.Close()
				reply = "226 transfer complete"
			default:
				reply = "500 unsupported"
			}
			fmt.Fprintf(c, "%s\r\n", reply)
		}
	})
	for _, o := range []Operation{{Operation: "test"}, {Operation: "list", Path: "/"}, {Operation: "read", Path: "/report.txt"}, {Operation: "sample"}} {
		v, e := execute(context.Background(), target, "test-pw", o, loopDial)
		if e != nil {
			t.Fatal(o, e)
		}
		switch v := v.(type) {
		case Listing:
			if len(v.Entries) != 1 || v.Entries[0].Name != "report.txt" {
				t.Fatal(v)
			}
		case File:
			if string(v.Content) != "hello" {
				t.Fatal(v)
			}
		case Sample:
			if v.Reason != "file_transfer_only" {
				t.Fatal(v)
			}
		}
	}
	if _, e := execute(context.Background(), target, "bad", Operation{Operation: "test"}, loopDial); e == nil {
		t.Fatal("bad ftp credential accepted")
	}
	if _, e := execute(context.Background(), target, "test-pw", Operation{Operation: "read", Path: "/link"}, loopDial); e == nil {
		t.Fatal("accepted symlink")
	}
}
