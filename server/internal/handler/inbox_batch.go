package handler

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/logger"
	"github.com/multica-ai/multica/server/internal/projectaccess"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// maxInboxBatchItems caps one batch request. The inbox renders at most 200
// archived groups and the active list is trimmed near that size, so a larger
// selection is a client bug rather than a real user action.
const maxInboxBatchItems = 200

var validInboxBatchActions = map[string]bool{
	"read":      true,
	"unread":    true,
	"archive":   true,
	"unarchive": true,
	"snooze":    true,
	"unsnooze":  true,
	"delete":    true,
}

type batchInboxRequest struct {
	Action  string   `json:"action"`
	ItemIDs []string `json:"item_ids"`
	Until   string   `json:"until"`
}

// BatchInboxItemResult is what one selected notification changed. Count is the
// number of notification rows the action modified, issue siblings included, so
// repeating the action reports 0.
type BatchInboxItemResult struct {
	ID      string  `json:"id"`
	Count   int64   `json:"count"`
	IssueID *string `json:"issue_id,omitempty"`
}

// BatchInboxFailure is one selected notification the batch could not apply.
// Error is a stable short code the client can map to copy.
type BatchInboxFailure struct {
	ID    string `json:"id"`
	Error string `json:"error"`
}

type batchInboxResponse struct {
	Count  int64                  `json:"count"`
	Items  []BatchInboxItemResult `json:"items"`
	Failed []BatchInboxFailure    `json:"failed"`
}

// BatchInboxItems applies one inbox action to an explicit set of the caller's
// notifications: read, unread, archive, unarchive, snooze, unsnooze or delete.
//
// Each action keeps the semantics of its single-item endpoint — read reads the
// whole issue group, archive/unarchive/snooze/unsnooze are issue-level, delete
// removes the selected view's group and is human-only — and is idempotent:
// a row already in the target state counts 0. Items run independently: one
// that is missing, not the caller's, hidden by project access or cannot take
// the action is reported in Failed and the rest still apply.
func (h *Handler) BatchInboxItems(w http.ResponseWriter, r *http.Request) {
	userID, ok := requireUserID(w, r)
	if !ok {
		return
	}
	workspaceID := h.resolveWorkspaceID(r)
	if workspaceID == "" {
		writeError(w, http.StatusBadRequest, "workspace_id is required")
		return
	}
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace id")
	if !ok {
		return
	}
	if !h.requireInboxOwnerAccess(w, r, userID, wsUUID) {
		return
	}

	var req batchInboxRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if !validInboxBatchActions[req.Action] {
		writeError(w, http.StatusBadRequest, "unsupported inbox batch action")
		return
	}
	if req.Action == "delete" && isMachineCredentialActor(r) {
		writeError(w, http.StatusForbidden, "deleting notifications is only available to human actors")
		return
	}
	if len(req.ItemIDs) == 0 {
		writeError(w, http.StatusBadRequest, "item_ids is required")
		return
	}

	// Deduplicate before the cap so a repeated id never counts twice.
	seen := make(map[pgtype.UUID]struct{}, len(req.ItemIDs))
	ids := make([]pgtype.UUID, 0, len(req.ItemIDs))
	for _, raw := range req.ItemIDs {
		id, err := util.ParseUUID(raw)
		if err != nil {
			writeError(w, http.StatusBadRequest, "item_ids must be valid UUIDs")
			return
		}
		if _, duplicate := seen[id]; duplicate {
			continue
		}
		seen[id] = struct{}{}
		ids = append(ids, id)
	}
	if len(ids) > maxInboxBatchItems {
		writeError(w, http.StatusBadRequest, "item_ids cannot contain more than 200 items")
		return
	}

	var until time.Time
	if req.Action == "snooze" {
		until, ok = parseSnoozeUntilValue(w, req.Until)
		if !ok {
			return
		}
	}

	hidden, ok := h.requestInboxHiddenProjects(w, r, workspaceID)
	if !ok {
		return
	}

	resp := batchInboxResponse{
		Items:  make([]BatchInboxItemResult, 0, len(ids)),
		Failed: make([]BatchInboxFailure, 0),
	}
	// One aggregate event per request keeps a batch from broadcasting once per
	// selected row. The payloads stay compatible with the existing single and
	// batch inbox events; the first applied row names the issue for clients
	// that only need to refresh.
	var firstItemID, firstIssueID pgtype.UUID
	changed := false

	for _, id := range ids {
		item, failure, err := h.batchInboxTarget(r, wsUUID, userID, hidden, id)
		if err != nil {
			slog.Warn("batch inbox load failed", append(logger.RequestAttrs(r), "item_id", uuidToString(id), "error", err)...)
			resp.Failed = append(resp.Failed, BatchInboxFailure{ID: uuidToString(id), Error: "failed"})
			continue
		}
		if failure != "" {
			resp.Failed = append(resp.Failed, BatchInboxFailure{ID: uuidToString(id), Error: failure})
			continue
		}

		count, issueID, failure, err := h.applyBatchInboxAction(r, item, req.Action, until)
		if err != nil {
			slog.Warn("batch inbox write failed", append(logger.RequestAttrs(r), "item_id", uuidToString(id), "action", req.Action, "error", err)...)
			resp.Failed = append(resp.Failed, BatchInboxFailure{ID: uuidToString(id), Error: "failed"})
			continue
		}
		if failure != "" {
			resp.Failed = append(resp.Failed, BatchInboxFailure{ID: uuidToString(id), Error: failure})
			continue
		}

		result := BatchInboxItemResult{ID: uuidToString(item.ID), Count: count}
		if issueID.Valid {
			issue := uuidToString(issueID)
			result.IssueID = &issue
		}
		resp.Items = append(resp.Items, result)
		resp.Count += count
		if count > 0 {
			changed = true
			if !firstItemID.Valid {
				firstItemID = item.ID
				firstIssueID = issueID
			}
		}
	}

	if changed {
		h.publishBatchInboxEvent(r, req.Action, workspaceID, userID, firstItemID, firstIssueID, resp.Count, until)
	}
	logAgentInboxWrite(r, "batch_"+req.Action, "count", resp.Count, "items", len(resp.Items), "failed", len(resp.Failed))

	writeJSON(w, http.StatusOK, resp)
}

