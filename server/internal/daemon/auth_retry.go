package daemon

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/multica-ai/multica/server/internal/cli"
)

// Heartbeats and claims share the same server and credentials. After a
// rejection allow a single probe across all runtimes, leaving in-flight
// task execution and result delivery alone.
type authRetry struct {
	mu         sync.Mutex
	generation uint64
	delay      time.Duration
	next       time.Time
	probing    bool
	checkLogin bool
}

func (a *authRetry) pending() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.delay > 0
}

func (a *authRetry) begin(now time.Time) (uint64, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.probing || now.Before(a.next) {
		return 0, false
	}
	a.probing = a.delay > 0
	return a.generation, true
}

func (a *authRetry) finish(generation uint64, err error, now time.Time) {
	a.mu.Lock()
	defer a.mu.Unlock()
	// Count concurrent rejections just once. A late response from before
	// the rejection must not reset the cooldown either.
	if a.generation != generation {
		return
	}
	a.probing = false
	var resp *requestError
	if err != nil && !errors.As(err, &resp) {
		// No HTTP answer (timeout, cancellation, dropped connection) says
		// nothing about the credentials: keep the cooldown and its back-off
		// so the next probe still runs on schedule.
		return
	}
	a.checkLogin = false
	if resp != nil && (resp.StatusCode == http.StatusUnauthorized || resp.serverURLRejected()) {
		a.generation++
		a.checkLogin = resp.StatusCode == http.StatusUnauthorized
		a.delay = min(5*time.Minute, max(15*time.Second, 2*a.delay, authRetryAfter(resp.RetryAfter, now)))
		a.next = now.Add(a.delay)
		return
	}
	a.delay = 0
	a.next = time.Time{}
}

func authRetryAfter(value string, now time.Time) time.Duration {
	if value == "" {
		return 0
	}
	if seconds, err := strconv.ParseUint(value, 10, 32); err == nil {
		return time.Duration(seconds) * time.Second
	}
	if deadline, err := http.ParseTime(value); err == nil {
		return deadline.Sub(now)
	}
	return 0
}

func (d *Daemon) pollHeartbeat(ctx context.Context, runtimeID, reason string) (*HeartbeatResponse, error) {
	generation, ok := d.authRetry.begin(time.Now())
	if !ok {
		return nil, nil
	}
	resp, err := d.client.SendHeartbeat(ctx, runtimeID, reason)
	d.authRetry.finish(generation, err, time.Now())
	return resp, err
}

// pollHeartbeatBatch is pollHeartbeat for the batch form: one request covers
// many runtimes, so it is also one probe. A nil response with a nil error
// means the request was skipped during a cooldown.
func (d *Daemon) pollHeartbeatBatch(ctx context.Context, runtimeIDs []string, reason string) (*HeartbeatBatchResponse, error) {
	generation, ok := d.authRetry.begin(time.Now())
	if !ok {
		return nil, nil
	}
	resp, err := d.client.SendHeartbeatBatch(ctx, runtimeIDs, reason)
	d.authRetry.finish(generation, err, time.Now())
	return resp, err
}

// Reuse startup's credential exchange and validation. Never hot-swap the
// identity of an active task or reuse a login saved for another server.
func (d *Daemon) restartOnLoginChange(ctx context.Context) bool {
	if !d.cfg.AutoReloadEnabled || d.cfg.LaunchedBy == "desktop" || d.userLogin == "" {
		return false
	}
	d.authRetry.mu.Lock()
	check := d.authRetry.checkLogin
	d.authRetry.mu.Unlock()
	if !check {
		return false
	}
	cfg, err := cli.LoadCLIConfigForProfile(d.cfg.Profile)
	if err != nil || cfg.Token == "" || cfg.Token == d.userLogin {
		return false
	}
	server, err := NormalizeServerBaseURL(cfg.ServerURL)
	if err != nil || server != d.cfg.ServerBaseURL || ctx.Err() != nil || !d.updating.CompareAndSwap(false, true) {
		return false
	}
	if !d.trySetClaimBarrier() {
		d.updating.Store(false)
		return false
	}
	// Match manual restart's preflight. Check a changed login at most once
	// per 401 cooldown, never against a redirect or upgrade-only endpoint.
	d.authRetry.mu.Lock()
	check = d.authRetry.checkLogin
	d.authRetry.checkLogin = false
	d.authRetry.mu.Unlock()
	if check {
		checkCtx, cancel := cli.APIContext(ctx)
		defer cancel()
		if d.client.getJSONWithToken(checkCtx, "/api/me", cfg.Token, nil) == nil && ctx.Err() == nil {
			d.logger.Info("login changed after a server rejection; restarting the idle daemon")
			if d.triggerRestart() {
				return true
			}
		}
	}
	d.releaseClaimBarrier()
	d.updating.Store(false)
	return false
}
