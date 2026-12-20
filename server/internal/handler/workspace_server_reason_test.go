package handler

import (
	"errors"
	"fmt"
	"testing"

	"github.com/multica-ai/multica/server/internal/relay"
	"github.com/multica-ai/multica/server/internal/serverconn"
)

func TestSampleFailureReason(t *testing.T) {
	for _, c := range []struct {
		err  error
		want string
	}{
		{&serverconn.HostKey{Fingerprint: "SHA256:x"}, "host_key_confirmation_required"},
		{fmt.Errorf("dispatch: %w", relay.ErrOffline), "relay_offline"},
		{errRelaySSHHostUntrusted, "host_untrusted"},
		{serverconn.ErrSSHHostUntrusted, "host_untrusted"},
		{serverconn.ErrAuth, "auth_failed"},
		{serverconn.ErrTimeout, "timeout"},
		{serverconn.ErrUnreachable, "unreachable"},
		{serverconn.ErrUnavailable, "connection_failed"},
		{errors.New("anything else"), "connection_failed"},
	} {
		if got := sampleFailureReason(c.err); got != c.want {
			t.Errorf("%v: got %q want %q", c.err, got, c.want)
		}
	}
}