// batchInboxTarget loads one selected notification with the same ownership and
// visibility rules as loadInboxItemForUser, without writing a response. A
// failure is a stable code for the caller's Failed list.
func (h *Handler) batchInboxTarget(r *http.Request, wsUUID pgtype.UUID, userID string, hidden projectaccess.Hidden, id pgtype.UUID) (db.InboxItem, string, error) {
	item, err := h.Queries.GetInboxItemInWorkspace(r.Context(), db.GetInboxItemInWorkspaceParams{
		ID:          id,
		WorkspaceID: wsUUID,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return db.InboxItem{}, "not_found", nil
	}
	if err != nil {
		return db.InboxItem{}, "", err
	}
	if item.RecipientType != "member" || uuidToString(item.RecipientID) != userID {
		return db.InboxItem{}, "not_found", nil
	}
	visible, err := h.inboxItemVisibleToRequest(r, hidden, item)
	if err != nil {
		return db.InboxItem{}, "", err
	}
	if !visible {
		return db.InboxItem{}, "not_found", nil
	}
	return item, "", nil
}

// inboxItemVisibleToRequest mirrors requireIssueIDVisible and the guest rule of
// requireProjectVisible for an already-loaded item.
func (h *Handler) inboxItemVisibleToRequest(r *http.Request, hidden projectaccess.Hidden, item db.InboxItem) (bool, error) {
	if item.IssueID.Valid {
		if hidden.Empty() {
			return true, nil
		}
		projectID, err := h.Queries.GetIssueProjectID(r.Context(), item.IssueID)
		if errors.Is(err, pgx.ErrNoRows) {
			return true, nil
		}
		if err != nil {
			return false, err
		}
		return hidden.CanSeeProject(projectID), nil
	}
	// An item without an issue (a doc comment) is outside any project, which a
	// guest cannot see even when it was delivered before the demotion.
	if m, ok := ctxMember(r.Context()); ok && !projectaccess.IsGuestRole(m.Role) {
		return true, nil
	}
	return hidden.CanSeeProject(pgtype.UUID{}), nil
}

// applyBatchInboxAction performs one action with the single-item endpoint's
// semantics. A non-empty failure is a stable code for the caller's Failed list.
func (h *Handler) applyBatchInboxAction(r *http.Request, prev db.InboxItem, action string, until time.Time) (int64, pgtype.UUID, string, error) {
	ctx := r.Context()
	switch action {
	case "read":
		row, err := h.Queries.MarkInboxRead(ctx, prev.ID)
		if err != nil {
			return 0, prev.IssueID, "", err
		}
		return row.SiblingsRead + changedCount(!prev.Read), row.InboxItem.IssueID, "", nil
	case "unread":
		item, err := h.Queries.MarkInboxUnread(ctx, prev.ID)
		if err != nil {
			return 0, prev.IssueID, "", err
		}
		return changedCount(prev.Read), item.IssueID, "", nil
	case "archive":
		item, err := h.Queries.ArchiveInboxItem(ctx, prev.ID)
		if err != nil {
			return 0, prev.IssueID, "", err
		}
		count := changedCount(!prev.Archived)
		if item.IssueID.Valid {
			siblings, _ := h.Queries.ArchiveInboxByIssue(ctx, db.ArchiveInboxByIssueParams{
				WorkspaceID:   item.WorkspaceID,
				RecipientType: item.RecipientType,
				RecipientID:   item.RecipientID,
				IssueID:       item.IssueID,
			})
			count += siblings
		}
		return count, item.IssueID, "", nil
	case "unarchive":
		item, err := h.Queries.UnarchiveInboxItem(ctx, prev.ID)
		if err != nil {
			return 0, prev.IssueID, "", err
		}
		count := changedCount(prev.Archived)
		if item.IssueID.Valid {
			siblings, _ := h.Queries.UnarchiveInboxByIssue(ctx, db.UnarchiveInboxByIssueParams{
				WorkspaceID:   item.WorkspaceID,
				RecipientType: item.RecipientType,
				RecipientID:   item.RecipientID,
				IssueID:       item.IssueID,
			})
			count += siblings
		}
		return count, item.IssueID, "", nil
	case "snooze":
		if !prev.IssueID.Valid {
			return 0, prev.IssueID, "issue_required", nil
		}
		if prev.Archived {
			return 0, prev.IssueID, "archived", nil
		}
		// Already snoozed to this exact time: nothing changes.
		if prev.SnoozedUntil.Valid && prev.SnoozedUntil.Time.UTC().Equal(until.UTC()) {
			return 0, prev.IssueID, "", nil
		}
		rows, err := h.Queries.SnoozeInboxGroup(ctx, db.SnoozeInboxGroupParams{
			ID:           prev.ID,
			SnoozedUntil: pgtype.Timestamptz{Time: until, Valid: true},
		})
		if err != nil {
			return 0, prev.IssueID, "", err
		}
		return int64(len(rows)), prev.IssueID, "", nil
	case "unsnooze":
		if !prev.IssueID.Valid {
			return 0, prev.IssueID, "issue_required", nil
		}
		count, _, err := h.unsnoozeInboxItemInTx(r, prev)
		if err != nil {
			return 0, prev.IssueID, "", err
		}
		return count, prev.IssueID, "", nil
	case "delete":
		count, err := h.Queries.DeleteInboxGroup(ctx, db.DeleteInboxGroupParams{
			ID:          prev.ID,
			WorkspaceID: prev.WorkspaceID,
			RecipientID: prev.RecipientID,
		})
		if err != nil {
			return 0, prev.IssueID, "", err
		}
		return count, prev.IssueID, "", nil
	default:
		return 0, prev.IssueID, "unsupported_action", nil
	}
}

// unsnoozeInboxItemInTx ends the snooze on the item's issue under the same
// advisory lock the single-item endpoint takes, so a concurrent snooze cannot
// interleave. It mirrors UnsnoozeInboxItem without the `read`/`discard` options.
func (h *Handler) unsnoozeInboxItemInTx(r *http.Request, prev db.InboxItem) (int64, int64, error) {
	ctx := r.Context()
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		return 0, 0, err
	}
	defer tx.Rollback(ctx)
	qtx := h.Queries.WithTx(tx)

	if err := qtx.LockInboxIssueSnooze(ctx, db.LockInboxIssueSnoozeParams{
		WorkspaceID: uuidToString(prev.WorkspaceID),
		RecipientID: uuidToString(prev.RecipientID),
		IssueID:     uuidToString(prev.IssueID),
	}); err != nil {
		return 0, 0, err
	}
	count, discarded, err := h.unsnoozeIssueRows(ctx, qtx, prev.WorkspaceID, prev.RecipientType, prev.RecipientID, prev.IssueID, pgtype.UUID{}, unsnoozeInboxRequest{})
	if err != nil {
		return 0, 0, err
	}
	if err := tx.Commit(ctx); err != nil {
		return 0, 0, err
	}
	return count, discarded, nil
}

