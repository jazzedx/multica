package taskphase

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// KindMark and KindActivity discriminate the two grains of a timing row so a
// reader never has to guess which one it is holding: "activity" rows partition
// the run's time, while "mark" rows are the one-shot lifecycle boundaries.
const (
	KindMark     = "mark"
	KindActivity = "activity"
)

// TimingPayload is one measured phase of a run's wall time, as the daemon
// reports it.
type TimingPayload struct {
	Phase          string `json:"phase"`
	PhaseElapsedMs int64  `json:"phase_elapsed_ms"`
	TotalElapsedMs int64  `json:"total_elapsed_ms"`
}

// UsagePayload is one (phase, provider, model) token delta.
type UsagePayload struct {
	Phase            string `json:"phase"`
	Provider         string `json:"provider"`
	Model            string `json:"model"`
	InputTokens      int64  `json:"input_tokens"`
	OutputTokens     int64  `json:"output_tokens"`
	CacheReadTokens  int64  `json:"cache_read_tokens"`
	CacheWriteTokens int64  `json:"cache_write_tokens"`
	CostUSDTicks     int64  `json:"cost_usd_ticks"`
}

// Report is a finished run's measured phase breakdown as it arrives on the
// wire.
type Report struct {
	Marks   []TimingPayload `json:"marks"`
	Timings []TimingPayload `json:"timings"`
	Usage   []UsagePayload  `json:"usage"`
}

// TimingData is one measured phase of a run's wall time, as the read API
// returns it.
type TimingData struct {
	Kind           string `json:"kind"`
	Phase          string `json:"phase"`
	PhaseElapsedMs int64  `json:"phase_elapsed_ms"`
	TotalElapsedMs int64  `json:"total_elapsed_ms"`
}

// UsageData is one (phase, provider, model) slice of a run's token consumption.
// CostUsdTicks is nil when the provider reported no price for this phase, which
// keeps "unpriced" distinct from "free".
type UsageData struct {
	Phase            string `json:"phase"`
	Provider         string `json:"provider,omitempty"`
	Model            string `json:"model"`
	InputTokens      int64  `json:"input_tokens"`
	OutputTokens     int64  `json:"output_tokens"`
	CacheReadTokens  int64  `json:"cache_read_tokens"`
	CacheWriteTokens int64  `json:"cache_write_tokens"`
	CostUsdTicks     *int64 `json:"cost_usd_ticks,omitempty"`
}

// Store writes and reads phase rows. It holds only the query handle, so an
// upstream handler can construct it from its own `Queries` without this package
// importing the handler.
type Store struct {
	Queries *db.Queries
}

// TaskRef is the authorized task a report belongs to, already resolved by the
// caller's access check.
type TaskRef struct {
	ID          pgtype.UUID
	WorkspaceID pgtype.UUID
	IssueID     pgtype.UUID
	RuntimeID   pgtype.UUID
}

// RuntimeProvider resolves the provider to stamp on a usage row that reported
// none. It is injected so this package never reaches into handler internals.
type RuntimeProvider func(ctx context.Context, runtimeID pgtype.UUID) string

// DecodeReport reads a report body. An empty body is a valid report: a run that
// measured nothing must be able to say so without the server treating it as a
// bad request.
func DecodeReport(r *http.Request) (Report, error) {
	var report Report
	if err := json.NewDecoder(r.Body).Decode(&report); err != nil {
		return Report{}, err
	}
	return report, nil
}

// Write stores a finished run's measured phase breakdown.
//
// Every row is a daemon measurement; nothing here is derived or estimated, and
// a run that reported nothing stores nothing — which is what lets the read side
// answer "not reported" rather than fabricating an empty breakdown.
//
// The rows are upserted per (task, kind, phase) and (task, phase, provider,
// model), so a retried terminal report replaces its previous figures instead of
// adding to them. Phase names are NOT validated against a known set: a newer
// daemon's phase is real measurement, and rejecting it would silently shrink
// the reported run time.
func (s Store) Write(ctx context.Context, task TaskRef, report Report, runtimeProvider RuntimeProvider) {
	// A phase whose name is blank carries no information; skipping it keeps a
	// malformed row from becoming an unlabelled measurement.
	writeTiming := func(kind string, entries []TimingPayload) {
		for _, entry := range entries {
			if entry.Phase == "" {
				continue
			}
			if err := s.Queries.UpsertTaskPhaseTiming(ctx, db.UpsertTaskPhaseTimingParams{
				TaskID:         task.ID,
				WorkspaceID:    task.WorkspaceID,
				IssueID:        task.IssueID,
				Kind:           kind,
				Phase:          entry.Phase,
				PhaseElapsedMs: entry.PhaseElapsedMs,
				TotalElapsedMs: entry.TotalElapsedMs,
			}); err != nil {
				slog.Warn("upsert task phase timing failed",
					"task_id", util.UUIDToString(task.ID), "kind", kind, "phase", entry.Phase, "error", err)
			}
		}
	}
	writeTiming(KindMark, report.Marks)
	writeTiming(KindActivity, report.Timings)

	for _, entry := range report.Usage {
		if entry.Phase == "" {
			continue
		}
		// Provider is lowercased on write for the same reason task_usage does it:
		// client-side pricing lookups must tolerate case drift. An empty provider
		// is stamped from the task's runtime so a generic model id still prices.
		provider := resolveProvider(ctx, entry.Provider, task.RuntimeID, runtimeProvider)
		if err := s.Queries.UpsertTaskPhaseUsage(ctx, db.UpsertTaskPhaseUsageParams{
			TaskID:           task.ID,
			WorkspaceID:      task.WorkspaceID,
			IssueID:          task.IssueID,
			Phase:            entry.Phase,
			Provider:         provider,
			Model:            entry.Model,
			InputTokens:      entry.InputTokens,
			OutputTokens:     entry.OutputTokens,
			CacheReadTokens:  entry.CacheReadTokens,
			CacheWriteTokens: entry.CacheWriteTokens,
			CostUsdTicks:     authoritativeCostTicks(entry.CostUSDTicks),
		}); err != nil {
			slog.Warn("upsert task phase usage failed",
				"task_id", util.UUIDToString(task.ID), "phase", entry.Phase, "model", entry.Model, "error", err)
		}
	}
}

