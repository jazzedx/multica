// Package runrecovery binds dispatch requests to existing task and wakeup
// transactions. It never grants access, bypasses admission, or starts a task.
package runrecovery

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

var ErrConflict = errors.New("dispatch request does not match the recorded intent")
var ErrInvalid = errors.New("invalid dispatch key or unsupported intent")

type keyType int

const (
	rerunKey keyType = iota
	planKey
)

type request struct {
	key           string
	fresh         bool
	confirm       string
	authorization pgtype.Text
	replay        bool
}

func digest(fields ...any) string {
	data, err := json.Marshal(fields)
	if err != nil {
		panic(err)
	} // Only primitive server-owned fields.
	hash := sha256.Sum256(data)
	return hex.EncodeToString(hash[:])
}

func id(u pgtype.UUID) string {
	if u.Valid {
		return util.UUIDToString(u)
	}
	return ""
}

func RequestID(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return ""
	}
	if u, err := util.ParseUUID(value); err == nil && u.Valid {
		return id(u)
	}
	// Legacy idempotency keys may contain slashes or other sensitive text.
	return "key." + digest(value)
}
func Location(issueID pgtype.UUID, key string) string {
	return "/api/issues/" + id(issueID) + "/dispatch-receipts/" + url.PathEscape(RequestID(key))
}

func WithRerun(ctx context.Context, key string, fresh bool) context.Context {
	if key = RequestID(key); key == "" {
		return ctx
	}
	return context.WithValue(ctx, rerunKey, &request{key: key, fresh: fresh})
}
func HasRequest(ctx context.Context) bool { return ctx.Value(rerunKey) != nil }
func Replayed(ctx context.Context) bool {
	req, ok := ctx.Value(rerunKey).(*request)
	return ok && req.replay
}

func PrepareRerun(w http.ResponseWriter, r *http.Request, issue db.Issue, fresh bool) (*http.Request, bool) {
	raw := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if len(raw) > 255 {
		http.Error(w, "Idempotency-Key is too long", http.StatusBadRequest)
		return r, false
	}
	if raw != "" {
		r = r.WithContext(WithRerun(r.Context(), raw, fresh))
		req := r.Context().Value(rerunKey).(*request)
		req.confirm = strings.TrimSpace(r.Header.Get("Confirm-Dispatch-Alternative"))
	}
	return r, true
}

func rerunParams(req *request, issue db.Issue, source, agent, actor pgtype.UUID) db.BindDispatchReceiptParams {
	d := digest("rerun", issue.WorkspaceID, issue.ID, source, agent, actor, req.fresh, req.key, req.confirm)
	return db.BindDispatchReceiptParams{WorkspaceID: issue.WorkspaceID, RequestID: req.key, IssueID: issue.ID,
		SourceRunID: source, TargetAgentID: agent, Purpose: "rerun", Generation: 1, StepKey: req.key, IntentKey: d, RequestDigest: d, ConfigRef: req.authorization}
}

// Recheck after the caller's existing source, role and invocation checks. A
// duplicate must return before clearing a pending slot or emitting activity.
func LookupRerun(ctx context.Context, q *db.Queries, issue db.Issue, source, agent, actor pgtype.UUID) (*db.AgentTaskQueue, error) {
	req, ok := ctx.Value(rerunKey).(*request)
	if !ok {
		return nil, nil
	}
	params := rerunParams(req, issue, source, agent, actor)
	receipt, err := q.GetDispatchReceipt(ctx, db.GetDispatchReceiptParams{WorkspaceID: issue.WorkspaceID, RequestID: req.key})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if receipt.RequestDigest != params.RequestDigest || !receipt.ActualRunID.Valid {
		return nil, ErrConflict
	}
	task, err := q.GetAgentTaskInWorkspace(ctx, db.GetAgentTaskInWorkspaceParams{WorkspaceID: issue.WorkspaceID, ID: receipt.ActualRunID})
	if err != nil || task.AgentID != agent || task.IssueID != issue.ID {
		return nil, ErrConflict
	}
	req.replay = true
	return &task, nil
}

