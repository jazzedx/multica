package serverconn

import (
	"bytes"
	"context"
	"errors"
	"github.com/pkg/sftp"
	"golang.org/x/crypto/ssh"
	"io"
	"net"
	"path"
	"strings"
)

func validatePrivateKey(secret string) error { _, e := ssh.ParsePrivateKey([]byte(secret)); return e }

func useSSH(ctx context.Context, c net.Conn, t Target, secret string, o Operation) (any, error) {
	var method ssh.AuthMethod
	if t.AuthType == "private_key" {
		signer, e := ssh.ParsePrivateKey([]byte(secret))
		if e != nil {
			return nil, ErrConfig
		}
		method = ssh.PublicKeys(signer)
	} else {
		method = ssh.Password(secret)
	}
	var observed *HostKey
	cfg := &ssh.ClientConfig{User: t.Username, Auth: []ssh.AuthMethod{method}, HostKeyCallback: func(_ string, _ net.Addr, key ssh.PublicKey) error {
		fp := ssh.FingerprintSHA256(key)
		if fp != t.Fingerprint {
			observed = &HostKey{fp}
			return observed
		}
		return nil
	}}
	conn, chans, reqs, e := ssh.NewClientConn(c, c.RemoteAddr().String(), cfg)
	if observed != nil {
		return nil, observed
	}
	if e != nil {
		return nil, ErrUnavailable
	}
	client := ssh.NewClient(conn, chans, reqs)
	defer client.Close()
	if t.Protocol == "sftp" {
		session, e := client.NewSession()
		if e != nil {
			return nil, ErrUnavailable
		}
		defer session.Close()
		out, e := session.StdoutPipe()
		if e != nil {
			return nil, ErrUnavailable
		}
		in, e := session.StdinPipe()
		if e != nil {
			return nil, ErrUnavailable
		}
		if session.RequestSubsystem("sftp") != nil {
			return nil, ErrUnavailable
		}
		// ReadDir buffers entries internally. Limit all SFTP response bytes for
		// one operation, including directories whose entries we would omit.
		fs, e := sftp.NewClientPipe(io.LimitReader(out, maxOutput), in, sftp.UseConcurrentReads(false))
		if e != nil {
			return nil, ErrUnavailable
		}
		defer fs.Close()
		return sftpOp(ctx, fs, t, o)
	}
	return shellOp(t, o, func(cmd string) ([]byte, error) {
		sess, e := client.NewSession()
		if e != nil {
			return nil, ErrUnavailable
		}
		defer sess.Close()
		stdout, e := sess.StdoutPipe()
		if e != nil {
			return nil, ErrUnavailable
		}
		if e = sess.Start(cmd); e != nil {
			return nil, ErrUnavailable
		}
		b, e := io.ReadAll(io.LimitReader(stdout, maxOutput+1))
		if e != nil {
			return nil, ErrUnavailable
		}
		if len(b) > maxOutput {
			return b[:maxOutput], nil
		}
		if e = sess.Wait(); e != nil {
			return nil, ErrUnavailable
		}
		return b, nil
	})
}

var procReads = map[string]string{"/uptime": "cat /proc/uptime", "/loadavg": "cat /proc/loadavg", "/version": "cat /proc/version", "/meminfo": "cat /proc/meminfo"}

const procList = `for f in uptime loadavg version meminfo; do if test -r "/proc/$f"; then printf '%s\n' "$f"; fi; done`

func shellOp(t Target, o Operation, run func(string) ([]byte, error)) (any, error) {
	switch o.Operation {
	case "test":
		b, e := run("printf 'connected\\n'")
		if e != nil || strings.TrimSpace(string(b)) != "connected" {
			return nil, ErrUnavailable
		}
		return map[string]string{"status": "connected"}, nil
	case "sample":
		b, e := run(sampleCommand)
		if e != nil {
			return nil, e
		}
		return parseSample(t, string(b)), nil
	case "list":
		if o.Path != "/" {
			return nil, ErrPath
		}
		b, e := run(procList)
		if e != nil {
			return nil, e
		}
		l := Listing{Entries: []Entry{}}
		for _, n := range strings.Fields(string(b)) {
			if _, ok := procReads["/"+n]; ok {
				l.add("/", n, "file")
			}
		}
		return l, nil
	case "read":
		cmd, ok := procReads[o.Path]
		if !ok {
			return nil, ErrPath
		}
		b, e := run(cmd)
		if e != nil {
			return nil, e
		}
		return readFile(bytes.NewReader(b))
	}
	return nil, ErrOperation
}
func sftpOp(ctx context.Context, fs *sftp.Client, t Target, o Operation) (any, error) {
	if o.Operation == "test" {
		return map[string]string{"status": "connected"}, nil
	}
	if o.Operation == "sample" {
		return transferSample(t), nil
	}
	dst := path.Join(t.Root, o.Path)
	resolved, e := fs.RealPath(dst)
	if e != nil || resolved != dst {
		return nil, ErrUnavailable
	}
	st, e := fs.Lstat(dst)
	if e != nil {
		return nil, ErrUnavailable
	}
	switch o.Operation {
	case "list":
		if !st.IsDir() {
			return nil, ErrPath
		}
		entries, e := fs.ReadDirContext(ctx, dst)
		if e != nil && !errors.Is(e, io.EOF) {
			return nil, ErrUnavailable
		}
		l := Listing{Entries: []Entry{}}
		for _, v := range entries {
			switch {
			case v.IsDir():
				l.add(o.Path, v.Name(), "directory")
			case v.Mode().IsRegular():
				l.add(o.Path, v.Name(), "file")
			}
			if l.Truncated {
				break
			}
		}
		return l, nil
	case "read":
		if !st.Mode().IsRegular() {
			return nil, ErrPath
		}
		f, e := fs.Open(dst)
		if e != nil {
			return nil, ErrUnavailable
		}
		defer f.Close()
		return readFile(f)
	}
	return nil, ErrOperation
}
