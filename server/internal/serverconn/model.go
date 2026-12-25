// Package serverconn implements operations against configured server accounts:
// read-only inspection for every protocol and command execution over SSH.
package serverconn

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"net/netip"
	"path"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	maxFile    = 64 << 10
	maxEntries = 256
	maxOutput  = 512 << 10
	timeout    = 12 * time.Second

	maxCommand    = 16 << 10
	maxExecStdout = 256 << 10
	maxExecStderr = 64 << 10
	// DefaultExecSeconds and MaxExecSeconds bound one command. The maximum
	// leaves room for connection setup inside a relay call's 90s deadline.
	DefaultExecSeconds = 30
	MaxExecSeconds     = 75
)

var (
	ErrConfig      = errors.New("invalid connection settings")
	ErrPath        = errors.New("invalid resource path")
	ErrUnavailable = errors.New("remote resource unavailable")
	ErrOperation   = errors.New("unsupported operation")
	// The refinements below still match ErrUnavailable, so callers that only
	// know "the remote side failed" keep working; samples use them to say why.
	ErrUnreachable = fmt.Errorf("%w: host unreachable", ErrUnavailable)
	ErrAuth        = fmt.Errorf("%w: authentication failed", ErrUnavailable)
	ErrTimeout     = fmt.Errorf("%w: timed out", ErrUnavailable)
	namePart       = regexp.MustCompile(`^[a-zA-Z0-9_][-a-zA-Z0-9_. ]{0,127}$`)
	hostname       = regexp.MustCompile(`^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$`)
)

type Target struct {
	Name        string `json:"name"`
	Protocol    string `json:"protocol"`
	Host        string `json:"host"`
	Port        int    `json:"port"`
	Username    string `json:"username"`
	AuthType    string `json:"auth_type"`
	Fingerprint string `json:"host_fingerprint,omitempty"`
	Root        string `json:"root_path,omitempty"`
}

func (t *Target) Validate() error {
	t.Name = strings.TrimSpace(t.Name)
	t.Host = strings.TrimSpace(t.Host)
	if t.Name == "" || len(t.Name) > 128 || strings.IndexFunc(t.Name, unicode.IsControl) >= 0 || t.Username == "" || len(t.Username) > 128 || strings.IndexFunc(t.Username, unicode.IsControl) >= 0 || t.Port < 1 || t.Port > 65535 || len(t.Host) > 253 || (!hostname.MatchString(t.Host) && net.ParseIP(t.Host) == nil) {
		return ErrConfig
	}
	if t.AuthType != "password" && !(t.Secure() && t.AuthType == "private_key") {
		return ErrConfig
	}
	switch t.Protocol {
	case "ssh", "sftp", "telnet", "ftp":
	default:
		return ErrConfig
	}
	if t.Fingerprint != "" {
		v, err := base64.RawStdEncoding.DecodeString(strings.TrimPrefix(t.Fingerprint, "SHA256:"))
		if !t.Secure() || !strings.HasPrefix(t.Fingerprint, "SHA256:") || err != nil || len(v) != 32 {
			return ErrConfig
		}
	}
	if t.Transfer() {
		if t.Root == "" {
			t.Root = "/srv/multica"
		}
		if !strings.HasPrefix(t.Root, "/") || t.Root == "/" {
			return ErrConfig
		}
		if p, e := virtualPath(t.Root); e != nil || p != t.Root {
			return ErrConfig
		}
	} else if t.Root != "" && t.Root != "/proc" {
		return ErrConfig
	} else {
		t.Root = "/proc"
	}
	return nil
}
func (t Target) ValidateCredential(secret string) error {
	if len(secret) == 0 || len(secret) > 65536 || (!t.Secure() && strings.IndexFunc(secret, unicode.IsControl) >= 0) {
		return ErrConfig
	}
	if t.AuthType == "private_key" {
		if err := validatePrivateKey(secret); err != nil {
			return ErrConfig
		}
	}
	return nil
}
func (t Target) Secure() bool   { return t.Protocol == "ssh" || t.Protocol == "sftp" }
func (t Target) Transfer() bool { return t.Protocol == "ftp" || t.Protocol == "sftp" }
func (t Target) SameCredentialTarget(o Target) bool {
	return t.Host == o.Host && t.Port == o.Port && t.Protocol == o.Protocol && t.Username == o.Username && t.AuthType == o.AuthType && t.Fingerprint == o.Fingerprint
}
func virtualPath(raw string) (string, error) {
	if raw == "" || raw == "/" {
		return "/", nil
	}
	if len(raw) > 1024 {
		return "", ErrPath
	}
	for _, v := range strings.Split(strings.TrimPrefix(raw, "/"), "/") {
		if !namePart.MatchString(v) {
			return "", ErrPath
		}
	}
	return "/" + strings.TrimPrefix(raw, "/"), nil
}

type Operation struct {
	Operation string `json:"operation"`
	Path      string `json:"path,omitempty"`
	Command   string `json:"command,omitempty"`
	Timeout   int    `json:"timeout_seconds,omitempty"`
	// Platform is the host platform an earlier sample detected ("posix" or
	// "windows"). It only orders the sample probes, so it is never read
	// from a request body.
	Platform string `json:"-"`
}

func (o Operation) validExec() error {
	if o.Path != "" || strings.TrimSpace(o.Command) == "" || len(o.Command) > maxCommand || !utf8.ValidString(o.Command) || strings.ContainsRune(o.Command, 0) || o.Timeout < 0 || o.Timeout > MaxExecSeconds {
		return ErrOperation
	}
	return nil
}