// publishBatchInboxEvent announces a batch as one event. Read/unread use
// inbox:batch-read and archive uses inbox:batch-archived, whose payloads stay
// the existing recipient_id + count shape. Unarchive, delete, snooze and
// unsnooze reuse their single-item event once; clients treat every inbox event
// as "refresh the inbox".
func (h *Handler) publishBatchInboxEvent(r *http.Request, action, workspaceID, recipientID string, itemID, issueID pgtype.UUID, count int64, until time.Time) {
	actorID := requestUserID(r)
	switch action {
	case "read", "unread":
		h.publish(protocol.EventInboxBatchRead, workspaceID, "member", actorID, map[string]any{
			"recipient_id": recipientID,
			"count":        count,
		})
	case "archive":
		h.publish(protocol.EventInboxBatchArchived, workspaceID, "member", actorID, map[string]any{
			"recipient_id": recipientID,
			"count":        count,
		})
	case "unarchive":
		h.publish(protocol.EventInboxUnarchived, workspaceID, "member", actorID, map[string]any{
			"item_id":      uuidToString(itemID),
			"issue_id":     uuidToPtr(issueID),
			"recipient_id": recipientID,
		})
	case "delete":
		h.publish(protocol.EventInboxDeleted, workspaceID, "member", actorID, map[string]any{
			"item_id":      uuidToString(itemID),
			"recipient_id": recipientID,
			"count":        count,
		})
	case "snooze":
		untilStr := until.UTC().Format(time.RFC3339)
		h.publish(protocol.EventInboxSnoozed, workspaceID, "member", actorID, map[string]any{
			"item_id":       uuidToString(itemID),
			"issue_id":      uuidToPtr(issueID),
			"recipient_id":  recipientID,
			"snoozed_until": untilStr,
		})
		h.publishInboxRefreshForRecipient(r, workspaceID, recipientID)
	case "unsnooze":
		h.publish(protocol.EventInboxUnsnoozed, workspaceID, "member", actorID, map[string]any{
			"item_id":      uuidToString(itemID),
			"issue_id":     uuidToPtr(issueID),
			"recipient_id": recipientID,
		})
		h.publishInboxRefreshForRecipient(r, workspaceID, recipientID)
	}
}
