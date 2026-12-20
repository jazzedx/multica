package serverconn

import (
	"bufio"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"errors"
	"io"
	"net"
	"net/netip"
	"strings"
	"testing"
	"time"

	"golang.org/x/crypto/ssh"
)

// Connection failures carry a kind that still matches ErrUnavailable.
func TestConnectionFailureKinds(t *testing.T) {
	for _, kind := range []error{ErrUnreachable, ErrAuth, ErrTimeout} {
		if !errors.Is(kind, ErrUnavailable) {
			t.Fatalf("%v no longer matches ErrUnavailable", kind)
		}
	}

	refuse := func(context.Context, string, string) (net.Conn, error) { return nil, errors.New("refused") }
	if _, err := dialResolved(context.Background(), "tcp", "22", []netip.Addr{netip.MustParseAddr("203.0.113.10")}, refuse); !errors.Is(err, ErrUnreachable) {
		t.Fatalf("refused dial returned %v", err)
	}

	ftp := localFixture(t, "ftp", func(c net.Conn) {
		io.WriteString(c, "220 fixture\r\n")
		in := bufio.NewScanner(c)
		for in.Scan() {
			if strings.HasPrefix(in.Text(), "USER ") {
				io.WriteString(c, "331 password required\r\n")
			} else {
				io.WriteString(c, "530 login incorrect\r\n")
			}
		}
	})
	if _, err := execute(context.Background(), ftp, "wrong", Operation{Operation: "test"}, loopDial); !errors.Is(err, ErrAuth) {
		t.Fatalf("rejected FTP login returned %v", err)
	}

	_, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	signer, err := ssh.NewSignerFromKey(priv)
	if err != nil {
		t.Fatal(err)
	}
	cfg := ssh.ServerConfig{PasswordCallback: func(ssh.ConnMetadata, []byte) (*ssh.Permissions, error) {
		return nil, errors.New("denied")
	}}
	cfg.AddHostKey(signer)
	ln := startTestSSHServer(t, &cfg)
	target := Target{Name: "fixture", Protocol: "ssh", Host: "127.0.0.1", Port: ln.Addr().(*net.TCPAddr).Port, Username: "fixture", AuthType: "password", Fingerprint: ssh.FingerprintSHA256(signer.PublicKey())}
	if _, err := execute(context.Background(), target, "wrong", Operation{Operation: "test"}, loopDial); !errors.Is(err, ErrAuth) {
		t.Fatalf("rejected SSH password returned %v", err)
	}

	// A host that accepts the connection and never answers runs into the
	// operation deadline.
	silent := localFixture(t, "ftp", func(c net.Conn) { io.Copy(io.Discard, c) })
	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	if _, err := execute(ctx, silent, "pw", Operation{Operation: "test"}, loopDial); !errors.Is(err, ErrTimeout) {
		t.Fatalf("silent host returned %v", err)
	}
}
