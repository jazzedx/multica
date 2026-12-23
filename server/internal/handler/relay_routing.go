package handler

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"slices"
	"sync"
	"time"

	"github.com/gorilla/websocket"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/relay"
)

// A route is built only from the already-authorized server-side resource.
// Its primary remains the task / credential binding, including during failover.
type relayRoute struct {
	Workspace, Kind, Resource, Primary string
	Fallbacks                          []pgtype.UUID
	UpdatedAt                          time.Time
	ReadOnly                           bool
	// UsePool routes through the workspace relay pool instead of the
	// resource's own relay_id and fallback list.
	UsePool bool
	Allowed func(string) bool
}

func relayTable(kind string) string {
	switch kind {
	case "vcs":
		return "vcs_connection"
	case "mcp":
		return "workspace_mcp_server"
	case "server":
		return "workspace_server"
	}
	return ""
}

// Check the live binding on every attempt, including after a slow failed read.
// Revocation invalidates a primary even when a backup is still online.
func (h *Handler) onlineRelays(ctx context.Context, r relayRoute) ([]string, error) {
	if r.UsePool {
		ws := parseUUID(r.Workspace)
		pool, poolErr := h.relayPoolConfig(ctx, ws)
		if poolErr == nil && pool.Configured {
			ids, err := h.Queries.ListWorkspaceRelayPoolStations(ctx, ws)
			if err != nil {
				return nil, err
			}
			if r.Allowed != nil {
				ids = slices.DeleteFunc(ids, func(id string) bool { return !r.Allowed(id) })
			}
			return ids, nil
		}
	}
	table := relayTable(r.Kind)
	if table == "" || h.DB == nil {
		return nil, relay.ErrOffline
	}
	rows, err := h.DB.Query(ctx, `SELECT station.id::text FROM `+table+` AS service
 JOIN workspace_relay AS primary_station ON primary_station.workspace_id=service.workspace_id AND primary_station.id=service.relay_id
 JOIN workspace_relay AS station ON station.workspace_id=service.workspace_id AND (station.id=service.relay_id OR station.id=ANY(service.relay_fallback_ids))
 WHERE service.workspace_id=$1 AND service.id=$2 AND service.relay_id=$3 AND service.updated_at=$4 AND service.relay_fallback_ids=$5::uuid[]
 AND primary_station.revoked_at IS NULL AND primary_station.credential_hash IS NOT NULL
 AND NOT station.paused AND station.revoked_at IS NULL AND station.credential_hash IS NOT NULL AND station.session_id IS NOT NULL AND station.last_seen_at > now()-interval '90 seconds'
 ORDER BY (station.id=service.preferred_relay_id) DESC,station.id=service.relay_id DESC,array_position(service.relay_fallback_ids,station.id)`, r.Workspace, r.Resource, r.Primary, r.UpdatedAt, r.Fallbacks)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		if r.Allowed == nil || r.Allowed(id) {
			ids = append(ids, id)
		}
	}
	return ids, rows.Err()
}

type relayHealth struct {
	ID        string     `json:"relay_id"`
	Status    string     `json:"status"`
	Latency   int64      `json:"latency_ms"`
	InFlight  int        `json:"in_flight"`
	CheckedAt *time.Time `json:"checked_at,omitempty"`
}
type relaySwitch struct {
	From string    `json:"from"`
	To   string    `json:"to"`
	At   time.Time `json:"at"`
}
type relayRouteKey struct {
	workspace, kind, resource string
	revision                  int64
}

func (r relayRoute) key() relayRouteKey {
	return relayRouteKey{r.Workspace, r.Kind, r.Resource, r.UpdatedAt.UnixMicro()}
}

type relayUse struct {
	ID string    `json:"relay_id"`
	At time.Time `json:"at"`
}

type relayHistory struct {
	health     map[string]*relayHealth
	last       *relayUse
	failed     string
	preferNext bool
	change     *relaySwitch
	touched    time.Time
}
type relayMonitor struct {
	mu        sync.Mutex
	history   map[relayRouteKey]*relayHistory
	nextSweep time.Time
}

const relayRetryDelay = 30 * time.Second
const relayFailurePenalty = 100000

