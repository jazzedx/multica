package serverconn

import (
	"bufio"
	"bytes"
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"net"
	"strings"
)

type telnetStream struct {
	net.Conn
	in *bufio.Reader
}

func (t telnetStream) next() (byte, error) {
	for {
		b, e := t.in.ReadByte()
		if e != nil || b != 255 {
			return b, e
		}
		op, e := t.in.ReadByte()
		if e != nil {
			return 0, e
		}
		switch op {
		case 255:
			return 255, nil
		case 251, 252, 253, 254:
			opt, e := t.in.ReadByte()
			if e != nil {
				return 0, e
			}
			if op == 251 || op == 253 {
				reply := byte(254)
				if op == 253 {
					reply = 252
				}
				if _, e = t.Write([]byte{255, reply, opt}); e != nil {
					return 0, e
				}
			}
		case 250:
			for i := 0; ; i++ {
				if i > 4096 {
					return 0, ErrUnavailable
				}
				v, e := t.in.ReadByte()
				if e != nil {
					return 0, e
				}
				if v == 255 {
					v, e = t.in.ReadByte()
					if e != nil {
						return 0, e
					}
					if v == 240 {
						break
					}
				}
			}
		}
	}
}
func (t telnetStream) wait(suffixes ...string) error {
	buf := make([]byte, 0, 8192)
	for len(buf) < 8192 {
		b, e := t.next()
		if e != nil {
			return ErrUnavailable
		}
		buf = append(buf, b)
		if b != ':' && b != '$' && b != '#' && b != '>' {
			continue
		}
		tail := strings.ToLower(string(buf[max(0, len(buf)-32):]))
		for _, s := range suffixes {
			if strings.HasSuffix(tail, s) {
				return nil
			}
		}
	}
	return ErrUnavailable
}
func (t telnetStream) send(s string) error { _, e := fmt.Fprintf(t.Conn, "%s\r\n", s); return e }
func useTelnet(c net.Conn, target Target, secret string, o Operation) (any, error) {
	t := telnetStream{c, bufio.NewReader(c)}
	if t.wait("login:", "username:") != nil || t.send(target.Username) != nil || t.wait("password:") != nil || t.send(secret) != nil || t.wait("$", "#", ">") != nil {
		return nil, ErrUnavailable
	}
	return shellOp(target, o, func(cmd string) ([]byte, error) {
		var b [12]byte
		if _, e := rand.Read(b[:]); e != nil {
			return nil, ErrUnavailable
		}
		marker := hex.EncodeToString(b[:])
		start := "start" + marker
		end := "end" + marker
		// Split markers in the printf arguments so an echoed command cannot be mistaken for its result.
		if t.send("printf '\\nstart%s\\n' "+marker+"; "+cmd+"; printf '\\nend%s %s\\n' "+marker+" \"$?\"") != nil {
			return nil, ErrUnavailable
		}
		line := []byte{}
		out := []byte{}
		started := false
		for i := 0; i < maxOutput+8192; i++ {
			v, e := t.next()
			if e != nil {
				return nil, ErrUnavailable
			}
			if v == '\r' {
				continue
			}
			if v != '\n' {
				line = append(line, v)
				continue
			}
			str := string(line)
			if started {
				if strings.HasPrefix(str, end+" ") {
					if str != end+" 0" {
						return nil, ErrUnavailable
					}
					return bytes.TrimSuffix(out, []byte("\n")), nil
				}
				out = append(out, line...)
				out = append(out, '\n')
			} else if str == start {
				started = true
			}
			line = line[:0]
		}
		return nil, ErrUnavailable
	})
}