// BindRerun runs after the normal task insert (and its agent / ownership
// locks), before commit. A conflicting insert rolls the new task back.
func BindRerun(ctx context.Context, q *db.Queries, task db.AgentTaskQueue) error {
	req, ok := ctx.Value(rerunKey).(*request)
	if !ok {
		return nil
	}
	issue, err := q.GetIssue(ctx, task.IssueID)
	if err != nil {
		return err
	}
	params := rerunParams(req, issue, task.RerunOfTaskID, task.AgentID, task.OriginatorUserID)
	params.ActualRunID = task.ID
	n, err := q.BindDispatchReceipt(ctx, params)
	if err != nil {
		return err
	}
	if n == 0 {
		return ErrConflict
	}
	return nil
}

func WithPlan(ctx context.Context, h http.Header) context.Context {
	if key := strings.TrimSpace(h.Get("Dispatch-Intent")); key != "" {
		return context.WithValue(ctx, planKey, key)
	}
	return ctx
}
func ruleKey(w db.IssueWakeup) string { return fmt.Sprintf("rule.%s.%d", id(w.ID), w.Revision) }
func ruleRef(ctx context.Context, q *db.Queries, w db.IssueWakeup) (string, error) {
	if w.Mode != "once" {
		return "", nil
	}
	row, err := q.GetDispatchReceipt(ctx, db.GetDispatchReceiptParams{WorkspaceID: w.WorkspaceID, RequestID: ruleKey(w)})
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	if row.IssueID != w.IssueID || row.TargetAgentID != w.AgentID || row.SourceRunID != w.SourceTaskID || row.Generation != w.Revision {
		return "", ErrConflict
	}
	return row.StepKey, nil
}

// A scheduler can register its callback and fallback timer under one
// preallocated intent. No identity is inferred from text, title or timing.
// Repeating rules deliberately cannot opt into a single-use generation.
func RegisterPlan(ctx context.Context, q *db.Queries, w db.IssueWakeup) error {
	key, ok := ctx.Value(planKey).(string)
	if !ok {
		return nil
	}
	if _, err := util.ParseUUID(key); err != nil || !w.SourceTaskID.Valid || w.Mode != "once" {
		return ErrInvalid
	}
	src, err := q.GetAgentTaskInWorkspace(ctx, db.GetAgentTaskInWorkspaceParams{WorkspaceID: w.WorkspaceID, ID: w.SourceTaskID})
	if err != nil || src.IssueID != w.IssueID {
		return ErrInvalid
	}
	step := RequestID(key)
	intent := digest("wakeup", w.WorkspaceID, w.IssueID, w.SourceTaskID, w.AgentID, w.CreatedBy, w.Revision, step)
	checksum := digest(intent, w.Instruction, w.ParentCommentID)
	params := db.BindDispatchReceiptParams{WorkspaceID: w.WorkspaceID, RequestID: step, IssueID: w.IssueID,
		SourceRunID: w.SourceTaskID, TargetAgentID: w.AgentID, Purpose: "wakeup", Generation: w.Revision, StepKey: step, IntentKey: intent, RequestDigest: checksum}
	n, err := q.BindDispatchReceipt(ctx, params)
	if err != nil {
		return err
	}
	if n == 0 {
		row, err := q.GetDispatchReceipt(ctx, db.GetDispatchReceiptParams{WorkspaceID: w.WorkspaceID, RequestID: step})
		if err != nil || row.RequestDigest != checksum {
			return ErrConflict
		}
	}
	params.RequestID = ruleKey(w)
	params.IntentKey = digest(intent, w.ID)
	params.Purpose = "rule"
	n, err = q.BindDispatchReceipt(ctx, params)
	if err != nil {
		return err
	}
	if n == 0 {
		return ErrConflict
	}
	return nil
}
func IndependentRule(ctx context.Context, q *db.Queries, w db.IssueWakeup) (bool, error) {
	step, err := ruleRef(ctx, q, w)
	return step == "", err
}