// Measure the service reached via the station, not just its control socket.
// Expired failures get a new trial on a read. Do not use writes as probes.
func routeScore(info *relayHealth, now time.Time, read bool) int64 {
	if info == nil {
		return 200
	}
	load := int64(info.InFlight) * 250
	if info.CheckedAt == nil {
		return load + 200
	}
	age := now.Sub(*info.CheckedAt)
	if info.Status == "unavailable" {
		if read && age >= relayRetryDelay && info.InFlight == 0 {
			return 0
		}
		return relayFailurePenalty + load
	}
	if age > 5*time.Minute {
		return load + 200
	}
	return min(info.Latency, 30000) + load
}

// A promotion is a preference change, not a successful call. Retain real
// observations and give the newly preferred station the next eligible request.
func (m *relayMonitor) promoted(r relayRoute, updated time.Time) {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	previous := m.history[r.key()]
	r.UpdatedAt = updated
	if previous == nil || m.history[r.key()] != nil {
		return
	}
	next := &relayHistory{
		health: make(map[string]*relayHealth), last: previous.last, change: previous.change,
		touched: time.Now(), preferNext: true,
	}
	for id, entry := range previous.health {
		observation := *entry
		observation.InFlight = 0
		next.health[id] = &observation
	}
	m.history[r.key()] = next
}

