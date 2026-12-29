package handler

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/repoactivity"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// The repository activity page, pipeline board and workload board all read a
// repository window through here. A snapshot row holds the attributed history
// the API last returned, so reopening a page costs one indexed row read
// instead of another sweep of every repository. A background observer checks
// each snapshot's newest commit every hour and only re-reads the code
// host when that commit changed; pages show the timestamp of the last refresh.
const (
	activitySnapshotObserveTimeout = 90 * time.Second
	activitySnapshotFanout         = 4
	activitySnapshotSweepBatch     = 200
	activityIdentityVersion        = 1
	// activitySnapshotOnDemandCooldown bounds how often a page request may ask
	// the code host for a snapshot's newest commit: one head check per minute
	// per snapshot key keeps the code host quiet while pushes still surface on
	// the next page poll instead of the next hour boundary.
	activitySnapshotOnDemandCooldown = 60 * time.Second
)

// activityHourStart truncates an instant to its UTC hour. The hourly observer
// runs on this boundary, and a snapshot's refresh time is shown on this
// boundary, so the boards display a whole hour instead of the second a page
// was opened.
func activityHourStart(t time.Time) time.Time {
	return t.UTC().Truncate(time.Hour)
}

// activityCacheWindow returns the window a snapshot is keyed on. A rolling
// window ("last N days ending now") moves at the second, so keying a snapshot
// on the exact request window created a new row — and a new sweep of every
// repository from the code host — on each page open. A window that ends
// mid-day is widened to the end of its local day, the same calendar-day range
// the code activity page and the pipeline board already ask for. Every page
// open through the day then shares one snapshot, which the hourly observer
// refreshes in place.
func activityCacheWindow(since, until time.Time, loc *time.Location) (time.Time, time.Time) {
	if loc == nil {
		loc = time.UTC
	}
	local := until.In(loc)
	midnight := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, loc)
	if !until.Equal(midnight) {
		until = midnight.AddDate(0, 0, 1)
	}
	return since, until.UTC()
}

// snapshotObserveDue reports a snapshot whose last observation happened in an
// earlier hour, so the hourly observer (and a page open after a missed sweep)
// refreshes it.
func snapshotObserveDue(snap activitySnapshot, now time.Time) bool {
	return activityHourStart(snap.observedAt).Before(activityHourStart(now))
}

type activitySnapshot struct {
	workspace   pgtype.UUID
	repository  string
	scope       string
	kind        string
	since       time.Time
	until       time.Time
	history     repoactivity.History
	headSHA     string
	refreshedAt time.Time
	observedAt  time.Time
}

type activitySnapshotState struct {
	mu       sync.Mutex
	inflight map[string]bool
	onDemand map[string]time.Time
}

var activitySnapshotStateInit sync.Mutex

func (h *Handler) activitySnapshotState() *activitySnapshotState {
	activitySnapshotStateInit.Lock()
	defer activitySnapshotStateInit.Unlock()
	if h.activitySnapshots == nil {
		h.activitySnapshots = &activitySnapshotState{}
	}
	return h.activitySnapshots
}

func (s *activitySnapshotState) begin(key string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.inflight == nil {
		s.inflight = map[string]bool{}
	}
	if s.inflight[key] {
		return false
	}
	s.inflight[key] = true
	return true
}

func (s *activitySnapshotState) end(key string) {
	s.mu.Lock()
	delete(s.inflight, key)
	s.mu.Unlock()
}

// onDemandDue reports whether a snapshot key may spend one head check against
// the code host; markOnDemand stamps the cooldown start.
func (s *activitySnapshotState) onDemandDue(key string, now time.Time) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	last, ok := s.onDemand[key]
	if !ok || now.Sub(last) >= activitySnapshotOnDemandCooldown {
		return true
	}
	return false
}

func (s *activitySnapshotState) markOnDemand(key string, now time.Time) {
	s.mu.Lock()
	if s.onDemand == nil {
		s.onDemand = map[string]time.Time{}
	}
	s.onDemand[key] = now
	s.mu.Unlock()
}

func snapshotKind(kind string) bool {
	switch kind {
	case "history", "merges":
		return true
	}
	return false
}

