package daemon

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/cli"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

func TestAuthRetryOneProbeAcrossRuntimes(t *testing.T) {
	var retry authRetry
	now := time.Now()
	stale, _ := retry.begin(now)
	for _, seconds := range []int{15, 30, 60, 120, 240, 300, 300} {
		gen, ok := retry.begin(now)
		if !ok {
			t.Fatal("expected probe")
		}
		retry.finish(gen, &requestError{StatusCode: http.StatusUnauthorized}, now)
		retry.finish(stale, &requestError{StatusCode: http.StatusUnauthorized}, now)
		retry.finish(stale, nil, now)
		now = now.Add(time.Duration(seconds) * time.Second)
		if _, ok := retry.begin(now.Add(-time.Nanosecond)); ok {
			t.Fatalf("request allowed before %ds elapsed", seconds)
		}
	}
	probe, ok := retry.begin(now)
	if !ok {
		t.Fatal("failed to resume")
	}
	if _, ok := retry.begin(now); ok {
		t.Fatal("multiple concurrent probes")
	}
	retry.finish(probe, nil, now)
	for _, status := range []int{403, 404, 429, 503} {
		gen, ok := retry.begin(now)
		if !ok || retry.pending() {
			t.Fatal("normal polling did not resume")
		}
		retry.finish(gen, &requestError{StatusCode: status}, now)
		if retry.pending() {
			t.Fatalf("unrelated status %d delayed polling", status)
		}
	}
}

func TestAuthRetryKeepsBackoffWhenProbeGetsNoAnswer(t *testing.T) {
	for name, probeErr := range map[string]error{
		"deadline": context.DeadlineExceeded,
		"canceled": fmt.Errorf("heartbeat: %w", context.Canceled),
		"network":  &net.OpError{Op: "dial", Net: "tcp", Err: errors.New("connection refused")},
	} {
		t.Run(name, func(t *testing.T) {
			var retry authRetry
			now := time.Now()
			gen, _ := retry.begin(now)
			retry.finish(gen, &requestError{StatusCode: http.StatusUnauthorized}, now)
			now = now.Add(15 * time.Second)
			gen, ok := retry.begin(now)
			if !ok {
				t.Fatal("expected probe after the cooldown")
			}
			retry.finish(gen, probeErr, now)
			if !retry.pending() {
				t.Fatal("a probe without an HTTP answer cleared the cooldown")
			}
			gen, ok = retry.begin(now)
			if !ok {
				t.Fatal("probe slot was not released")
			}
			retry.finish(gen, &requestError{StatusCode: http.StatusUnauthorized}, now)
			if _, ok := retry.begin(now.Add(30*time.Second - time.Nanosecond)); ok {
				t.Fatal("back-off restarted instead of doubling to 30s")
			}
			if _, ok := retry.begin(now.Add(30 * time.Second)); !ok {
				t.Fatal("expected probe after 30s")
			}
		})
	}
}

func TestDaemonAuthRetrySharedByHeartbeatAndClaims(t *testing.T) {
	for _, status := range []int{http.StatusUnauthorized, http.StatusUpgradeRequired} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			var requests atomic.Int32
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Header.Get("Authorization") != "Bearer test-login" {
					t.Error("missing credentials")
				}
				if requests.Add(1) == 1 {
					if status == http.StatusUpgradeRequired {
						w.Header().Set("Retry-After", "300")
					}
					http.Error(w, "sensitive-body", status)
					return
				}
				io.WriteString(w, "{}")
			}))
			defer srv.Close()
			var logs bytes.Buffer
			d := &Daemon{client: NewClient(srv.URL), logger: captureLogger(&logs)}
			d.client.SetToken("test-login")
			ctx := t.Context()
			claim := func() (claimTasksResult, error) {
				return d.claimTasksWSFirst(ctx, "daemon", []string{"r1", "r2"}, 1, "r2")
			}
			if status == http.StatusUnauthorized {
				d.sendRuntimeHeartbeat(ctx, "r1", protocol.HeartbeatReasonWSAckStale)
				if !strings.Contains(logs.String(), "multica login") || strings.Contains(logs.String(), "sensitive-body") {
					t.Fatalf("expected a safe login hint, got %s", logs.String())
				}
			} else if _, err := claim(); err == nil || !strings.Contains(err.Error(), "HTTPS") || strings.Contains(err.Error(), "sensitive-body") {
				t.Fatalf("expected a safe server URL hint, got %v", err)
			} else if d.authRetry.delay != 5*time.Minute {
				t.Fatalf("Retry-After ignored: %v", d.authRetry.delay)
			}
			for _, legacy := range []bool{true, false} {
				d.batchClaimUnsupported.Store(legacy)
				d.sendRuntimeHeartbeat(ctx, "r2", protocol.HeartbeatReasonWSAckStale)
				result, err := claim()
				if err != nil || result.ForceRecheckedRuntimeIDs == nil || len(*result.ForceRecheckedRuntimeIDs) != 0 {
					t.Fatalf("skipped claim consumed a wakeup: %+v, %v", result, err)
				}
			}
			if requests.Load() != 1 {
				t.Fatalf("sent %d requests during backoff", requests.Load())
			}
			if err := d.client.ReportUpdateResult(ctx, "r1", "update", nil); err != nil || requests.Load() != 2 {
				t.Fatalf("result reporting blocked: %v", err)
			}
			d.authRetry.next = time.Time{}
			d.sendRuntimeHeartbeat(ctx, "r1", protocol.HeartbeatReasonWSAckStale)
			if _, err := claim(); err != nil || requests.Load() != 4 || d.authRetry.pending() {
				t.Fatalf("successful probe did not restore polling: requests=%d, err=%v", requests.Load(), err)
			}
		})
	}
}

