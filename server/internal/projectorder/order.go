// Package projectorder implements the project-scoped task order shared by the
// workspace project tree and the delivery board drill-down: pinned tasks first
// (the first pin on top, then the others from the newest pin to the oldest),
// then tasks without a manual position by most recently updated, then tasks in
// their manual order.
//
// A move ranks every unpinned task the project has at that moment, so a task
// without a rank is one that joined the project's unpinned block later: created
// or moved in after the last move, or pinned at that time and unpinned since. Those
// go above the manual order; below it they would be out of sight in a list that
// shows only its first rows. The next move ranks them where they stand.
package projectorder

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/util"
)

var (
	// ErrNotInProject means the issue does not exist in the project.
	ErrNotInProject = errors.New("issue not in project")
	// ErrAnchorConflict means the anchor the caller asked to be placed against
	// is gone, belongs to another project, or is the moving issue itself.
	ErrAnchorConflict = errors.New("order_conflict")
	// ErrPinnedIssue means the caller tried to drag a pinned issue. The order
	// of pinned issues follows from when they were pinned and cannot be changed
	// by hand.
	ErrPinnedIssue = errors.New("pinned issue cannot be moved")
)

// JoinSQL joins a project's order rows to the issue query. Both the issue
// list and the table rows query alias the issue table as `i`.
const JoinSQL = `LEFT JOIN project_issue_order pio ON pio.issue_id = i.id AND pio.project_id = i.project_id`

// OrderBySQL orders issues by the project order. It relies on JoinSQL.
const OrderBySQL = `(pio.pinned_rank IS NULL) ASC, pio.pinned_rank ASC NULLS LAST, (pio.manual_rank IS NULL) DESC, pio.manual_rank ASC NULLS LAST, i.updated_at DESC, i.id ASC`

// SortKeySQL is the same order as OrderBySQL folded into one ascending text
// key, for the issue table rows query whose keyset pagination needs a single
// comparable sort value. Pad the numbers so lexicographic order matches
// numeric order; invert the timestamp so a newer issue sorts first.
func SortKeySQL() string {
	return `(CASE WHEN pio.pinned_rank IS NULL THEN '1' ELSE '0' || lpad(pio.pinned_rank::text, 9, '0') END ||
CASE WHEN pio.manual_rank IS NULL THEN '0' ELSE '1' || lpad(pio.manual_rank::text, 15, '0') END ||
lpad((9999999999999999 - (extract(epoch FROM i.updated_at) * 1000000)::bigint)::text, 16, '0'))`
}

// manualStep is the gap between adjacent manual positions. Rebalancing is
// implicit: every move rewrites the project's unpinned positions with this
// step, so there is no midpoint to run out of.
const manualStep = 1024

// Entry is one project issue's position in the project order.
type Entry struct {
	IssueID    pgtype.UUID
	PinnedRank *int32
	ManualRank *int64
}

// Pinned reports whether the entry is pinned.
func (e Entry) Pinned() bool { return e.PinnedRank != nil }

const projectLockNamespace = 8155

// lockProject serialises order writes per project for the rest of the
// transaction.
func lockProject(ctx context.Context, tx pgx.Tx, projectID pgtype.UUID) error {
	if _, err := tx.Exec(ctx,
		`SELECT pg_advisory_xact_lock(hashtextextended($1, $2))`,
		"project_issue_order:"+util.UUIDToString(projectID), projectLockNamespace,
	); err != nil {
		return fmt.Errorf("lock project order: %w", err)
	}
	return nil
}