func (s activitySnapshot) key() string {
	return strings.Join([]string{
		uuidToString(s.workspace), s.repository, s.scope, s.kind,
		s.since.UTC().Format(time.RFC3339Nano), s.until.UTC().Format(time.RFC3339Nano),
	}, "|")
}

func (h *Handler) loadActivitySnapshot(ctx context.Context, row activitySnapshot) (activitySnapshot, bool, error) {
	var out activitySnapshot
	var history []byte
	out = row
	err := h.DB.QueryRow(ctx, `SELECT history, head_sha, refreshed_at, observed_at
		FROM repository_activity_snapshots
		WHERE workspace_id=$1 AND repository_id=$2 AND cache_scope=$3 AND window_kind=$4
		  AND since_at=$5 AND until_at=$6`,
		row.workspace, row.repository, row.scope, row.kind, row.since, row.until).
		Scan(&history, &out.headSHA, &out.refreshedAt, &out.observedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return out, false, nil
	}
	if err != nil {
		return out, false, err
	}
	if json.Unmarshal(history, &out.history) != nil {
		return activitySnapshot{}, false, nil
	}
	return out, true, nil
}

func (h *Handler) saveActivitySnapshot(ctx context.Context, row activitySnapshot) error {
	history, err := json.Marshal(row.history)
	if err != nil {
		return err
	}
	if row.refreshedAt.IsZero() {
		row.refreshedAt = time.Now().UTC()
	}
	if row.observedAt.IsZero() {
		row.observedAt = row.refreshedAt
	}
	_, err = h.DB.Exec(ctx, `INSERT INTO repository_activity_snapshots
		(workspace_id, repository_id, cache_scope, window_kind, since_at, until_at, history, head_sha, refreshed_at, observed_at)
		SELECT w.id, $2, $3, $4, $5, $6, $7, $8, $9, $10
		FROM workspace w WHERE w.id=$1
		ON CONFLICT (workspace_id, repository_id, cache_scope, window_kind, since_at, until_at)
		DO UPDATE SET history=excluded.history, head_sha=excluded.head_sha,
		  refreshed_at=excluded.refreshed_at, observed_at=excluded.observed_at`,
		row.workspace, row.repository, row.scope, row.kind, row.since, row.until,
		history, row.headSHA, row.refreshedAt, row.observedAt)
	return err
}

func (h *Handler) touchActivitySnapshotObserved(ctx context.Context, row activitySnapshot, at time.Time) error {
	_, err := h.DB.Exec(ctx, `UPDATE repository_activity_snapshots SET observed_at=$7
		WHERE workspace_id=$1 AND repository_id=$2 AND cache_scope=$3 AND window_kind=$4
		  AND since_at=$5 AND until_at=$6`,
		row.workspace, row.repository, row.scope, row.kind, row.since, row.until, at)
	return err
}

// touchActivitySnapshotRefreshed marks an hourly observation that confirmed
// the cached window. The refresh time is the whole hour the observer ran, so
// the boards show the cache clock rather than the time a page was opened.
func (h *Handler) touchActivitySnapshotRefreshed(ctx context.Context, row activitySnapshot, refreshedAt, observedAt time.Time) error {
	_, err := h.DB.Exec(ctx, `UPDATE repository_activity_snapshots SET refreshed_at=$7, observed_at=$8
		WHERE workspace_id=$1 AND repository_id=$2 AND cache_scope=$3 AND window_kind=$4
		  AND since_at=$5 AND until_at=$6`,
		row.workspace, row.repository, row.scope, row.kind, row.since, row.until, refreshedAt, observedAt)
	return err
}