// ExecDuration is how long the command itself may run.
func (o Operation) ExecDuration() time.Duration {
	if o.Timeout == 0 {
		return DefaultExecSeconds * time.Second
	}
	return time.Duration(o.Timeout) * time.Second
}

func (o Operation) deadline() time.Duration {
	if o.Operation == "exec" {
		return o.ExecDuration() + 10*time.Second
	}
	return timeout
}

func (o Operation) Validate() error {
	if o.Operation == "exec" {
		return o.validExec()
	}
	if o.Command != "" || o.Timeout != 0 {
		return ErrOperation
	}
	p, e := virtualPath(o.Path)
	if e != nil {
		return e
	}
	switch o.Operation {
	case "list":
		return nil
	case "read":
		if p != "/" {
			return nil
		}
	case "sample":
		if o.Path == "" {
			return nil
		}
	}
	return ErrOperation
}

type Entry struct {
	Name string `json:"name"`
	Path string `json:"path"`
	Type string `json:"type"`
}
type Listing struct {
	Entries   []Entry `json:"entries"`
	Truncated bool    `json:"truncated"`
}

func (l *Listing) add(dir, name, kind string) {
	if !namePart.MatchString(name) {
		return
	}
	if len(l.Entries) == maxEntries {
		l.Truncated = true
		return
	}
	l.Entries = append(l.Entries, Entry{name, path.Join(dir, name), kind})
}

type File struct {
	Content   []byte `json:"content_base64"`
	Truncated bool   `json:"truncated"`
}

func readFile(r io.Reader) (File, error) {
	b, e := io.ReadAll(io.LimitReader(r, maxFile+1))
	if e != nil {
		return File{}, ErrUnavailable
	}
	tr := len(b) > maxFile
	if tr {
		b = b[:maxFile]
	}
	return File{b, tr}, nil
}

type HostKey struct{ Fingerprint string }

func (*HostKey) Error() string { return "host_key_confirmation_required" }

type dialFunc func(context.Context, string, string) (net.Conn, error)

// AllowedTargetIP permits private networks but excludes local and cloud infrastructure addresses.
func AllowedTargetIP(a netip.Addr) bool {
	a = a.Unmap()
	return a.IsGlobalUnicast() && !a.IsLoopback() && !a.IsLinkLocalUnicast() && !a.IsUnspecified() && a.String() != "100.100.100.200" && a.String() != "fd00:ec2::254" && a.String() != "168.63.129.16"
}

// DialTarget checks every DNS answer and connects only to a validated numeric address.
func DialTarget(ctx context.Context, network, addr string) (net.Conn, error) {
	host, port, e := net.SplitHostPort(addr)
	if e != nil {
		return nil, ErrConfig
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	ips, e := net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	if e != nil {
		return nil, ErrUnreachable
	}
	var d net.Dialer
	return dialResolved(ctx, network, port, ips, d.DialContext)
}

func dialResolved(ctx context.Context, network, port string, ips []netip.Addr, dial dialFunc) (net.Conn, error) {
	for _, ip := range ips {
		if !AllowedTargetIP(ip) {
			return nil, ErrConfig
		}
	}
	for _, ip := range ips {
		c, e := dial(ctx, network, net.JoinHostPort(ip.String(), port))
		if e == nil {
			return c, nil
		}
	}
	return nil, ErrUnreachable
}
func Execute(ctx context.Context, t Target, secret string, o Operation) (any, error) {
	return execute(ctx, t, secret, o, DialTarget)
}
func execute(ctx context.Context, t Target, secret string, o Operation, dial dialFunc) (any, error) {
	return executeWithTrust(ctx, t, secret, o, dial, nil)
}

func executeWithTrust(ctx context.Context, t Target, secret string, o Operation, dial dialFunc, trust *sshHostTrust) (v any, err error) {
	if err := t.Validate(); err != nil {
		return nil, err
	}
	if o.Operation == "exec" && t.Protocol != "ssh" {
		return nil, ErrOperation
	}
	if !t.Transfer() {
		if err := validateShellOperation(o); err != nil {
			return nil, err
		}
	} else if o.Operation != "test" {
		if err := o.Validate(); err != nil {
			return nil, err
		}
	}
	probe := trust != nil && t.Fingerprint == "" && o.Operation == "test"
	if probe && secret != "" || !probe && secret == "" || len(secret) > 65536 || (!t.Secure() && strings.IndexFunc(secret, unicode.IsControl) >= 0) {
		return nil, ErrConfig
	}
	ctx, cancel := context.WithTimeout(ctx, o.deadline())
	defer cancel()
	end, _ := ctx.Deadline()
	defer func() {
		// A socket can hit its deadline before the context timer runs.
		// Check both before canceling the operation ourselves.
		if !errors.Is(err, ErrUnavailable) || errors.Is(err, ErrAuth) {
			return
		}
		cause := ctx.Err()
		if errors.Is(cause, context.DeadlineExceeded) || (cause == nil && !time.Now().Before(end)) {
			err = ErrTimeout
		}
	}()
	addr := net.JoinHostPort(t.Host, strconv.Itoa(t.Port))
	c, e := dial(ctx, "tcp", addr)
	if e != nil {
		return nil, e
	}
	defer c.Close()
	stop := context.AfterFunc(ctx, func() { c.Close() })
	defer stop()
	c.SetDeadline(end)
	p, _ := virtualPath(o.Path)
	o.Path = p
	switch t.Protocol {
	case "ssh", "sftp":
		return useSSH(ctx, c, t, secret, o, trust)
	case "ftp":
		return useFTP(ctx, c, t, secret, o)
	default:
		return useTelnet(c, t, secret, o)
	}
}