// RunPhases is one run's measured breakdown. A zero value means the run
// reported nothing, which the caller must render as "not reported" rather than
// as an empty breakdown.
type RunPhases struct {
	Timings []TimingData
	Marks   []TimingData
	Usage   []UsageData
}

// Load reads the phase breakdown for exactly the runs a response is about,
// keyed by canonical task id. Only called with task ids selected through an
// authorized scope, so it cannot widen access.
func (s Store) Load(ctx context.Context, taskIDs []pgtype.UUID) (map[string]RunPhases, error) {
	if len(taskIDs) == 0 {
		return nil, nil
	}
	timingRows, err := s.Queries.ListTaskPhaseTimingByTaskIDs(ctx, taskIDs)
	if err != nil {
		return nil, err
	}
	usageRows, err := s.Queries.ListTaskPhaseUsageByTaskIDs(ctx, taskIDs)
	if err != nil {
		return nil, err
	}
	byTask := make(map[string]*RunPhases, len(taskIDs))
	run := func(id string) *RunPhases {
		phases, ok := byTask[id]
		if !ok {
			phases = &RunPhases{}
			byTask[id] = phases
		}
		return phases
	}
	for _, row := range timingRows {
		entry := TimingData{
			Kind:           row.Kind,
			Phase:          row.Phase,
			PhaseElapsedMs: row.PhaseElapsedMs,
			TotalElapsedMs: row.TotalElapsedMs,
		}
		phases := run(util.UUIDToString(row.TaskID))
		if row.Kind == KindMark {
			phases.Marks = append(phases.Marks, entry)
			continue
		}
		phases.Timings = append(phases.Timings, entry)
	}
	for _, row := range usageRows {
		var cost *int64
		if row.CostUsdTicks.Valid {
			value := row.CostUsdTicks.Int64
			cost = &value
		}
		phases := run(util.UUIDToString(row.TaskID))
		phases.Usage = append(phases.Usage, UsageData{
			Phase:            row.Phase,
			Provider:         row.Provider,
			Model:            row.Model,
			InputTokens:      row.InputTokens,
			OutputTokens:     row.OutputTokens,
			CacheReadTokens:  row.CacheReadTokens,
			CacheWriteTokens: row.CacheWriteTokens,
			CostUsdTicks:     cost,
		})
	}
	loaded := make(map[string]RunPhases, len(byTask))
	for id, phases := range byTask {
		loaded[id] = *phases
	}
	return loaded, nil
}

// normalizeProvider canonicalizes a provider string for storage: trimmed and
// lowercased so client-side pricing lookups tolerate case drift. Returns "" for
// a blank input.
func normalizeProvider(s string) string {
	return strings.ToLower(strings.TrimSpace(s))
}

// resolveProvider canonicalizes the provider a usage row carries, falling back
// to the task's runtime when it reported none. A nil RuntimeProvider resolves to
// nothing rather than panicking, so a caller that does not wire one still stores
// the row.
func resolveProvider(ctx context.Context, reported string, runtimeID pgtype.UUID, runtimeProvider RuntimeProvider) string {
	if provider := normalizeProvider(reported); provider != "" {
		return provider
	}
	if runtimeProvider == nil {
		return ""
	}
	return normalizeProvider(runtimeProvider(ctx, runtimeID))
}

// authoritativeCostTicks keeps "unpriced" distinct from "free": a provider that
// reported no price leaves the column NULL.
func authoritativeCostTicks(ticks int64) pgtype.Int8 {
	if ticks <= 0 {
		return pgtype.Int8{}
	}
	return pgtype.Int8{Int64: ticks, Valid: true}
}