func (m *relayMonitor) begin(r relayRoute, ids []string, now time.Time) string {
	if m == nil {
		return ids[0]
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.history == nil {
		m.history = make(map[relayRouteKey]*relayHistory)
	}
	if !now.Before(m.nextSweep) {
		for k, v := range m.history {
			if now.Sub(v.touched) > time.Hour {
				delete(m.history, k)
			}
		}
		m.nextSweep = now.Add(time.Minute)
	}
	key := r.key()
	hist := m.history[key]
	if hist == nil {
		hist = &relayHistory{health: make(map[string]*relayHealth)}
		m.history[key] = hist
	}
	hist.touched = now
	best := ids[0]
	if !hist.preferNext || routeScore(hist.health[best], now, r.ReadOnly) >= relayFailurePenalty {
		for _, id := range ids[1:] {
			if routeScore(hist.health[id], now, r.ReadOnly) < routeScore(hist.health[best], now, r.ReadOnly) {
				best = id
			}
		}
	}
	if len(ids) > 1 {
		hist.preferNext = false
	}
	if hist.health[best] == nil {
		hist.health[best] = &relayHealth{ID: best, Status: "unknown"}
	}
	hist.health[best].InFlight++
	return best
}

func (m *relayMonitor) finish(ctx context.Context, r relayRoute, id string, start time.Time, failed, success bool) {
	if m == nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	hist := m.history[r.key()]
	if hist == nil || hist.health[id] == nil {
		return
	}
	entry := hist.health[id]
	entry.InFlight--
	if !failed && !success {
		return
	}
	now := time.Now().UTC()
	elapsed := max(int64(1), now.Sub(start).Milliseconds())
	if success && entry.Status == "healthy" {
		elapsed = (3*entry.Latency + elapsed) / 4
	}
	entry.CheckedAt = &now
	entry.Latency = elapsed
	if failed {
		if entry.Status != "unavailable" {
			slog.WarnContext(ctx, "workspace relay could not reach service", "workspace_id", r.Workspace, "kind", r.Kind, "resource_id", r.Resource, "relay_id", id)
		}
		hist.failed = id
		entry.Status = "unavailable"
		return
	}
	entry.Status = "healthy"
	from := hist.failed
	if hist.last != nil {
		from = hist.last.ID
	}
	if from != "" && from != id {
		hist.change = &relaySwitch{From: from, To: id, At: now}
		slog.InfoContext(ctx, "workspace relay switched", "workspace_id", r.Workspace, "kind", r.Kind, "resource_id", r.Resource, "from", from, "to", id)
	}
	hist.last = &relayUse{ID: id, At: now}
}

func (m *relayMonitor) snapshot(r relayRoute, ids []string, unavailable map[string]string) ([]relayHealth, *relaySwitch, *relayUse) {
	var hist *relayHistory
	if m != nil {
		m.mu.Lock()
		defer m.mu.Unlock()
		hist = m.history[r.key()]
	}
	out := make([]relayHealth, 0, len(ids))
	for _, id := range ids {
		entry := relayHealth{ID: id, Status: "unknown"}
		if hist != nil && hist.health[id] != nil {
			entry = *hist.health[id]
		}
		if state := unavailable[id]; state != "" {
			entry.Status = state
		}
		out = append(out, entry)
	}
	if hist != nil {
		return out, hist.change, hist.last
	}
	return out, nil, nil
}

// stationSummary reports the freshest service-call observation for each
// station in a workspace, for the relay pool settings page.
func (m *relayMonitor) stationSummary(workspace string) map[string]relayHealth {
	out := map[string]relayHealth{}
	if m == nil {
		return out
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for key, hist := range m.history {
		if key.workspace != workspace {
			continue
		}
		for id, entry := range hist.health {
			if entry == nil || entry.CheckedAt == nil {
				continue
			}
			current, ok := out[id]
			if !ok || current.CheckedAt == nil || entry.CheckedAt.After(*current.CheckedAt) {
				out[id] = *entry
			}
		}
	}
	return out
}

// A permission refusal, invalid operation or application error must never
// cause a second attempt through another station.
func relayTransportFailure(res *http.Response, err error) bool {
	if err != nil {
		var network net.Error
		var closed *websocket.CloseError
		return errors.Is(err, relay.ErrOffline) || errors.Is(err, context.DeadlineExceeded) || errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.As(err, &network) || errors.As(err, &closed)
	}
	return res != nil && (res.StatusCode == 502 || res.StatusCode == 503 || res.StatusCode == 504)
}

type relayAttemptBody struct {
	io.ReadCloser
	stop func()
}

func (b *relayAttemptBody) Close() error {
	b.stop()
	return b.ReadCloser.Close()
}

// Limit how long a read waits for headers, leaving time for another path.
// A returned stream belongs to the caller and keeps the parent deadline.
func relayAttempt(ctx context.Context, id string, split bool, send func(context.Context, string) (*http.Response, error)) (*http.Response, error) {
	if !split {
		return send(ctx, id)
	}
	budget := 8 * time.Second
	if deadline, ok := ctx.Deadline(); ok {
		budget = min(budget, time.Until(deadline)/2)
	}
	if budget <= 0 {
		return nil, context.DeadlineExceeded
	}
	child, cancel := context.WithCancel(ctx)
	timer := time.AfterFunc(budget, cancel)
	res, err := send(child, id)
	// Never turn an explicit denial into a retryable timeout if the timer
	// and response arrive together.
	if !timer.Stop() && res == nil && errors.Is(err, context.Canceled) {
		cancel()
		return nil, context.DeadlineExceeded
	}
	if err != nil || res == nil {
		cancel()
		return res, err
	}
	res.Body = &relayAttemptBody{res.Body, cancel}
	return res, nil
}

// A station-specific credential still gives us a real observation of the
// primary. Keep it out of candidate selection and never replay it elsewhere.
func (h *Handler) dispatchPinned(ctx context.Context, r relayRoute, send func() (*http.Response, error)) (*http.Response, error) {
	start := time.Now()
	h.relayMonitor.begin(r, []string{r.Primary}, start)
	res, err := send()
	h.recordRelayResult(ctx, r, r.Primary, start, res, err)
	return res, err
}

func (h *Handler) recordRelayResult(ctx context.Context, r relayRoute, id string, start time.Time, res *http.Response, err error) bool {
	failed := ctx.Err() == nil && relayTransportFailure(res, err)
	success := err == nil && res != nil && res.StatusCode >= 200 && res.StatusCode < 300
	h.relayMonitor.finish(ctx, r, id, start, failed, success)
	return failed
}

func (h *Handler) dispatchRouted(ctx context.Context, r relayRoute, send func(context.Context, string) (*http.Response, error)) (*http.Response, error) {
	if !r.UsePool && r.Allowed != nil && !r.Allowed(r.Primary) {
		return nil, relay.ErrOffline
	}
	if len(r.Fallbacks) == 0 && !r.UsePool {
		return h.dispatchPinned(ctx, r, func() (*http.Response, error) { return send(ctx, r.Primary) })
	}
	var tried []string
	for {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		ids, err := h.onlineRelays(ctx, r)
		if err != nil {
			return nil, err
		}
		ids = slices.DeleteFunc(ids, func(id string) bool { return slices.Contains(tried, id) })
		if len(ids) == 0 {
			return nil, relay.ErrOffline
		}
		start := time.Now()
		id := h.relayMonitor.begin(r, ids, start)
		again := r.ReadOnly && len(ids) > 1 && len(tried) < 2
		res, err := relayAttempt(ctx, id, again, send)
		failed := h.recordRelayResult(ctx, r, id, start, res, err)
		if !again || !failed {
			return res, err
		}
		if res != nil {
			res.Body.Close()
		}
		tried = append(tried, id)
	}
}