func TestDaemonRedirectStaysOnOrigin(t *testing.T) {
	var external atomic.Int32
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		external.Add(1)
	}))
	defer other.Close()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/daemon/heartbeat":
			http.Redirect(w, r, "/same-origin", http.StatusPermanentRedirect)
		case "/same-origin":
			if r.Header.Get("Authorization") != "Bearer test-login" || r.Method != http.MethodPost {
				t.Error("same-origin request lost authorization or method")
			}
			io.WriteString(w, "{}")
		default:
			http.Redirect(w, r, other.URL+"/sensitive-location", http.StatusPermanentRedirect)
		}
	}))
	defer srv.Close()
	d := &Daemon{client: NewClient(srv.URL), logger: captureLogger(&bytes.Buffer{})}
	d.client.SetToken("test-login")
	if _, err := d.client.SendHeartbeat(t.Context(), "r", protocol.HeartbeatReasonWSAckStale); err != nil {
		t.Fatal(err)
	}
	_, claimErr := d.claimTasksWSFirst(t.Context(), "daemon", []string{"r"}, 1)
	_, workspaceErr := d.client.ListWorkspaces(t.Context())
	for _, err := range []error{claimErr, workspaceErr} {
		var resp *requestError
		if !errors.As(err, &resp) || resp.StatusCode != http.StatusPermanentRedirect || !strings.Contains(err.Error(), "HTTPS") || strings.Contains(err.Error(), "sensitive-location") {
			t.Fatalf("unexpected redirect error %v", err)
		}
	}
	if !d.authRetry.pending() || external.Load() != 0 {
		t.Fatal("cross-origin redirect was followed or retried")
	}
}

func TestDaemonAuthRetryReloadsChangedLoginOnlyWhenIdle(t *testing.T) {
	setTestUserHome(t, t.TempDir())
	t.Setenv(cli.TaskConfigRootEnv, "")
	var attempts atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts.Add(1)
		if r.URL.Path != "/api/me" || r.Header.Get("Authorization") != "Bearer new" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		io.WriteString(w, "{}")
	}))
	defer srv.Close()
	d, restarts := newSelfReloadTestDaemon(t, "0.1")
	d.client = NewClient(srv.URL)
	d.cfg.ServerBaseURL = srv.URL
	d.cfg.Profile = "test"
	d.userLogin = "previous"
	save := func(url, token string) {
		t.Helper()
		if err := cli.SaveCLIConfigForProfile(cli.CLIConfig{ServerURL: url, Token: token}, d.cfg.Profile); err != nil {
			t.Fatal(err)
		}
	}
	checkIdle := func() {
		t.Helper()
		if d.restartOnLoginChange(t.Context()) || claimsPaused(t, d) || d.updating.Load() || restarts.Load() != 0 {
			t.Fatal("unexpected restart or claim barrier")
		}
	}
	save(d.cfg.ServerBaseURL, "new")
	checkIdle()
	d.authRetry.finish(0, &requestError{StatusCode: http.StatusUpgradeRequired}, time.Now())
	checkIdle()
	d.authRetry.finish(1, &requestError{StatusCode: http.StatusUnauthorized}, time.Now())
	save("https://other.example.test", "new")
	checkIdle()
	save(d.cfg.ServerBaseURL, d.userLogin)
	checkIdle()
	save(d.cfg.ServerBaseURL, "new")
	d.activeTasks.Add(1)
	checkIdle()
	d.activeTasks.Add(-1)
	if !d.tryEnterClaim() {
		t.Fatal("claim unexpectedly blocked")
	}
	checkIdle()
	d.exitClaim()
	d.cfg.AutoReloadEnabled = false
	checkIdle()
	d.cfg.AutoReloadEnabled = true
	if attempts.Load() != 0 {
		t.Fatal("attempted to validate a login when a restart was not allowed")
	}
	save(d.cfg.ServerBaseURL, "invalid")
	checkIdle()
	checkIdle()
	if attempts.Load() != 1 {
		t.Fatal("failed preflight was retried during the same cooldown")
	}
	save(d.cfg.ServerBaseURL, "new")
	d.authRetry.finish(2, &requestError{StatusCode: http.StatusUnauthorized}, time.Now())
	if !d.restartOnLoginChange(t.Context()) || !claimsPaused(t, d) || restarts.Load() != 1 || attempts.Load() != 2 {
		t.Fatal("idle daemon did not schedule a protected restart")
	}
}

func TestHeartbeatRoundBatchFollowsAuthRetry(t *testing.T) {
	t.Parallel()

	hs, srv := newHeartbeatServer(t, func(w http.ResponseWriter, req heartbeatRequest) {
		w.WriteHeader(http.StatusUnauthorized)
	})
	runtimes := make([]string, protocol.DaemonHeartbeatMaxBatchRuntimes+1)
	for i := range runtimes {
		runtimes[i] = fmt.Sprintf("rt-%03d", i)
	}
	d := newHeartbeatTestDaemon(srv.URL, 15*time.Second, runtimes...)
	state := &heartbeatRoundState{interval: 15 * time.Second}

	// The first batch is rejected, so the rest of the round is skipped too.
	d.runHeartbeatRound(t.Context(), state)
	if got := len(hs.snapshot()); got != 1 || !d.authRetry.pending() {
		t.Fatalf("requests = %d, pending = %v; want one rejected probe", got, d.authRetry.pending())
	}
	d.runHeartbeatRound(t.Context(), state)
	if got := len(hs.snapshot()); got != 1 {
		t.Fatalf("requests = %d during cooldown, want 1", got)
	}
}
