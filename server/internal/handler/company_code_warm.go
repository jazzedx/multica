package handler

import (
	"context"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/repoactivity"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Company overview code volume (new/deleted lines, per workspace and per
// member) is computed from repository_activity_history, which is only written
// when a repository activity or workload read succeeds. A workspace whose
// repositories are large or slow would otherwise show zero until someone opens
// its code activity page. Opening the company overview starts one bounded
// background sweep per workspace and window; the archive is reused on the next
// read, so the sweep costs roughly one page per repository once warm.
const (
	companyCodeWarmCooldown = 10 * time.Minute
	companyCodeWarmBudget   = 2 * time.Minute
	companyCodeWarmFanout   = 4
)

type companyCodeWarmState struct {
	mu      sync.Mutex
	started map[string]time.Time
}

func (s *companyCodeWarmState) begin(key string, now time.Time) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.started == nil {
		s.started = map[string]time.Time{}
	}
	if last, ok := s.started[key]; ok && now.Sub(last) < companyCodeWarmCooldown {
		return false
	}
	s.started[key] = now
	return true
}

func (h *Handler) companyCodeWarmState() *companyCodeWarmState {
	gitlabProjectIDCacheInit.Lock()
	defer gitlabProjectIDCacheInit.Unlock()
	if h.companyCodeWarm == nil {
		h.companyCodeWarm = &companyCodeWarmState{}
	}
	return h.companyCodeWarm
}

// triggerCompanyCodeWarm starts a background archive fill for one workspace.
// Only sources holding the workspace's own board token are swept: they need no
// member binding, and the caller's request never waits on the code host.
func (h *Handler) triggerCompanyCodeWarm(wsID pgtype.UUID, since, until time.Time) {
	if h.DB == nil || h.RelaySessions == nil {
		return
	}
	key := uuidToString(wsID) + "|" + since.UTC().Format(time.RFC3339)
	if !h.companyCodeWarmState().begin(key, time.Now()) {
		return
	}
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), companyCodeWarmBudget)
		defer cancel()
		h.warmWorkspaceCode(ctx, wsID, since, until)
	}()
}

func (h *Handler) warmWorkspaceCode(ctx context.Context, wsID pgtype.UUID, since, until time.Time) {
	sources, err := h.workspaceActivitySources(ctx, wsID)
	if err != nil || len(sources) == 0 {
		return
	}
	var userID pgtype.UUID
	err = h.DB.QueryRow(ctx, `SELECT user_id FROM member WHERE workspace_id=$1
		ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, created_at LIMIT 1`, wsID).Scan(&userID)
	if err != nil || !userID.Valid {
		return
	}
	member := db.Member{UserID: userID, WorkspaceID: wsID}
	codeSince, codeUntil := workloadCodeWindow(since, until)
	window := activityQuery{since: codeSince, until: codeUntil, page: 1, size: 100}
	sem := make(chan struct{}, companyCodeWarmFanout)
	var group sync.WaitGroup
	for i := range sources {
		source := sources[i]
		if source.Provider == "ssh" || source.relayConnection == nil || !h.openBoardToken(&source) || source.boardToken == "" {
			continue
		}
		source.relayMember = userID.String()
		source.relayError = nil
		source.Status = "ready"
		group.Add(1)
		go func() {
			defer group.Done()
			select {
			case sem <- struct{}{}:
			case <-ctx.Done():
				return
			}
			defer func() { <-sem }()
			client, done, err := h.activityClient(ctx, source)
			if err != nil {
				return
			}
			defer done()
			client.Stats = activityStatsStore{h: h, repoID: source.ID}
			client.Archive = activityArchive{db: h.DB, ws: wsID, member: userID, repo: source.ID}
			_, _ = h.cachedActivity(ctx, wsID, member, client.CacheID(source.ID), window, "workload", func() (repoactivity.History, error) {
				return client.History(ctx, window.since, window.until)
			})
		}()
	}
	group.Wait()
}
