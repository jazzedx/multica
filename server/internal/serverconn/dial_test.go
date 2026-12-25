package serverconn

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"slices"
	"testing"
)

func TestDialResolvedUsesOnlyCheckedAddresses(t *testing.T) {
	private := netip.MustParseAddr("192.168.2.1")
	var tried []string
	dial := func(_ context.Context, _, addr string) (net.Conn, error) {
		tried = append(tried, addr)
		return nil, ErrUnavailable
	}
	for _, ip := range []string{"127.0.0.1", "::ffff:127.0.0.1", "169.254.169.254", "fe80::123", "100.100.100.200", "fd00:ec2::254", "168.63.129.16"} {
		_, err := dialResolved(t.Context(), "tcp", "443", []netip.Addr{private, netip.MustParseAddr(ip)}, dial)
		if !errors.Is(err, ErrConfig) || len(tried) != 0 {
			t.Fatalf("mixed DNS answer for %s reached dial: %v, %v", ip, tried, err)
		}
	}
	_, err := dialResolved(t.Context(), "tcp", "8443", []netip.Addr{private, netip.MustParseAddr("fd00::2")}, dial)
	if !errors.Is(err, ErrUnavailable) || !slices.Equal(tried, []string{"192.168.2.1:8443", "[fd00::2]:8443"}) {
		t.Fatalf("unexpected dial targets %v, err %v", tried, err)
	}
}
