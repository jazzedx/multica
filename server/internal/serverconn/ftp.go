package serverconn

import (
	"bufio"
	"context"
	"fmt"
	"net"
	"path"
	"regexp"
	"strconv"
	"strings"
)

type ftpClient struct {
	net.Conn
	in *bufio.Reader
}

func (f ftpClient) reply() (int, string, error) {
	line, e := f.in.ReadSlice('\n')
	if e != nil || len(line) < 4 {
		return 0, "", ErrUnavailable
	}
	n, e := strconv.Atoi(string(line[:3]))
	if e != nil {
		return 0, "", ErrUnavailable
	}
	text := string(line)
	if line[3] == '-' {
		last := string(line[:3]) + " "
		for i := 0; i < 64; i++ {
			l, e := f.in.ReadSlice('\n')
			if e != nil {
				return 0, "", ErrUnavailable
			}
			text += string(l)
			if strings.HasPrefix(string(l), last) {
				return n, text, nil
			}
		}
		return 0, "", ErrUnavailable
	}
	return n, text, nil
}
func (f ftpClient) cmd(cmd string) (int, string, error) {
	if _, err := fmt.Fprintf(f.Conn, "%s\r\n", cmd); err != nil {
		return 0, "", ErrUnavailable
	}
	return f.reply()
}

var epsvPort = regexp.MustCompile(`\(\|\|\|([0-9]{1,5})\|\)`)
var pasvPort = regexp.MustCompile(`\((?:[0-9]{1,3},){4}([0-9]{1,3}),([0-9]{1,3})\)`)

func (f ftpClient) data(ctx context.Context) (net.Conn, error) {
	n, msg, e := f.cmd("EPSV")
	p := 0
	if m := epsvPort.FindStringSubmatch(msg); e == nil && n == 229 && len(m) > 0 {
		p, _ = strconv.Atoi(m[1])
	} else {
		n, msg, e = f.cmd("PASV")
		m := pasvPort.FindStringSubmatch(msg)
		if e != nil || n != 227 || len(m) == 0 {
			return nil, ErrUnavailable
		}
		a, _ := strconv.Atoi(m[1])
		b, _ := strconv.Atoi(m[2])
		if a > 255 || b > 255 {
			return nil, ErrUnavailable
		}
		p = a*256 + b
	}
	if p < 1024 || p > 65535 {
		return nil, ErrUnavailable
	}
	peer, _, e := net.SplitHostPort(f.RemoteAddr().String())
	if e != nil {
		return nil, ErrUnavailable
	}
	var d net.Dialer
	c, e := d.DialContext(ctx, "tcp", net.JoinHostPort(peer, strconv.Itoa(p)))
	if e != nil {
		return nil, ErrUnavailable
	}
	end, _ := ctx.Deadline()
	c.SetDeadline(end)
	return c, nil
}
func ftpFact(line string) (name, kind string) {
	facts, name, ok := strings.Cut(strings.TrimSpace(line), " ")
	if !ok {
		return "", ""
	}
	for _, f := range strings.Split(strings.ToLower(facts), ";") {
		switch f {
		case "type=dir":
			return name, "directory"
		case "type=file":
			return name, "file"
		}
	}
	return "", ""
}
func (f ftpClient) kind(p string) (string, error) {
	n, msg, e := f.cmd("MLST " + p)
	if e != nil || n != 250 {
		return "", ErrUnavailable
	}
	for _, l := range strings.Split(msg, "\n") {
		if name, typ := ftpFact(l); typ != "" && (name == p || name == path.Base(p)) {
			return typ, nil
		}
	}
	return "", ErrUnavailable
}
func useFTP(ctx context.Context, c net.Conn, t Target, secret string, o Operation) (any, error) {
	f := ftpClient{c, bufio.NewReader(c)}
	n, _, e := f.reply()
	if e != nil || n != 220 {
		return nil, ErrUnavailable
	}
	n, _, e = f.cmd("USER " + t.Username)
	if e == nil && n == 331 {
		n, _, e = f.cmd("PASS " + secret)
	}
	// 530 is the FTP reply for a rejected login.
	if e == nil && n == 530 {
		return nil, ErrAuth
	}
	if e != nil || n != 230 {
		return nil, ErrUnavailable
	}
	if o.Operation == "test" {
		return map[string]string{"status": "connected"}, nil
	}
	if o.Operation == "sample" {
		return transferSample(t), nil
	}
	dest := path.Join(t.Root, o.Path)
	prefix := ""
	for _, part := range strings.Split(strings.TrimPrefix(dest, "/"), "/") {
		prefix += "/" + part
		kind, e := f.kind(prefix)
		want := "directory"
		if prefix == dest && o.Operation == "read" {
			want = "file"
		}
		if e != nil || kind != want {
			return nil, ErrUnavailable
		}
	}
	n, _, e = f.cmd("TYPE I")
	if e != nil || n != 200 {
		return nil, ErrUnavailable
	}
	data, e := f.data(ctx)
	if e != nil {
		return nil, e
	}
	defer data.Close()
	stop := context.AfterFunc(ctx, func() { data.Close() })
	defer stop()
	cmd := "MLSD "
	if o.Operation == "read" {
		cmd = "RETR "
	}
	n, _, e = f.cmd(cmd + dest)
	if e != nil || (n != 150 && n != 125) {
		return nil, ErrUnavailable
	}
	var result any
	if o.Operation == "read" {
		v, e := readFile(data)
		if e != nil {
			return nil, e
		}
		if v.Truncated {
			return v, nil
		}
		result = v
	} else {
		l := Listing{Entries: []Entry{}}
		sc := bufio.NewScanner(data)
		sc.Buffer(make([]byte, 4096), 8192)
		for i := 0; sc.Scan(); i++ {
			if name, kind := ftpFact(sc.Text()); kind != "" {
				l.add(o.Path, name, kind)
			}
			if l.Truncated || i >= 4095 {
				l.Truncated = true
				return l, nil
			}
		}
		if sc.Err() != nil {
			return nil, ErrUnavailable
		}
		result = l
	}
	data.Close()
	n, _, e = f.reply()
	if e != nil || (n != 226 && n != 250) {
		return nil, ErrUnavailable
	}
	return result, nil
}