func ReserveManual(ctx context.Context, q *db.Queries, w db.IssueWakeup, member pgtype.UUID, key string, receipt db.IssueWakeupReceipt) (bool, error) {
	if key == "" {
		return false, nil
	}
	step, err := ruleRef(ctx, q, w)
	if err != nil {
		return false, err
	}
	requestID := RequestID(key)
	if step == "" {
		step = ruleKey(w)
	}
	hash := digest("trigger", w.WorkspaceID, w.IssueID, w.SourceTaskID, w.AgentID, w.ID, w.Revision, member, requestID)
	if requestID == step {
		// The same plan is already registered. Avoid creating two owners.
		return false, nil
	}
	p := db.BindDispatchReceiptParams{WorkspaceID: w.WorkspaceID, RequestID: requestID, IssueID: w.IssueID,
		SourceRunID: w.SourceTaskID, TargetAgentID: w.AgentID, Purpose: "wakeup", Generation: w.Revision, StepKey: step,
		IntentKey: hash, RequestDigest: hash, EventID: receipt.ID, ActualRunID: receipt.TaskID}
	if w.Mode == "once" && w.LastTaskID.Valid {
		p.ActualRunID = w.LastTaskID
	}
	n, err := q.BindDispatchReceipt(ctx, p)
	if err != nil {
		return false, err
	}
	if n != 0 {
		return false, nil
	}
	old, err := q.GetDispatchReceipt(ctx, db.GetDispatchReceiptParams{WorkspaceID: w.WorkspaceID, RequestID: requestID})
	if err != nil || old.RequestDigest != hash {
		return false, ErrConflict
	}
	// A redelivery beyond event retention must not recreate the event.
	return old.ActualRunID.Valid || old.EventID != receipt.ID, nil
}

// Across callback, deadline and manual inputs, hold one canonical receipt
// until the task, evidence and original event are all committed.
func Occupied(ctx context.Context, tx pgx.Tx, q *db.Queries, w db.IssueWakeup, ids []pgtype.UUID) (bool, error) {
	key, err := ruleRef(ctx, q, w)
	if err != nil || key == "" {
		return false, err
	}
	var task pgtype.UUID
	err = tx.QueryRow(ctx, "SELECT actual_run_id FROM run_dispatch_receipt WHERE workspace_id=$1 AND issue_id=$2 AND request_id=$3 AND purpose='wakeup' FOR UPDATE", w.WorkspaceID, w.IssueID, key).Scan(&task)
	if err != nil || !task.Valid {
		return false, err
	}
	if err = q.ConsumeWakeupReceipts(ctx, db.ConsumeWakeupReceiptsParams{Ids: ids, TaskID: task}); err != nil {
		return false, err
	}
	if err = q.AdvanceIssueWakeup(ctx, db.AdvanceIssueWakeupParams{ID: w.ID, Enabled: false, LastTaskID: task}); err != nil {
		return false, err
	}
	return true, BindWakeup(ctx, tx, q, w, ids, task)
}

func BindWakeup(ctx context.Context, tx pgx.Tx, q *db.Queries, w db.IssueWakeup, ids []pgtype.UUID, task pgtype.UUID) error {
	key, err := ruleRef(ctx, q, w)
	if err != nil {
		return err
	}
	if key != "" {
		tag, err := tx.Exec(ctx, `UPDATE run_dispatch_receipt SET actual_run_id=$4,updated_at=now()
   WHERE workspace_id=$1 AND issue_id=$2 AND step_key=$3 AND purpose='wakeup' AND (actual_run_id IS NULL OR actual_run_id=$4)`, w.WorkspaceID, w.IssueID, key, task)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return ErrConflict
		}
	}
	_, err = tx.Exec(ctx, `UPDATE run_dispatch_receipt SET actual_run_id=$4,updated_at=now()
 WHERE workspace_id=$1 AND issue_id=$2 AND event_id=ANY($3::uuid[]) AND actual_run_id IS NULL`, w.WorkspaceID, w.IssueID, ids, task)
	return err
}