func assertIssueInProject(ctx context.Context, tx pgx.Tx, workspaceID, projectID, issueID pgtype.UUID) error {
	var exists bool
	if err := tx.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM issue
			WHERE id = $1 AND project_id = $2 AND workspace_id = $3
		)`, issueID, projectID, workspaceID).Scan(&exists); err != nil {
		return fmt.Errorf("check issue in project: %w", err)
	}
	if !exists {
		return ErrNotInProject
	}
	return nil
}

// List returns every issue of the project in project order.
func List(ctx context.Context, tx pgx.Tx, workspaceID, projectID pgtype.UUID) ([]Entry, error) {
	rows, err := tx.Query(ctx, `
		SELECT i.id, pio.pinned_rank, pio.manual_rank
		FROM issue i
		`+JoinSQL+`
		WHERE i.workspace_id = $1 AND i.project_id = $2
		ORDER BY `+OrderBySQL, workspaceID, projectID)
	if err != nil {
		return nil, fmt.Errorf("list project order: %w", err)
	}
	defer rows.Close()
	var entries []Entry
	for rows.Next() {
		var e Entry
		if err := rows.Scan(&e.IssueID, &e.PinnedRank, &e.ManualRank); err != nil {
			return nil, fmt.Errorf("scan project order: %w", err)
		}
		entries = append(entries, e)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("project order rows: %w", err)
	}
	return entries, nil
}

// Pin pins the issue inside the project's pinned block and returns its pinned
// rank. The first pinned issue takes rank 1; a later pin takes rank 2 and
// pushes the pins that already sat at rank 2 or lower down by one, so the
// newest pin always sits right after the first one. Pinning an already pinned
// issue is a no-op that returns the rank it already holds and changed = false.
func Pin(ctx context.Context, tx pgx.Tx, workspaceID, projectID, issueID pgtype.UUID, now time.Time) (rank int32, changed bool, err error) {
	if err := lockProject(ctx, tx, projectID); err != nil {
		return 0, false, err
	}
	if err := assertIssueInProject(ctx, tx, workspaceID, projectID, issueID); err != nil {
		return 0, false, err
	}
	var pinnedRank pgtype.Int4
	err = tx.QueryRow(ctx, `
		SELECT pinned_rank FROM project_issue_order
		WHERE project_id = $1 AND issue_id = $2
		FOR UPDATE`, projectID, issueID).Scan(&pinnedRank)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return 0, false, fmt.Errorf("read pinned rank: %w", err)
	}
	if pinnedRank.Valid {
		return pinnedRank.Int32, false, nil
	}
	var pinnedCount int
	if err := tx.QueryRow(ctx, `
		SELECT COUNT(*) FROM project_issue_order
		WHERE project_id = $1 AND pinned_rank IS NOT NULL`, projectID).Scan(&pinnedCount); err != nil {
		return 0, false, fmt.Errorf("count pinned issues: %w", err)
	}
	next := int32(1)
	if pinnedCount > 0 {
		next = 2
		if _, err := tx.Exec(ctx, `
			UPDATE project_issue_order
			SET pinned_rank = pinned_rank + 1, updated_at = now()
			WHERE project_id = $1 AND pinned_rank IS NOT NULL AND pinned_rank >= $2`,
			projectID, next); err != nil {
			return 0, false, fmt.Errorf("shift pinned ranks: %w", err)
		}
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO project_issue_order (workspace_id, project_id, issue_id, pinned_rank, pinned_at)
		VALUES ($1, $2, $3, $4, $5)
		ON CONFLICT (project_id, issue_id) DO UPDATE SET
			pinned_rank = EXCLUDED.pinned_rank,
			pinned_at = EXCLUDED.pinned_at,
			updated_at = now()`,
		workspaceID, projectID, issueID, next, now); err != nil {
		return 0, false, fmt.Errorf("pin issue: %w", err)
	}
	return next, true, nil
}

// Unpin clears the issue's pinned rank. A manual position it had before the pin
// is kept, so it returns there; an issue that never had one joins the unranked
// tasks above the manual order. It reports whether the issue was pinned.
func Unpin(ctx context.Context, tx pgx.Tx, projectID, issueID pgtype.UUID) (changed bool, err error) {
	if err := lockProject(ctx, tx, projectID); err != nil {
		return false, err
	}
	tag, err := tx.Exec(ctx, `
		UPDATE project_issue_order
		SET pinned_rank = NULL, pinned_at = NULL, updated_at = now()
		WHERE project_id = $1 AND issue_id = $2 AND pinned_rank IS NOT NULL`,
		projectID, issueID)
	if err != nil {
		return false, fmt.Errorf("unpin issue: %w", err)
	}
	return tag.RowsAffected() > 0, nil
}

