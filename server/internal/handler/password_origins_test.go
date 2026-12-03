package handler

import (
	"net/http/httptest"
	"net/netip"
	"testing"
)

func TestTrustedBrowserOrigins(t *testing.T) {
	const secureHost = "members.example.test"
	const ordinaryHost = "192.0.2.55:3000"
	const secure = "https://" + secureHost
	const ordinary = "http://" + ordinaryHost
	t.Setenv("MULTICA_AUTH_MODE", "password")
	t.Setenv("FRONTEND_ORIGIN", secure)
	t.Setenv("MULTICA_HTTP_PASSWORD_ORIGIN", ordinary)
	t.Setenv("MULTICA_ALLOW_HTTP_PASSWORD_LOGIN", "true")
	h := &Handler{}
	h.cfg.TrustedProxies = []netip.Prefix{netip.MustParsePrefix("192.0.2.1/32")}
	for _, tc := range []struct {
		name, method, remote    string
		hosts, schemes, origins []string
		tls, plain              bool
	}{
		{"trusted HTTPS", "POST", "192.0.2.1", []string{secureHost}, []string{"https"}, []string{secure}, true, false},
		{"HTTPS navigation", "GET", "192.0.2.1", []string{secureHost}, []string{"https"}, nil, true, false},
		{"ordinary HTTP", "POST", "192.0.2.1", []string{ordinaryHost}, []string{"http"}, []string{ordinary}, false, true},
		{"unknown immediate peer", "POST", "192.0.2.2", []string{secureHost}, []string{"https"}, []string{secure}, false, false},
		{"ordinary origin on HTTPS", "POST", "192.0.2.1", []string{secureHost}, []string{"https"}, []string{ordinary}, false, false},
		{"missing write origin", "POST", "192.0.2.1", []string{secureHost}, []string{"https"}, nil, false, false},
		{"duplicate origin", "POST", "192.0.2.1", []string{secureHost}, []string{"https"}, []string{secure, secure}, false, false},
		{"ambiguous forwarded host", "POST", "192.0.2.1", []string{secureHost, ordinaryHost}, []string{"https"}, []string{secure}, false, false},
		{"ambiguous forwarded scheme", "GET", "192.0.2.1", []string{ordinaryHost}, []string{"http", "https"}, nil, false, false},
		{"public host with TLS", "POST", "192.0.2.1", []string{ordinaryHost}, []string{"https"}, []string{secure}, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(tc.method, "http://backend.internal/api/me/poisson-account", nil)
			req.RemoteAddr = tc.remote + ":22345"
			for key, values := range map[string][]string{"X-Forwarded-Host": tc.hosts, "X-Forwarded-Proto": tc.schemes, "Origin": tc.origins} {
				for _, s := range values {
					req.Header.Add(key, s)
				}
			}
			if h.secureBrowserRequest(req) != tc.tls || h.ordinaryPasswordHTTP(req) != tc.plain {
				t.Fatal("unexpected browser origin policy")
			}
		})
	}
}
