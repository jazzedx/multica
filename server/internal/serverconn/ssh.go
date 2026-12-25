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
	"strconv"
	"strings"
	"sync"
	"time"
)

func validatePrivateKey(secret string) error { _, e := ssh.ParsePrivateKey([]byte(secret)); return e }

// ProbeHostKey completes key exchange but stops before SSH user authentication.
func ProbeHostKey(ctx context.Context, t Target) (string, error) {
	return probeHostKey(ctx, t, DialTarget)
}

func probeHostKey(ctx context.Context, t Target, dial dialFunc) (string, error) {
	if err := t.Validate(); err != nil || !t.Secure() {
		return "", ErrConfig
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	c, err := dial(ctx, "tcp", net.JoinHostPort(t.Host, strconv.Itoa(t.Port)))
	if err != nil {
		return "", err
	}
	defer c.Close()
	stop := context.AfterFunc(ctx, func() { c.Close() })
	defer stop()
	deadline, _ := ctx.Deadline()
	c.SetDeadline(deadline)
	var key string
	cfg := ssh.ClientConfig{User: t.Username, HostKeyCallback: func(_ string, _ net.Addr, public ssh.PublicKey) error {
		key = ssh.FingerprintSHA256(public)
		return &HostKey{key}
	}}
	_, _, _, _ = ssh.NewClientConn(c, c.RemoteAddr().String(), &cfg)
	if key == "" {
		return "", ErrUnavailable
	}
	return key, nil
}

var ErrSSHHostUntrusted = errors.New("SSH host key is not trusted at this station")

// errCommandExit reports a command the host started and then ended with a
// non-zero status. The connection itself is healthy: an SSH target whose shell
// is not POSIX (a Windows OpenSSH host defaults to cmd.exe) answers every
// POSIX-only probe this package sends that way.
var errCommandExit = errors.New("remote command exited with a non-zero status")

type sshHostTrust struct {
	keys       map[string]bool
	algorithms []string
}

// ExecuteKnownHostSSH uses only the endpoint's approved plain keys. A test
// without a pin stops at key exchange and returns the HostKey to confirm.
func ExecuteKnownHostSSH(ctx context.Context, t Target, secret string, o Operation, keys []ssh.PublicKey) (any, error) {
	return executeKnownHostSSH(ctx, t, secret, o, keys, DialTarget)
}

func executeKnownHostSSH(ctx context.Context, t Target, secret string, o Operation, keys []ssh.PublicKey, dial dialFunc) (any, error) {
	if t.Protocol != "ssh" || t.Validate() != nil {
		return nil, ErrConfig
	}
	if err := validateShellOperation(o); err != nil {
		return nil, err
	}
	if t.Fingerprint == "" {
		if o.Operation != "test" || secret != "" {
			return nil, ErrConfig
		}
	} else if t.ValidateCredential(secret) != nil {
		return nil, ErrConfig
	}
	trust := &sshHostTrust{keys: make(map[string]bool)}
	types := make(map[string]bool)
	for _, key := range keys {
		if _, cert := key.(*ssh.Certificate); cert || key == nil {
			continue
		}
		if t.Fingerprint != "" && t.Fingerprint != ssh.FingerprintSHA256(key) {
			continue
		}
		trust.keys[string(key.Marshal())] = true
		types[key.Type()] = true
	}
	for _, alg := range ssh.SupportedAlgorithms().HostKeys {
		keyType := alg
		if alg == ssh.KeyAlgoRSASHA256 || alg == ssh.KeyAlgoRSASHA512 {
			keyType = ssh.KeyAlgoRSA
		}
		if types[keyType] {
			trust.algorithms = append(trust.algorithms, alg)
		}
	}
	if len(trust.algorithms) == 0 {
		return nil, ErrSSHHostUntrusted
	}
	return executeWithTrust(ctx, t, secret, o, dial, trust)
}

func validateShellOperation(o Operation) error {
	if o.Operation == "exec" {
		return o.validExec()
	}
	if o.Command != "" || o.Timeout != 0 {
		return ErrOperation
	}
	p, err := virtualPath(o.Path)
	if err != nil {
		return err
	}
	switch o.Operation {
	case "test", "sample":
		if o.Path != "" {
			return ErrPath
		}
	case "list":
		if p != "/" {
			return ErrPath
		}
	case "read":
		if _, ok := procReads[p]; !ok {
			return ErrPath
		}
	default:
		return ErrOperation
	}
	return nil
}

func useSSH(ctx context.Context, c net.Conn, t Target, secret string, o Operation, trust *sshHostTrust) (any, error) {
	var methods []ssh.AuthMethod
	// offered records that the server reached authentication and the
	// credential was sent, so a failed handshake after it means a rejected
	// credential rather than an unreachable host.
	offered := false
	if secret != "" && t.AuthType == "private_key" {
		signer, e := ssh.ParsePrivateKey([]byte(secret))
		if e != nil {
			return nil, ErrConfig
		}
		methods = []ssh.AuthMethod{ssh.PublicKeysCallback(func() ([]ssh.Signer, error) {
			offered = true
			return []ssh.Signer{signer}, nil
		})}
	} else if secret != "" {
		methods = []ssh.AuthMethod{ssh.PasswordCallback(func() (string, error) {
			offered = true
			return secret, nil
		})}
	}
	var observed *HostKey
	cfg := &ssh.ClientConfig{User: t.Username, Auth: methods, HostKeyCallback: func(_ string, _ net.Addr, key ssh.PublicKey) error {
		if trust != nil && !trust.keys[string(key.Marshal())] {
			return ErrSSHHostUntrusted
		}
		fp := ssh.FingerprintSHA256(key)
		if fp != t.Fingerprint {
			observed = &HostKey{fp}
			return observed
		}
		return nil
	}}
	if trust != nil {
		cfg.HostKeyAlgorithms = trust.algorithms
	}
	conn, chans, reqs, e := ssh.NewClientConn(c, c.RemoteAddr().String(), cfg)
	if trust != nil && e != nil {
		var negotiation *ssh.AlgorithmNegotiationError
		if errors.Is(e, ErrSSHHostUntrusted) || errors.As(e, &negotiation) && negotiation.What == "host key" {
			return nil, ErrSSHHostUntrusted
		}
	}
	if observed != nil {
		return nil, observed
	}
	if e != nil && offered {
		return nil, ErrAuth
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
	if o.Operation == "exec" {
		return runExec(ctx, client, o)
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
			var exit *ssh.ExitError
			if errors.As(e, &exit) {
				return b, errCommandExit
			}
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
		// "echo" exists in cmd.exe, PowerShell and every POSIX shell, so one
		// probe answers for a Linux and a Windows OpenSSH target alike.
		b, e := run("echo connected")
		if e != nil || strings.TrimSpace(string(b)) != "connected" {
			return nil, ErrUnavailable
		}
		return map[string]string{"status": "connected"}, nil
	case "sample":
		// A host last sampled through PowerShell skips the POSIX script,
		// which can only fail there, and falls back to it if that changed.
		windows := o.Platform == "windows"
		if windows {
			if ws, ok := windowsSample(t, run); ok {
				return ws, nil
			}
		}
		b, e := run(sampleCommand)
		if e != nil && !errors.Is(e, errCommandExit) {
			return nil, e
		}
		// The shell ran but reported nothing: the host is reachable and the
		// parse below reports which system data it could not read.
		s := parseSample(t, string(b))
		if s.Status == "unavailable" {
			if !windows {
				if ws, ok := windowsSample(t, run); ok {
					return ws, nil
				}
			}
			return s, nil
		}
		s.Platform = "posix"
		return s, nil
	case "list":
		if o.Path != "/" {
			return nil, ErrPath
		}
		b, e := run(procList)
		if e != nil && !errors.Is(e, errCommandExit) {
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
			if errors.Is(e, errCommandExit) {
				return nil, ErrUnavailable
			}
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

// ExecResult is the outcome of one command. ExitCode is -1 when the command
// timed out or ended without reporting a status.
type ExecResult struct {
	ExitCode        int    `json:"exit_code"`
	Stdout          string `json:"stdout"`
	Stderr          string `json:"stderr"`
	StdoutTruncated bool   `json:"stdout_truncated,omitempty"`
	StderrTruncated bool   `json:"stderr_truncated,omitempty"`
	TimedOut        bool   `json:"timed_out,omitempty"`
}

type cappedBuffer struct {
	mu        sync.Mutex
	buf       bytes.Buffer
	max       int
	truncated bool
}

func (c *cappedBuffer) Write(p []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	room := c.max - c.buf.Len()
	if len(p) > room {
		c.truncated = true
		p = p[:max(room, 0)]
	}
	c.buf.Write(p)
	return len(p), nil
}

func (c *cappedBuffer) text() (string, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return strings.ToValidUTF8(c.buf.String(), "\uFFFD"), c.truncated
}

func runExec(ctx context.Context, client *ssh.Client, o Operation) (any, error) {
	sess, err := client.NewSession()
	if err != nil {
		return nil, ErrUnavailable
	}
	defer sess.Close()
	stdout, stderr := &cappedBuffer{max: maxExecStdout}, &cappedBuffer{max: maxExecStderr}
	sess.Stdout, sess.Stderr = stdout, stderr
	if err := sess.Start(o.Command); err != nil {
		return nil, ErrUnavailable
	}
	done := make(chan error, 1)
	go func() { done <- sess.Wait() }()
	timer := time.NewTimer(o.ExecDuration())
	defer timer.Stop()
	var result ExecResult
	select {
	case err = <-done:
	case <-timer.C:
		result.TimedOut = true
		_ = sess.Signal(ssh.SIGKILL)
		_ = sess.Close()
		select {
		case <-done:
		case <-time.After(2 * time.Second):
		}
	case <-ctx.Done():
		return nil, ErrUnavailable
	}
	var exit *ssh.ExitError
	switch {
	case result.TimedOut:
		result.ExitCode = -1
	case err == nil:
	case errors.As(err, &exit):
		result.ExitCode = exit.ExitStatus()
	default:
		result.ExitCode = -1
	}
	result.Stdout, result.StdoutTruncated = stdout.text()
	result.Stderr, result.StderrTruncated = stderr.text()
	return result, nil
}