// Move places a non-pinned issue before or after the anchor issue inside the
// project's unpinned block and returns its new manual rank. Exactly one of
// before/after is expected; the anchor must be an unpinned issue of the same
// project. A move to the place the issue already holds still ranks the block,
// but reports changed = false: every list shows the same order as before.
func Move(ctx context.Context, tx pgx.Tx, workspaceID, projectID, issueID pgtype.UUID, before, after *pgtype.UUID) (rank int64, changed bool, err error) {
	if (before == nil) == (after == nil) {
		return 0, false, ErrAnchorConflict
	}
	if err := lockProject(ctx, tx, projectID); err != nil {
		return 0, false, err
	}
	if err := assertIssueInProject(ctx, tx, workspaceID, projectID, issueID); err != nil {
		return 0, false, err
	}
	entries, err := List(ctx, tx, workspaceID, projectID)
	if err != nil {
		return 0, false, err
	}
	activeIndex := -1
	for i, e := range entries {
		if e.IssueID == issueID {
			activeIndex = i
			break
		}
	}
	if activeIndex < 0 {
		return 0, false, ErrNotInProject
	}
	if entries[activeIndex].Pinned() {
		return 0, false, ErrPinnedIssue
	}

	var anchorID pgtype.UUID
	if before != nil {
		anchorID = *before
	} else if after != nil {
		anchorID = *after
	}
	if anchorID == issueID {
		return 0, false, ErrAnchorConflict
	}
	anchorIndex := -1
	for i, e := range entries {
		if e.IssueID == anchorID {
			anchorIndex = i
			break
		}
	}
	if anchorIndex < 0 || entries[anchorIndex].Pinned() {
		return 0, false, ErrAnchorConflict
	}

	// Unpinned tasks in their current order, active removed, then inserted
	// relative to the anchor.
	unpinned := make([]pgtype.UUID, 0, len(entries))
	for _, e := range entries {
		if e.Pinned() || e.IssueID == issueID {
			continue
		}
		unpinned = append(unpinned, e.IssueID)
	}
	insertAt := -1
	for i, id := range unpinned {
		if id == anchorID {
			insertAt = i
			if after != nil {
				insertAt = i + 1
			}
			break
		}
	}
	if insertAt < 0 {
		return 0, false, ErrAnchorConflict
	}
	reordered := make([]pgtype.UUID, 0, len(unpinned)+1)
	reordered = append(reordered, unpinned[:insertAt]...)
	reordered = append(reordered, issueID)
	reordered = append(reordered, unpinned[insertAt:]...)

	var activeRank int64
	ranks := make([]int64, len(reordered))
	for i, id := range reordered {
		ranks[i] = int64((i + 1) * manualStep)
		if id == issueID {
			activeRank = ranks[i]
		}
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO project_issue_order (workspace_id, project_id, issue_id, manual_rank)
		SELECT $1, $2, ranked.issue_id, ranked.manual_rank
		FROM unnest($3::uuid[], $4::bigint[]) AS ranked(issue_id, manual_rank)
		ON CONFLICT (project_id, issue_id) DO UPDATE SET
			manual_rank = EXCLUDED.manual_rank,
			updated_at = now()`,
		workspaceID, projectID, reordered, ranks); err != nil {
		return 0, false, fmt.Errorf("write manual ranks: %w", err)
	}
	position := 0
	for _, e := range entries {
		if e.Pinned() {
			continue
		}
		if e.IssueID != reordered[position] {
			changed = true
			break
		}
		position++
	}
	return activeRank, changed, nil
}