// cachedRepositoryActivity serves a window from the persistent snapshot cache
// when one exists and loads it from the code host otherwise. The short
// in-memory cache still coalesces concurrent readers of the same snapshot key.
func (h *Handler) cachedRepositoryActivity(
	ctx context.Context,
	ws pgtype.UUID,
	member db.Member,
	repoID string,
	client repoactivity.Client,
	a activityQuery,
	kind string,
	load func() (repoactivity.History, error),
) (repoactivity.History, error) {
	if h.DB == nil || !snapshotKind(kind) || client.CacheScope == "" {
		return h.cachedActivity(ctx, ws, member, client.CacheID(repoID), a, kind, load)
	}
	row := activitySnapshot{workspace: ws, repository: repoID, scope: client.CacheScope, kind: kind, since: a.since, until: a.until}
	key := row.key()
	run := func() (repoactivity.History, error) {
		now := time.Now().UTC()
		if snap, ok, err := h.loadActivitySnapshot(ctx, row); err == nil && ok {
			if snapshotObserveDue(snap, now) || snapshotNeedsIdentity(snap) {
				due := snap
				due.history = repoactivity.History{}
				h.triggerActivitySnapshotObserve(due)
			} else if state := h.activitySnapshotState(); state.onDemandDue(key, now) {
				// Pushes land between hourly observations. One head check per
				// cooldown window surfaces a new commit on the next page poll;
				// a changed head reloads synchronously so this very response
				// already carries the fresh rows.
				state.markOnDemand(key, now)
				observeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 30*time.Second)
				_ = h.observeActivitySnapshot(observeCtx, snap)
				cancel()
				if fresh, ok2, err2 := h.loadActivitySnapshot(ctx, row); err2 == nil && ok2 {
					snap = fresh
				}
			}
			hist := snap.history
			// Rows written before the hourly clock carry the second a page was
			// opened; show their whole hour instead.
			hist.RefreshedAt = activityHourStart(snap.refreshedAt)
			hist.ObservedAt = snap.observedAt
			return hist, nil
		}
		hist, err := load()
		if err != nil {
			return hist, err
		}
		stamp := activityHourStart(now)
		hist.RefreshedAt, hist.ObservedAt = stamp, now
		hist.IdentityVersion = activityIdentityVersion
		saved := row
		saved.history = hist
		saved.headSHA = historyHeadSHA(hist)
		saved.refreshedAt, saved.observedAt = stamp, now
		saveCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		_ = h.saveActivitySnapshot(saveCtx, saved)
		cancel()
		return hist, nil
	}
	if h.ActivityHistoryCache == nil {
		return run()
	}
	return h.ActivityHistoryCache.History(ctx, "snapshot|"+row.key(), run)
}

// snapshotNeedsIdentity reports an older snapshot whose archived commits do
// not carry the author email the member code match needs. It is refreshed once
// after the version bump, then the stored version suppresses further reloads.
func snapshotNeedsIdentity(snap activitySnapshot) bool {
	return snap.kind == "history" && len(snap.history.Commits) > 0 && snap.history.IdentityVersion < activityIdentityVersion
}

func historyHeadSHA(hist repoactivity.History) string {
	sha := ""
	var at time.Time
	for _, commit := range hist.Commits {
		if sha == "" || commit.CommittedAt.After(at) {
			sha, at = commit.SHA, commit.CommittedAt
		}
	}
	return sha
}

func (h *Handler) triggerActivitySnapshotObserve(snap activitySnapshot) {
	state := h.activitySnapshotState()
	key := snap.key()
	if !state.begin(key) {
		return
	}
	go func() {
		defer state.end(key)
		ctx, cancel := context.WithTimeout(context.Background(), activitySnapshotObserveTimeout)
		defer cancel()
		h.observeActivitySnapshot(ctx, snap)
	}()
}

// advanceActivitySnapshotChecks only writes the observation time: the snapshot
// already holds the current window for this observation round. It runs after
// the request's context may be gone, so it gets its own short deadline.
func (h *Handler) touchSnapshot(ctx context.Context, snap activitySnapshot, at time.Time) {
	touchCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	_ = h.touchActivitySnapshotObserved(touchCtx, snap, at)
}

func (h *Handler) refreshSnapshotClock(ctx context.Context, snap activitySnapshot, refreshedAt, observedAt time.Time) {
	touchCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	_ = h.touchActivitySnapshotRefreshed(touchCtx, snap, refreshedAt, observedAt)
}

