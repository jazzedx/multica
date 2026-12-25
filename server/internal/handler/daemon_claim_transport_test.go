package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
)

func TestDaemonClaimRetainsUpgradeTransport(t *testing.T) {
	oldQuery, oldProxies := testHandler.poissonQuery, testHandler.cfg.TrustedProxies
	t.Cleanup(func() { testHandler.poissonQuery, testHandler.cfg.TrustedProxies = oldQuery, oldProxies })
	testHandler.cfg.TrustedProxies = []netip.Prefix{netip.MustParsePrefix("192.0.2.10/32")}
	for _, tc := range []struct {
		name, scheme, peer, forwarded string
		want                          bool
	}{
		{"direct TLS", "https", "192.0.2.20:80", "", true},
		{"unverified peer on TLS", "https", "192.0.2.20:80", "", false},
		{"trusted TLS terminator", "http", "192.0.2.10:80", "https", true},
		{"untrusted forwarded scheme", "http", "192.0.2.20:80", "https", false},
		{"cleartext", "http", "192.0.2.20:80", "", false},
		{"cleartext upstream of TLS terminator", "https", "192.0.2.10:80", "http", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			agent, session, runtime, daemon := setupDirectChatSession(t, t.Context(), "WebSocket claim")
			err := testHandler.ConfigurePoissonRuntimeQuery("https://app.example", runtime, []byte(strings.Repeat("ab", 32)), func(context.Context, string) (string, string, error) {
				t.Fatal("claim read a credential")
				return "", "", nil
			}, func(context.Context, string, []byte) ([]byte, error) {
				t.Fatal("claim dispatched a query")
				return nil, nil
			})
			if err != nil {
				t.Fatal(err)
			}
			task := sendDirectChat(t, t.Context(), agent, session, "personal query")
			dbfx.Exec(t, `UPDATE agent_task_queue SET context=context || jsonb_build_object('private_query_sender', originator_user_id::text) WHERE id=$1`, task)
			req := newOwnerDaemonRequest("GET", tc.scheme+"://app.example/api/daemon/ws", nil)
			req.RemoteAddr = tc.peer
			if tc.forwarded != "" {
				req.Header.Set("X-Forwarded-Proto", tc.forwarded)
			}
			identity, ok := testHandler.buildDaemonWebSocketIdentity(httptest.NewRecorder(), req, []string{runtime}, testUserID)
			if !ok {
				t.Fatal("upgrade identity rejected")
			}
			// Hub verifies a fresh host-key challenge before exposing the connection to the RPC dispatcher.
			identity.PersonalVerified = tc.name != "unverified peer on TLS"
			body, err := json.Marshal(map[string]any{"daemon_id": daemon, "runtime_ids": []string{runtime}, "max_tasks": 1})
			if err != nil {
				t.Fatal(err)
			}
			status, raw, err := testHandler.DaemonRPCHandler(t.Context(), identity, "tasks.claim", body)
			var claim batchClaimReceiptResponse
			if err != nil || status != 200 || json.Unmarshal(raw, &claim) != nil || len(claim.Tasks) != 1 || claim.Tasks[0].ID != task {
				t.Fatalf("unexpected claim status %d, error %v", status, err)
			}
			if bytes.Contains(raw, []byte(`"poisson-services"`)) != tc.want {
				t.Fatalf("personal tool availability should be %t", tc.want)
			}
		})
	}
}