// observeActivitySnapshot checks the newest commit in the window. An unchanged
// head advances observed_at and stamps the whole hour as refreshed_at; a
// changed head reloads the full window (the commit archive reuses its verified
// tail) and stores it with the same hourly refreshed_at.
func (h *Handler) observeActivitySnapshot(ctx context.Context, snap activitySnapshot) bool {
	current, ok, err := h.loadActivitySnapshot(ctx, snap)
	if err != nil || !ok {
		return false
	}
	now := time.Now().UTC()
	stamp := activityHourStart(now)
	source, member, ok := h.snapshotObserverSource(ctx, current)
	if !ok {
		h.touchSnapshot(ctx, current, now)
		return false
	}
	client, done, err := h.activityClient(ctx, source)
	if err != nil {
		h.touchSnapshot(ctx, current, now)
		return false
	}
	defer done()
	head, hasHead, err := client.HeadCommit(ctx, current.since, current.until)
	if err != nil {
		h.touchSnapshot(ctx, current, now)
		return false
	}
	headSHA := ""
	if hasHead {
		headSHA = head.SHA
	}
	if headSHA == current.headSHA && !snapshotNeedsIdentity(current) {
		h.refreshSnapshotClock(ctx, current, stamp, now)
		return true
	}
	hist, err := h.refreshActivitySnapshotHistory(ctx, current.workspace, member, current.repository, client, current.kind, current.since, current.until)
	if err != nil {
		h.touchSnapshot(ctx, current, now)
		return false
	}
	hist.RefreshedAt, hist.ObservedAt = stamp, now
	hist.IdentityVersion = activityIdentityVersion
	if stamped := historyHeadSHA(hist); stamped != "" {
		headSHA = stamped
	}
	current.history = hist
	current.headSHA = headSHA
	current.refreshedAt, current.observedAt = stamp, now
	saveCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	return h.saveActivitySnapshot(saveCtx, current) == nil
}

func (h *Handler) refreshActivitySnapshotHistory(
	ctx context.Context,
	ws pgtype.UUID,
	member db.Member,
	repoID string,
	client repoactivity.Client,
	kind string,
	since, until time.Time,
) (repoactivity.History, error) {
	client.Stats = activityStatsStore{h: h, repoID: repoID}
	archive := activityArchive{db: h.DB, ws: ws, member: member.UserID, repo: repoID}
	if h.DB != nil && member.UserID.Valid {
		client.Archive = archive
	}
	if kind == "merges" {
		merges, partial, err := client.MergedPulls(ctx, since, until)
		hist := repoactivity.History{Merges: merges, Partial: partial}
		if err != nil {
			return hist, err
		}
		if err := h.classifyActivityOrigin(ctx, ws, client, repoID, since, until, &hist); err != nil {
			return hist, errActivityProvenance
		}
		return hist, nil
	}
	hist, err := client.History(ctx, since, until)
	if err != nil {
		return hist, err
	}
	if kind == "history" {
		if h.DB != nil && member.UserID.Valid {
			if err := archive.markUpstream(ctx, hist.Commits); err != nil {
				return hist, errActivityProvenance
			}
		}
		if err := h.attributeActivity(ctx, ws, client, &hist); err != nil {
			return hist, errActivityProvenance
		}
		if err := h.classifyActivityOrigin(ctx, ws, client, repoID, since, until, &hist); err != nil {
			return hist, errActivityProvenance
		}
	}
	return hist, nil
}

// snapshotObserverSource resolves the repository source and the member whose
// archive row receives the refreshed window. Only a workspace credential
// (board token, fixed connection token, direct token or SSH report) or the
// member named by the cache scope is used.
func (h *Handler) snapshotObserverSource(ctx context.Context, snap activitySnapshot) (repositorySource, db.Member, bool) {
	sources, err := h.workspaceActivitySources(ctx, snap.workspace)
	if err != nil {
		return repositorySource{}, db.Member{}, false
	}
	index := -1
	for i := range sources {
		if sources[i].ID == snap.repository {
			index = i
			break
		}
	}
	if index < 0 {
		return repositorySource{}, db.Member{}, false
	}
	source := sources[index]
	memberID := ""
	if strings.HasPrefix(snap.scope, "member:") {
		memberID = strings.TrimPrefix(snap.scope, "member:")
	}
	var userID pgtype.UUID
	if memberID != "" {
		parsed, err := parseUUIDLoose(memberID)
		if err != nil {
			return repositorySource{}, db.Member{}, false
		}
		if err := h.DB.QueryRow(ctx, `SELECT user_id FROM member WHERE workspace_id=$1 AND user_id=$2`, snap.workspace, parsed).Scan(&userID); err != nil {
			return repositorySource{}, db.Member{}, false
		}
	} else {
		if err := h.DB.QueryRow(ctx, `SELECT user_id FROM member WHERE workspace_id=$1
			ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, created_at LIMIT 1`, snap.workspace).Scan(&userID); err != nil {
			return repositorySource{}, db.Member{}, false
		}
	}
	source.relayMember = uuidToString(userID)
	source.relayError = nil
	switch {
	case source.Provider == "ssh":
		if source.sshReport == nil {
			return repositorySource{}, db.Member{}, false
		}
	case source.boardTokenCiphertext != "":
		if !h.openBoardToken(&source) {
			return repositorySource{}, db.Member{}, false
		}
		source.Status = "ready"
	case source.relayConnection != nil && source.relayConnection.AuthMode == "fixed":
		source.Status = "ready"
	case source.relayConnection == nil && source.tokenCiphertext != "" && source.base != "":
		source.Status = "ready"
	case source.personalConnection != nil || source.relayConnection != nil && source.relayConnection.AuthMode == "personal":
		if memberID == "" {
			return repositorySource{}, db.Member{}, false
		}
		source.Status = "ready"
	default:
		return repositorySource{}, db.Member{}, false
	}
	return source, db.Member{UserID: userID, WorkspaceID: snap.workspace}, true
}

// RunActivitySnapshots wakes periodically and observes snapshots whose last
// check is over an hour old. The observer only reads the newest commit per
// repository unless it changed, so a large workspace costs one page per
// repository every hour instead of a full sweep on every page open.
func (h *Handler) RunActivitySnapshots(ctx context.Context) {
	ticker := time.NewTicker(2 * time.Minute)
	defer ticker.Stop()
	// Catch up immediately after a restart (and after an identity-version
	// bump) instead of waiting for the first tick. The sweep only picks rows
	// last observed in an earlier hour, so each snapshot refreshes once per
	// hour, shortly after the hour turns, and stamps that whole hour.
	h.sweepActivitySnapshots(ctx)
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			h.sweepActivitySnapshots(ctx)
		}
	}
}

func (h *Handler) sweepActivitySnapshots(ctx context.Context) {
	if h.DB == nil {
		return
	}
	rows, err := h.DB.Query(ctx, `SELECT workspace_id, repository_id, cache_scope, window_kind, since_at, until_at
		FROM repository_activity_snapshots
		WHERE (observed_at < date_trunc('hour', now())
		       AND until_at >= now() - interval '2 days')
		   OR (window_kind = 'history'
		       AND COALESCE((history->>'IdentityVersion')::int, 0) < 1
		       AND jsonb_array_length(COALESCE(history->'Commits', '[]'::jsonb)) > 0)
		ORDER BY observed_at
		LIMIT $1`, activitySnapshotSweepBatch)
	if err != nil {
		return
	}
	var due []activitySnapshot
	for rows.Next() {
		var row activitySnapshot
		if err := rows.Scan(&row.workspace, &row.repository, &row.scope, &row.kind, &row.since, &row.until); err != nil {
			continue
		}
		due = append(due, row)
	}
	rows.Close()
	if len(due) == 0 {
		return
	}
	// One workspace at a time, a few repositories at a time: the relay and the
	// code host see the same bounded fan-out as an interactive read.
	sem := make(chan struct{}, activitySnapshotFanout)
	var group sync.WaitGroup
	for _, snap := range due {
		if ctx.Err() != nil {
			break
		}
		state := h.activitySnapshotState()
		if !state.begin(snap.key()) {
			continue
		}
		group.Add(1)
		snap := snap
		go func() {
			defer group.Done()
			defer state.end(snap.key())
			select {
			case sem <- struct{}{}:
			case <-ctx.Done():
				return
			}
			defer func() { <-sem }()
			observeCtx, cancel := context.WithTimeout(ctx, activitySnapshotObserveTimeout)
			defer cancel()
			h.observeActivitySnapshot(observeCtx, snap)
		}()
	}
	group.Wait()
}
