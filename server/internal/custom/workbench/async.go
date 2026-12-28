package workbench

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/requirementmgmt"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
	"github.com/multica-ai/multica/server/pkg/protocol"
	"github.com/multica-ai/multica/server/pkg/taskfailure"
)

// pendingReply is the 200 response for a submitted assistant request whose
// agent run is still queued or running. It keeps the existing available=false
// shape for old clients while new clients read pending/requestId and poll.
type pendingReply struct {
	Available bool   `json:"available"`
	Pending   bool   `json:"pending"`
	RequestID string `json:"requestId"`
	Status    string `json:"status,omitempty"`
	Retryable bool   `json:"retryable,omitempty"`
}

type stepPlan struct {
	Step          string
	Kind          string
	IssueID       string
	ProjectID     string
	StageID       string
	Analysis      bool
	MaterialIDs   []string
	Question      string
	RequirementID string
	DraftKind     string
	SystemPrompt  string
	UserPrompt    string
	Immediate     string
	// AttachProjectResources asks the daemon claim to expose the project's
	// Git repository / local directory resources to the agent run.
	AttachProjectResources bool
}

type submission struct {
	Mode   string
	Intent string
	Plans  []stepPlan
	// ChatSessionID / ChatMessage carry the shared chat session link for a
	// docs workbench turn (empty for callers that do not link a session).
	ChatSessionID string
	ChatMessage   string
}

func unavailableReplyForReason(u Unavailable) unavailableReply {
	return unavailableReply{Reason: u.Reason, Retryable: u.Retryable}
}

func (e Endpoint) verifyMember(w http.ResponseWriter, r *http.Request, actor Actor) (db.Member, bool) {
	member, err := e.Store.GetMemberByUserAndWorkspace(r.Context(), db.GetMemberByUserAndWorkspaceParams{
		UserID:      actor.UserID,
		WorkspaceID: actor.WorkspaceID,
	})
	if err != nil {
		if !errors.Is(err, pgx.ErrNoRows) {
			slog.Warn("workbench assistant membership lookup failed", "error", err)
			writeError(w, http.StatusInternalServerError, "failed to verify workspace membership")
			return db.Member{}, false
		}
		writeError(w, http.StatusForbidden, "not a member of this workspace")
		return db.Member{}, false
	}
	return member, true
}

func (e Endpoint) resolveAssistants(ctx context.Context, actor Actor, kinds []string, agentID string) (map[string]AgentRef, *Unavailable) {
	if len(kinds) == 0 {
		kinds = []string{KindResearchQuestion}
	}
	resolved := make(map[string]AgentRef, len(kinds))
	for _, kind := range kinds {
		if _, ok := resolved[kind]; ok {
			continue
		}
		if e.Runner == nil {
			return nil, &Unavailable{Reason: reasonAssistantUnconfigured}
		}
		ref, unavailable := e.Runner.ResolveAssistant(ctx, actor, kind, agentID)
		if unavailable != nil {
			return nil, unavailable
		}
		resolved[kind] = ref
	}
	return resolved, nil
}

// agentPrompt joins the fixed system prompt and server-built context with a
// short delivery instruction so the agent returns the JSON result directly.
func agentPrompt(systemPrompt, userPrompt string) string {
	return strings.TrimSpace(systemPrompt) + "\n\n---\n\n" + strings.TrimSpace(userPrompt) +
		"\n\n【执行要求】这是工作台助手的单轮请求：只根据以上上下文直接回答，不要修改文件或数据，不要创建或评论 Issue、文档、任务，不要输出进度说明；最终答复必须是约定的 JSON 对象（可放在代码块中，但不要附加其他文字）。"
}

// submitPrepared enqueues the agent tasks for one submission and returns
// either pending or the final rendered reply when every step is already
// terminal (immediate steps or a synchronous runner).
func (e Endpoint) submitPrepared(w http.ResponseWriter, r *http.Request, actor Actor, agents map[string]AgentRef, sub submission) {
	ctx := r.Context()
	deadline := time.Now().Add(e.timeout()).UTC().Format(time.RFC3339Nano)
	chain := make([]ChainEntry, len(sub.Plans))
	requestID := ""
	for i, plan := range sub.Plans {
		if plan.Immediate != "" {
			chain[i] = ChainEntry{Immediate: plan.Immediate, Step: plan.Step}
			continue
		}
		id := util.UUIDToString(dbid.NewV7())
		chain[i] = ChainEntry{TaskID: id, Step: plan.Step}
		if requestID == "" {
			requestID = id
		}
	}

	var root TaskContext
	root.Type = TaskContextType
	root.WorkspaceID = util.UUIDToString(actor.WorkspaceID)
	root.RequesterID = util.UUIDToString(actor.UserID)
	root.ResponseMode = sub.Mode
	root.Intent = sub.Intent
	root.Chain = chain
	root.Deadline = deadline
	root.ChatSessionID = sub.ChatSessionID
	if len(sub.Plans) > 0 {
		first := sub.Plans[0]
		root.Step = first.Step
		root.IssueID = first.IssueID
		root.ProjectID = first.ProjectID
		root.AttachProjectResources = first.AttachProjectResources
		root.StageID = first.StageID
		root.Analysis = first.Analysis
		root.MaterialIDs = first.MaterialIDs
		root.Question = first.Question
		root.RequirementID = first.RequirementID
		root.DraftKind = first.DraftKind
		root.SystemPrompt = first.SystemPrompt
		root.UserPrompt = first.UserPrompt
	}

	for i, plan := range sub.Plans {
		if chain[i].TaskID == "" {
			continue
		}
		tc := root
		tc.Step = plan.Step
		tc.IssueID = plan.IssueID
		tc.ProjectID = plan.ProjectID
		tc.AttachProjectResources = plan.AttachProjectResources
		tc.StageID = plan.StageID
		tc.Analysis = plan.Analysis
		tc.MaterialIDs = plan.MaterialIDs
		tc.Question = plan.Question
		tc.RequirementID = plan.RequirementID
		tc.DraftKind = plan.DraftKind
		tc.SystemPrompt = plan.SystemPrompt
		tc.UserPrompt = plan.UserPrompt
		tc.Prompt = agentPrompt(plan.SystemPrompt, plan.UserPrompt)
		kind := plan.Kind
		if kind == "" {
			kind = KindResearchQuestion
		}
		agentRef := agents[kind]
		taskContext, err := json.Marshal(tc)
		if err != nil {
			slog.Warn("workbench assistant task context marshal failed", "error", err)
			writeError(w, http.StatusInternalServerError, "failed to submit the workbench assistant request")
			return
		}
		if _, err := e.Runner.EnqueueTask(ctx, TaskEnqueue{
			ID:           chain[i].TaskID,
			Agent:        agentRef,
			WorkspaceID:  actor.WorkspaceID,
			RequesterID:  actor.UserID,
			Priority:     2,
			Context:      taskContext,
			SystemPrompt: plan.SystemPrompt,
			UserPrompt:   plan.UserPrompt,
		}); err != nil {
			slog.Warn("workbench assistant task enqueue failed", "request_id", chain[i].TaskID, "step", plan.Step, "error", err)
			writeJSON(w, http.StatusOK, submitFailureReply(err, ctx))
			return
		}
		slog.Info("workbench assistant task enqueued", "request_id", chain[i].TaskID, "step", plan.Step, "kind", kind)
	}

	if sub.ChatSessionID != "" {
		e.recordChatUserMessage(ctx, sub.ChatSessionID, sub.ChatMessage, requestID)
	}

	if requestID == "" {
		// Every step was served without an agent call (empty material scope).
		outcome := e.renderChain(ctx, actor, root, TaskState{})
		e.recordChatAssistantMessage(ctx, root, outcome)
		e.recordAnalysisSplitSuggestions(ctx, root, outcome)
		e.writeOutcome(w, outcome, "")
		return
	}

	// A synchronous runner can have completed every task already; in that case
	// surface the final answer immediately instead of a pending shell.
	if state, err := e.Runner.LoadTask(ctx, requestID); err == nil {
		if tc, ok := ParseTaskContext(state.Context); ok && tc.WorkspaceID == root.WorkspaceID && tc.RequesterID == root.RequesterID {
			outcome := e.renderChain(ctx, actor, tc, state)
			if !outcome.pending {
				e.recordChatAssistantMessage(ctx, tc, outcome)
				e.recordAnalysisSplitSuggestions(ctx, tc, outcome)
				e.writeOutcome(w, outcome, requestID)
				return
			}
		}
	}
	writeJSON(w, http.StatusOK, pendingReply{
		Available: false,
		Pending:   true,
		RequestID: requestID,
		Status:    "pending",
		Retryable: true,
	})
}

func (e Endpoint) writeOutcome(w http.ResponseWriter, outcome chainOutcome, requestID string) {
	if outcome.err != nil {
		writeProjectLookupError(w, outcome.err, "failed to read the workbench context")
		return
	}
	writeJSON(w, http.StatusOK, withRequestID(outcome.body, requestID))
}

// withRequestID attaches the polled request id to a terminal available reply
// so clients can link the assistant comment to the turn that produced it.
func withRequestID(body any, requestID string) any {
	if requestID == "" {
		return body
	}
	if reply, ok := body.(availableReply); ok {
		reply.RequestID = requestID
		return reply
	}
	return body
}

// submitFailureReply keeps submission-phase failures in the structured JSON
// response shape instead of letting a gateway wrap them into a bare 504.
func submitFailureReply(err error, ctx context.Context) unavailableReply {
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return unavailableReply{Reason: ReasonAssistantSubmitTimeout, Retryable: true}
	}
	return unavailableReplyFor(modelFailureReason(err, ctx))
}

// Poll returns the current state of one submitted assistant request, scoped to
// the member who submitted it and the workspace it was submitted in.
func (e Endpoint) Poll(w http.ResponseWriter, r *http.Request, actor Actor, requestID string) {
	if _, ok := e.verifyMember(w, r, actor); !ok {
		return
	}
	requestID = strings.TrimSpace(requestID)
	if requestID == "" {
		writeError(w, http.StatusBadRequest, "requestId is required")
		return
	}
	if e.Runner == nil {
		writeJSON(w, http.StatusOK, unavailableReplyFor(reasonAssistantUnconfigured))
		return
	}
	state, err := e.Runner.LoadTask(r.Context(), requestID)
	if err != nil {
		if errors.Is(err, ErrTaskNotFound) {
			writeError(w, http.StatusNotFound, "request not found")
			return
		}
		slog.Warn("workbench assistant request lookup failed", "request_id", requestID, "error", err)
		writeError(w, http.StatusInternalServerError, "failed to read the workbench assistant request")
		return
	}
	tc, ok := ParseTaskContext(state.Context)
	if !ok || tc.WorkspaceID != util.UUIDToString(actor.WorkspaceID) || tc.RequesterID != util.UUIDToString(actor.UserID) {
		writeError(w, http.StatusNotFound, "request not found")
		return
	}
	outcome := e.renderChain(r.Context(), actor, tc, state)
	if outcome.err != nil {
		writeProjectLookupError(w, outcome.err, "failed to read the workbench context")
		return
	}
	if outcome.pending {
		writeJSON(w, http.StatusOK, pendingReply{
			Available: false,
			Pending:   true,
			RequestID: requestID,
			Status:    outcome.status,
			Retryable: true,
		})
		return
	}
	e.recordChatAssistantMessage(r.Context(), tc, outcome)
	e.recordAnalysisSplitSuggestions(r.Context(), tc, outcome)
	writeJSON(w, http.StatusOK, withRequestID(outcome.body, requestID))
}

// Cancel cancels every still-active agent task of one submitted request.
func (e Endpoint) Cancel(w http.ResponseWriter, r *http.Request, actor Actor, requestID string) {
	if _, ok := e.verifyMember(w, r, actor); !ok {
		return
	}
	requestID = strings.TrimSpace(requestID)
	if requestID == "" {
		writeError(w, http.StatusBadRequest, "requestId is required")
		return
	}
	if e.Runner == nil {
		writeJSON(w, http.StatusOK, unavailableReplyFor(reasonAssistantUnconfigured))
		return
	}
	state, err := e.Runner.LoadTask(r.Context(), requestID)
	if err != nil {
		if errors.Is(err, ErrTaskNotFound) {
			writeError(w, http.StatusNotFound, "request not found")
			return
		}
		slog.Warn("workbench assistant cancel lookup failed", "request_id", requestID, "error", err)
		writeError(w, http.StatusInternalServerError, "failed to read the workbench assistant request")
		return
	}
	tc, ok := ParseTaskContext(state.Context)
	if !ok || tc.WorkspaceID != util.UUIDToString(actor.WorkspaceID) || tc.RequesterID != util.UUIDToString(actor.UserID) {
		writeError(w, http.StatusNotFound, "request not found")
		return
	}
	for _, entry := range tc.Chain {
		if entry.TaskID == "" {
			continue
		}
		if err := e.Runner.CancelTask(r.Context(), actor, entry.TaskID); err != nil {
			slog.Warn("workbench assistant cancel task failed", "request_id", requestID, "task_id", entry.TaskID, "error", err)
		}
	}
	slog.Info("workbench assistant request cancelled", "request_id", requestID)
	writeJSON(w, http.StatusOK, map[string]any{"cancelled": true, "requestId": requestID})
}

// ---- submission builders -------------------------------------------------

func (e Endpoint) submitIssueQuestion(w http.ResponseWriter, r *http.Request, request Request, actor Actor, agents map[string]AgentRef) {
	ctx := r.Context()
	facts, err := loadFacts(ctx, e.Store, actor.WorkspaceID, request.issue, request.StageID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "issue not found")
			return
		}
		if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
			writeJSON(w, http.StatusOK, submitFailureReply(err, ctx))
			return
		}
		slog.Warn("workbench assistant context failed", "issue_id", request.IssueID, "error", err)
		writeError(w, http.StatusInternalServerError, "failed to read the workbench context")
		return
	}
	if e.ProjectGuard != nil && facts.projectID.Valid {
		if !e.ProjectGuard(w, r, util.UUIDToString(actor.WorkspaceID), facts.projectID) {
			return
		}
	}
	if request.project.Valid && facts.projectID.Valid && request.project != facts.projectID {
		writeError(w, http.StatusNotFound, "issue not found")
		return
	}
	isAnalysis := request.StageID == analysisStageID
	userPrompt := facts.prompt(request.Message)
	system := systemPrompt
	kind := KindResearchQuestion
	if isAnalysis {
		analysis, err := loadAnalysisFacts(ctx, e.Store, actor.WorkspaceID, facts, facts.commentContents, request.materialIDs)
		if err != nil {
			if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
				writeJSON(w, http.StatusOK, submitFailureReply(err, ctx))
				return
			}
			slog.Warn("workbench assistant analysis context failed", "issue_id", request.IssueID, "error", err)
			writeError(w, http.StatusInternalServerError, "failed to read the workbench context")
			return
		}
		userPrompt = analysis.prompt(request.Message)
		system = analysisSystemPrompt
		kind = KindRequirementAnalysis
	}
	e.submitPrepared(w, r, actor, agents, submission{
		Mode:          ModeIssue,
		ChatSessionID: request.ChatSessionID,
		ChatMessage:   request.chatText,
		Plans: []stepPlan{{
			Step:          StepQuestion,
			Kind:          kind,
			IssueID:       request.IssueID,
			StageID:       request.StageID,
			Analysis:      isAnalysis,
			MaterialIDs:   request.materialIDs,
			Question:      request.Message,
			RequirementID: request.RequirementID,
			SystemPrompt:  system,
			UserPrompt:    userPrompt,
		}},
	})
}

func (e Endpoint) prepareProjectQuestionPlan(ctx context.Context, request Request, actor Actor) (stepPlan, error) {
	project, err := e.Store.GetProjectInWorkspace(ctx, db.GetProjectInWorkspaceParams{
		ID:          request.project,
		WorkspaceID: actor.WorkspaceID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return stepPlan{}, errProjectNotFound
		}
		return stepPlan{}, err
	}
	facts, err := loadProjectFacts(ctx, e.Store, actor.WorkspaceID, request.project, project.Title, request.StageID, request.materialIDs)
	if err != nil {
		return stepPlan{}, err
	}
	return stepPlan{
		Step:                   StepProjectQuestion,
		Kind:                   stageAssistantKind(request.StageID),
		ProjectID:              request.ProjectID,
		StageID:                request.StageID,
		MaterialIDs:            request.materialIDs,
		Question:               request.Message,
		SystemPrompt:           projectSystemPromptForStage(request.StageID),
		UserPrompt:             facts.prompt(request.Message),
		AttachProjectResources: researchStageUsesProjectResources(request.StageID) && len(facts.Resources) > 0,
	}, nil
}

func (e Endpoint) submitProjectQuestion(w http.ResponseWriter, r *http.Request, request Request, actor Actor, agents map[string]AgentRef) {
	workspaceID := util.UUIDToString(actor.WorkspaceID)
	if e.ProjectGuard != nil && !e.ProjectGuard(w, r, workspaceID, request.project) {
		return
	}
	plan, err := e.prepareProjectQuestionPlan(r.Context(), request, actor)
	if err != nil {
		writeProjectLookupError(w, err, "failed to read the workbench context")
		return
	}
	e.submitPrepared(w, r, actor, agents, submission{
		Mode:          ModeProjectQuestion,
		Plans:         []stepPlan{plan},
		ChatSessionID: request.ChatSessionID,
		ChatMessage:   request.chatText,
	})
}

func (e Endpoint) prepareGapPlan(ctx context.Context, request Request, actor Actor) (stepPlan, error) {
	prep, err := loadGapPrep(ctx, e.Store, actor.WorkspaceID, request.project, request.materialIDs)
	if err != nil {
		return stepPlan{}, err
	}
	plan := stepPlan{
		Step:         StepGapQuestions,
		Kind:         KindGapScan,
		ProjectID:    request.ProjectID,
		StageID:      request.StageID,
		MaterialIDs:  request.materialIDs,
		SystemPrompt: gapSystemPrompt,
		UserPrompt:   prep.prompt(),
	}
	if !prep.gapCtx.hasUsableMaterial() {
		plan.Immediate = ImmediateGapQuestions
		plan.SystemPrompt = ""
		plan.UserPrompt = ""
	}
	return plan, nil
}

func (e Endpoint) submitGapQuestions(w http.ResponseWriter, r *http.Request, request Request, actor Actor, agents map[string]AgentRef, mode string) {
	workspaceID := util.UUIDToString(actor.WorkspaceID)
	if e.ProjectGuard != nil && !e.ProjectGuard(w, r, workspaceID, request.project) {
		return
	}
	plan, err := e.prepareGapPlan(r.Context(), request, actor)
	if err != nil {
		writeProjectLookupError(w, err, "failed to read the project knowledge base")
		return
	}
	e.submitPrepared(w, r, actor, agents, submission{
		Mode:          mode,
		Intent:        IntentGapQuestions,
		Plans:         []stepPlan{plan},
		ChatSessionID: request.ChatSessionID,
		ChatMessage:   request.chatText,
	})
}

func (e Endpoint) prepareDraftPlan(ctx context.Context, request Request, actor Actor) (stepPlan, error) {
	prep, err := e.prepareDrafts(ctx, actor.WorkspaceID, request.project, request.materialIDs)
	if err != nil {
		return stepPlan{}, err
	}
	return draftPlanFromPrep(request.ProjectID, request.StageID, request.materialIDs, prep), nil
}

func (e Endpoint) submitExtractDraftsIntent(w http.ResponseWriter, r *http.Request, request Request, actor Actor, agents map[string]AgentRef) {
	workspaceID := util.UUIDToString(actor.WorkspaceID)
	if e.ProjectGuard != nil && !e.ProjectGuard(w, r, workspaceID, request.project) {
		return
	}
	prep, err := e.prepareDrafts(r.Context(), actor.WorkspaceID, request.project, request.materialIDs)
	if err != nil {
		writeProjectLookupError(w, err, "failed to read the project knowledge base")
		return
	}
	if prep.needsDirectModel() {
		ctx, cancel := context.WithTimeout(r.Context(), e.timeout())
		defer cancel()
		if request.ChatSessionID != "" {
			e.recordChatUserMessage(ctx, request.ChatSessionID, request.chatText, "")
		}
		e.writeDirectDraftsIntent(w, ctx, prep, request.ChatSessionID)
		return
	}
	e.submitPrepared(w, r, actor, agents, submission{
		Mode:          ModeDraftsIntent,
		Intent:        IntentExtractDrafts,
		Plans:         []stepPlan{draftPlanFromPrep(request.ProjectID, request.StageID, request.materialIDs, prep)},
		ChatSessionID: request.ChatSessionID,
		ChatMessage:   request.chatText,
	})
}

// writeDirectDraftsIntent serves one extract_drafts intent through the
// server-side model and writes the unified assistant reply.
func (e Endpoint) writeDirectDraftsIntent(w http.ResponseWriter, ctx context.Context, prep draftPrep, chatSessionID string) {
	// The direct model path serves one request in place, so the shared chat
	// transcript turn is written here instead of by the task completion hook.
	record := func(body any) {
		if strings.TrimSpace(chatSessionID) == "" || body == nil {
			return
		}
		e.recordChatAssistantMessage(ctx, TaskContext{ChatSessionID: chatSessionID}, chainOutcome{body: body})
	}
	if e.Model == nil || !e.Model.Enabled() {
		reply := unavailableReplyFor(reasonModelUnconfigured)
		record(reply)
		writeJSON(w, http.StatusOK, reply)
		return
	}
	outcome, err := e.extractDraftsFromPrep(ctx, prep)
	if err != nil {
		writeProjectLookupError(w, err, "failed to read the project knowledge base")
		return
	}
	if !outcome.available {
		reply := unavailableReplyFor(outcome.reason)
		record(reply)
		writeJSON(w, http.StatusOK, reply)
		return
	}
	entries := outcome.entries
	if entries == nil {
		entries = []draftItem{}
	}
	reply := assistantIntentAvailableReply{
		Available: true,
		Intent:    IntentExtractDrafts,
		Reply:     draftResultReply(entries),
		Entries:   entries,
		Results: []assistantResult{{
			Kind:      "drafts",
			Available: true,
			Entries:   entries,
		}},
	}
	record(reply)
	writeJSON(w, http.StatusOK, reply)
}

// replyOutdatedAssistant handles a request whose assistant runtime predates
// workbench assistant support. Every workbench intent is served through the
// server-side model with the same fixed prompts and validation as the agent
// queue path, so an old daemon stops working before it misreads the task
// instead of leaving the assistant unavailable. Without a configured model
// the caller still gets the explicit outdated reason.
func (e Endpoint) replyOutdatedAssistant(w http.ResponseWriter, r *http.Request, request Request, actor Actor) {
	if e.Model == nil || !e.Model.Enabled() {
		writeJSON(w, http.StatusOK, unavailableReplyFor(ReasonAssistantRuntimeOutdated))
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), e.timeout())
	defer cancel()
	e.serveOutdatedFallback(w, r.WithContext(ctx), request, actor)
}

func (e Endpoint) submitAutoIntent(w http.ResponseWriter, r *http.Request, request Request, actor Actor, agents map[string]AgentRef) {
	ctx := r.Context()
	workspaceID := util.UUIDToString(actor.WorkspaceID)
	if e.ProjectGuard != nil && !e.ProjectGuard(w, r, workspaceID, request.project) {
		return
	}
	steps, ok := ruleIntentSteps(request.Message)
	if !ok || len(steps) == 0 {
		steps = []intentStep{{Intent: IntentQuestion}}
	}
	if len(steps) > maxAssistantSteps {
		steps = steps[:maxAssistantSteps]
	}

	plans := make([]stepPlan, 0, len(steps))
	for _, step := range steps {
		switch step.Intent {
		case IntentExtractDrafts:
			plan, err := e.prepareDraftPlan(ctx, request, actor)
			if err != nil {
				writeProjectLookupError(w, err, "failed to read the project knowledge base")
				return
			}
			plans = append(plans, plan)
		case IntentGapQuestions:
			plan, err := e.prepareGapPlan(ctx, request, actor)
			if err != nil {
				writeProjectLookupError(w, err, "failed to read the project knowledge base")
				return
			}
			plans = append(plans, plan)
		default:
			plan, err := e.prepareProjectQuestionPlan(ctx, request, actor)
			if err != nil {
				writeProjectLookupError(w, err, "failed to read the workbench context")
				return
			}
			plans = append(plans, plan)
		}
	}

	mode := ModeAutoMulti
	if len(plans) == 1 {
		switch plans[0].Step {
		case StepProjectQuestion:
			mode = ModeProjectQuestion
		case StepGapQuestions:
			mode = ModeAutoSingleGap
		case StepDrafts:
			mode = ModeAutoSingleDrafts
		}
	}
	e.submitPrepared(w, r, actor, agents, submission{
		Mode:          mode,
		Intent:        IntentAuto,
		Plans:         plans,
		ChatSessionID: request.ChatSessionID,
		ChatMessage:   request.chatText,
	})
}

// ---- shared chat session linkage (VTX-339) -------------------------------

func chatSessionUUID(id string) (pgtype.UUID, bool) {
	parsed, err := util.ParseUUID(strings.TrimSpace(id))
	if err != nil {
		return pgtype.UUID{}, false
	}
	return parsed, true
}

// recordChatUserMessage appends the user's turn to the linked shared chat
// session. Best effort: a write failure is logged and never blocks the
// assistant reply.
func (e Endpoint) recordChatUserMessage(ctx context.Context, sessionID, content, taskID string) {
	sid, ok := chatSessionUUID(sessionID)
	if !ok || strings.TrimSpace(content) == "" {
		return
	}
	writeCtx, cancel := chatWriteContext(ctx)
	defer cancel()
	ctx = writeCtx
	params := db.CreateChatMessageParams{
		ID:            dbid.NewV7(),
		ChatSessionID: sid,
		Role:          "user",
		Content:       content,
		MessageKind:   pgtype.Text{String: protocol.ChatMessageKindMessage, Valid: true},
	}
	if tid, ok := chatSessionUUID(taskID); ok {
		params.TaskID = tid
	}
	if _, err := e.Store.CreateChatMessage(ctx, params); err != nil {
		slog.Warn("workbench assistant chat user message write failed", "chat_session_id", sessionID, "error", err)
		return
	}
	if err := e.Store.TouchChatSession(ctx, sid); err != nil {
		slog.Warn("workbench assistant chat session touch failed", "chat_session_id", sessionID, "error", err)
	}
}

// recordChatAssistantMessage appends the terminal assistant reply to the
// linked shared chat session, once per task chain.
// chatWriteContext detaches a shared chat write from the caller's request
// context so a client disconnect never silently drops the transcript turn.
func chatWriteContext(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
}

func (e Endpoint) recordChatAssistantMessage(ctx context.Context, tc TaskContext, outcome chainOutcome) {
	if strings.TrimSpace(tc.ChatSessionID) == "" || outcome.pending || outcome.err != nil || outcome.body == nil {
		return
	}
	sid, ok := chatSessionUUID(tc.ChatSessionID)
	if !ok {
		return
	}
	text, failureReason := assistantChatDisplay(outcome.body)
	if strings.TrimSpace(text) == "" {
		return
	}
	writeCtx, cancel := chatWriteContext(ctx)
	defer cancel()
	// A session archived after the request was submitted keeps its history
	// but no longer receives new turns.
	if workspaceID, err := util.ParseUUID(strings.TrimSpace(tc.WorkspaceID)); err == nil {
		if session, err := e.Store.GetChatSessionInWorkspace(writeCtx, db.GetChatSessionInWorkspaceParams{
			ID:          sid,
			WorkspaceID: workspaceID,
		}); err == nil && session.Status != "active" {
			return
		}
	}
	taskID := ""
	for _, entry := range tc.Chain {
		if entry.TaskID != "" {
			taskID = entry.TaskID
			break
		}
	}
	params := db.CreateChatMessageParams{
		ID:            dbid.NewV7(),
		ChatSessionID: sid,
		Role:          "assistant",
		Content:       text,
		MessageKind:   pgtype.Text{String: protocol.ChatMessageKindMessage, Valid: true},
	}
	if failureReason != "" {
		params.FailureReason = pgtype.Text{String: failureReason, Valid: true}
	}
	if tid, ok := chatSessionUUID(taskID); ok {
		if _, err := e.Store.GetChatMessageByTaskAssistant(writeCtx, tid); err == nil {
			return
		} else if !errors.Is(err, pgx.ErrNoRows) {
			slog.Warn("workbench assistant chat assistant message lookup failed", "chat_session_id", tc.ChatSessionID, "error", err)
			return
		}
		params.TaskID = tid
	}
	if _, err := e.Store.CreateChatMessage(writeCtx, params); err != nil {
		slog.Warn("workbench assistant chat assistant message write failed", "chat_session_id", tc.ChatSessionID, "error", err)
		return
	}
	if err := e.Store.TouchChatSession(writeCtx, sid); err != nil {
		slog.Warn("workbench assistant chat session touch failed", "chat_session_id", tc.ChatSessionID, "error", err)
	}
}

// recordAnalysisSplitSuggestions persists the latest AI split suggestions and
// validation problems as a /note marker comment on the requirement issue so the
// split artifact panel can restore them after a refresh or re-entry. It is
// best-effort: a write failure is logged and never blocks the reply.
func (e Endpoint) recordAnalysisSplitSuggestions(ctx context.Context, tc TaskContext, outcome chainOutcome) {
	if !tc.Analysis || tc.ResponseMode != ModeIssue || outcome.pending || outcome.err != nil || outcome.body == nil {
		return
	}
	body, ok := outcome.body.(availableReply)
	if !ok || !body.Available {
		return
	}
	if len(body.SplitSuggestions) == 0 && len(body.SplitProblems) == 0 {
		return
	}
	requirementID := strings.TrimSpace(tc.RequirementID)
	if requirementID == "" {
		return
	}
	issueID, err := util.ParseUUID(strings.TrimSpace(tc.IssueID))
	if err != nil {
		return
	}
	workspaceID, err := util.ParseUUID(strings.TrimSpace(tc.WorkspaceID))
	if err != nil {
		return
	}
	requesterID, err := util.ParseUUID(strings.TrimSpace(tc.RequesterID))
	if err != nil {
		return
	}
	taskID := ""
	for _, entry := range tc.Chain {
		if entry.TaskID != "" {
			taskID = entry.TaskID
			break
		}
	}
	writeCtx, cancel := chatWriteContext(ctx)
	defer cancel()
	if existing, err := e.Store.ListCommentsForIssue(writeCtx, db.ListCommentsForIssueParams{
		IssueID:     issueID,
		WorkspaceID: workspaceID,
		Limit:       markerCommentLimit,
	}); err == nil && taskID != "" {
		sourceNeedle := "sourceTask=" + taskID
		for _, comment := range existing {
			if strings.Contains(comment.Content, "analysis:split-suggestions") &&
				strings.Contains(comment.Content, sourceNeedle) {
				return
			}
		}
	}
	suggestions := body.SplitSuggestions
	if suggestions == nil {
		suggestions = []requirementmgmt.SplitChildProposal{}
	}
	problems := body.SplitProblems
	if problems == nil {
		problems = []string{}
	}
	payload, err := json.Marshal(struct {
		SplitSuggestions []requirementmgmt.SplitChildProposal `json:"splitSuggestions"`
		SplitProblems    []string                             `json:"splitProblems"`
	}{SplitSuggestions: suggestions, SplitProblems: problems})
	if err != nil {
		return
	}
	content := strings.Join([]string{
		"/note",
		"<!-- analysis:split-suggestions requirement=" + requirementID + " version=1 sourceTask=" + taskID + " -->",
		string(payload),
	}, "\n")
	params := db.CreateCommentParams{
		ID:          dbid.NewV7(),
		IssueID:     issueID,
		WorkspaceID: workspaceID,
		AuthorType:  "member",
		AuthorID:    requesterID,
		Content:     content,
		Type:        "comment",
	}
	if tid, err := util.ParseUUID(taskID); err == nil {
		params.SourceTaskID = tid
	}
	if _, err := e.Store.CreateComment(writeCtx, params); err != nil {
		slog.Warn("workbench analysis split suggestions write failed", "issue_id", tc.IssueID, "error", err)
	}
}

// assistantReasonCopy maps a machine failure reason that ever reaches a
// reply's `reason` field onto the reader-facing text. Unknown values pass
// through unchanged (the workbench reasons are already Chinese copy).
var assistantReasonCopy = map[string]string{
	"model_timeout":      reasonModelTimeout,
	"model_unconfigured": reasonModelUnconfigured,
	"upstream_failed":    reasonUpstreamFailed,
	"agent_cancelled":    reasonAgentCancelled,
	"bad_model_output":   reasonBadModelOutput,
	"agent_error":        reasonUpstreamFailed,
	"timeout":            reasonModelTimeout,
}

// assistantReasonCodes is the inverse mapping: the stored failure_reason is a
// machine reason code while the message body carries the reader-facing text.
var assistantReasonCodes = map[string]string{
	reasonModelTimeout:             "model_timeout",
	reasonModelUnconfigured:        "model_unconfigured",
	reasonUpstreamFailed:           "upstream_failed",
	reasonAgentCancelled:           "agent_cancelled",
	reasonBadModelOutput:           "bad_model_output",
	ReasonAssistantSubmitTimeout:   "submit_timeout",
	ReasonAssistantRuntimeOutdated: "assistant_runtime_outdated",
}

func readerReason(raw string) string {
	value := strings.TrimSpace(raw)
	if value == "" {
		return ""
	}
	if copy, ok := assistantReasonCopy[value]; ok {
		return copy
	}
	return value
}

func failureCode(raw string) string {
	value := strings.TrimSpace(raw)
	if value == "" {
		return ""
	}
	if code, ok := assistantReasonCodes[value]; ok {
		return code
	}
	if value == strings.ToLower(value) && !strings.ContainsAny(value, " \t\n：，。") {
		return value
	}
	return ""
}

// assistantChatDisplay renders the user-visible reply for a terminal outcome:
// the reply/body text when available, otherwise the reader-facing reason. The
// raw failure reason is returned separately so it lands in failure_reason
// instead of the message body.
func assistantChatDisplay(body any) (string, string) {
	raw, err := json.Marshal(body)
	if err != nil {
		return "", ""
	}
	var parsed struct {
		Reply  string `json:"reply"`
		Body   string `json:"body"`
		Reason string `json:"reason"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return "", ""
	}
	if text := strings.TrimSpace(parsed.Reply); text != "" {
		return text, ""
	}
	if text := strings.TrimSpace(parsed.Body); text != "" {
		return text, ""
	}
	if reason := strings.TrimSpace(parsed.Reason); reason != "" {
		return readerReason(reason), failureCode(reason)
	}
	return "", ""
}

// ---- server-side completion write (VTX-339 audit) -------------------------

// TaskLoader reads one agent task row. The task completion path supplies it so
// this package never imports the task service.
type TaskLoader func(ctx context.Context, taskID string) (TaskState, error)

// chatTurnRunner serves renderChain outside a client request: only LoadTask is
// meaningful; the completion path never resolves, enqueues or cancels agents
// beyond the best-effort cancel renderChain may issue on an expired deadline.
type chatTurnRunner struct {
	load TaskLoader
}

func (r chatTurnRunner) ResolveAssistant(context.Context, Actor, string, string) (AgentRef, *Unavailable) {
	return AgentRef{}, nil
}

func (r chatTurnRunner) EnqueueTask(context.Context, TaskEnqueue) (string, error) {
	return "", errors.New("workbench chat turn runner does not enqueue tasks")
}

func (r chatTurnRunner) LoadTask(ctx context.Context, taskID string) (TaskState, error) {
	return r.load(ctx, taskID)
}

func (r chatTurnRunner) CancelTask(context.Context, Actor, string) error { return nil }

// RecordTaskChatTurn appends the terminal assistant turn of a workbench task
// chain to its linked shared chat session. The task service calls it when a
// workbench task reaches a terminal state, so the reply is recorded even when
// the client stops polling, closes the page or times out. Repeated calls for
// the same chain are a no-op.
func RecordTaskChatTurn(ctx context.Context, store Store, load TaskLoader, taskID string, rawContext []byte) {
	tc, ok := ParseTaskContext(rawContext)
	if !ok || strings.TrimSpace(tc.ChatSessionID) == "" {
		return
	}
	userID, err := util.ParseUUID(strings.TrimSpace(tc.RequesterID))
	if err != nil {
		return
	}
	workspaceID, err := util.ParseUUID(strings.TrimSpace(tc.WorkspaceID))
	if err != nil {
		return
	}
	root, err := load(ctx, taskID)
	if err != nil {
		slog.Warn("workbench chat turn load failed", "task_id", taskID, "error", err)
		return
	}
	endpoint := Endpoint{Store: store, Runner: chatTurnRunner{load: load}}
	actor := Actor{UserID: userID, WorkspaceID: workspaceID}
	outcome := endpoint.renderChain(ctx, actor, tc, root)
	if outcome.err != nil {
		slog.Warn("workbench chat turn render failed", "task_id", taskID, "error", outcome.err)
		return
	}
	endpoint.recordChatAssistantMessage(ctx, tc, outcome)
	endpoint.recordAnalysisSplitSuggestions(ctx, tc, outcome)
}

// ---- polling / rendering -------------------------------------------------

type chainOutcome struct {
	pending bool
	status  string
	body    any
	err     error
}

type parsedStep struct {
	step            string
	available       bool
	reason          string
	retryable       bool
	reply           string
	extras          availableReply
	entries         []draftItem
	questions       []gapQuestionItem
	importMaterials []projectImportMaterial
	projectText     *projectAvailableReply
	spec            *specDraftOutcome
}

func (e Endpoint) renderChain(ctx context.Context, actor Actor, tc TaskContext, root TaskState) chainOutcome {
	deadlineExceeded := false
	if rawDeadline := strings.TrimSpace(tc.Deadline); rawDeadline != "" {
		if deadline, err := time.Parse(time.RFC3339Nano, rawDeadline); err == nil && time.Now().After(deadline) {
			deadlineExceeded = true
		}
	}

	states := make(map[string]TaskState, len(tc.Chain))
	activeStatus := ""
	allImmediate := true
	for _, entry := range tc.Chain {
		if entry.TaskID == "" {
			continue
		}
		allImmediate = false
		if entry.TaskID == root.ID && root.ID != "" {
			states[entry.TaskID] = root
		} else {
			state, err := e.Runner.LoadTask(ctx, entry.TaskID)
			if err != nil {
				return chainOutcome{err: err}
			}
			states[entry.TaskID] = state
		}
	}
	_ = allImmediate

	nonTerminal := func(status string) bool {
		switch status {
		case "completed", "failed", "cancelled":
			return false
		default:
			return true
		}
	}
	if deadlineExceeded {
		for _, entry := range tc.Chain {
			if entry.TaskID == "" {
				continue
			}
			state := states[entry.TaskID]
			if nonTerminal(state.Status) {
				slog.Warn("workbench assistant request deadline exceeded", "request_id", root.ID, "task_id", entry.TaskID, "status", state.Status, "deadline", tc.Deadline)
				_ = e.Runner.CancelTask(ctx, actor, entry.TaskID)
			}
		}
		return chainOutcome{body: unavailableReplyFor(reasonModelTimeout)}
	}
	for _, entry := range tc.Chain {
		if entry.TaskID == "" {
			continue
		}
		state := states[entry.TaskID]
		if nonTerminal(state.Status) {
			if activeStatus == "" {
				activeStatus = state.Status
			}
			return chainOutcome{pending: true, status: activeStatusOr(activeStatus)}
		}
	}

	parsed := make([]parsedStep, 0, len(tc.Chain))
	for _, entry := range tc.Chain {
		switch entry.Immediate {
		case ImmediateGapQuestions:
			parsed = append(parsed, parsedStep{step: StepGapQuestions, available: true, questions: []gapQuestionItem{}})
			continue
		case ImmediateDrafts:
			parsed = append(parsed, parsedStep{step: StepDrafts, available: true, entries: []draftItem{}})
			continue
		case ImmediateImportEmpty:
			parsed = append(parsed, parsedStep{step: StepImportResources, available: true, importMaterials: []projectImportMaterial{}})
			continue
		}
		state := states[entry.TaskID]
		result, err := e.parseStep(ctx, actor, tc, entry.Step, state)
		if err != nil {
			return chainOutcome{err: err}
		}
		parsed = append(parsed, result)
	}
	return chainOutcome{body: e.renderReply(tc, parsed)}
}

func activeStatusOr(status string) string {
	if strings.TrimSpace(status) == "" {
		return "pending"
	}
	return status
}

func (e Endpoint) parseStep(ctx context.Context, actor Actor, tc TaskContext, step string, state TaskState) (parsedStep, error) {
	result := parsedStep{step: step}
	if state.Status != "completed" {
		slog.Warn("workbench assistant task ended without success", "task_id", state.ID, "status", state.Status, "step", step, "failure_reason", state.FailureReason, "error", state.Error)
		if state.Status == "cancelled" {
			result.available = false
			result.reason = reasonAgentCancelled
			result.retryable = false
			return result, nil
		}
		reason := reasonUpstreamFailed
		combined := strings.ToLower(state.FailureReason + " " + state.Error)
		if strings.Contains(combined, string(taskfailure.ReasonAgentRuntimeVersionUnsupported)) {
			reason = ReasonAssistantRuntimeOutdated
		} else if strings.Contains(combined, "timeout") || strings.Contains(combined, "deadline") {
			reason = reasonModelTimeout
		}
		result.available = false
		result.reason = reason
		result.retryable = retryableReason(reason)
		return result, nil
	}
	raw := extractJSONObject(taskResultOutput(state.Result))
	if strings.TrimSpace(raw) == "" {
		result.available = false
		result.reason = reasonBadModelOutput
		return result, nil
	}
	switch step {
	case StepQuestion:
		reply, ok := parseModelReply(raw)
		if !ok {
			result.available = false
			result.reason = reasonBadModelOutput
			return result, nil
		}
		result.available = true
		result.reply = reply
		if tc.Analysis {
			issueID, err := util.ParseUUID(tc.IssueID)
			if err != nil {
				return result, err
			}
			facts, err := loadFacts(ctx, e.Store, actor.WorkspaceID, issueID, tc.StageID)
			if err != nil {
				return result, err
			}
			analysis, err := loadAnalysisFacts(ctx, e.Store, actor.WorkspaceID, facts, facts.commentContents, tc.MaterialIDs)
			if err != nil {
				return result, err
			}
			_, truncation := analysis.promptWithInfo(tc.Question)
			extras := parseAnalysisExtras(raw, analysis, tc.Question, truncation)
			extras.SplitSuggestions, extras.SplitProblems = validateSplitSuggestions(analysis, extras.SplitSuggestions)
			result.extras = extras
		}
	case StepProjectQuestion:
		projectID, err := util.ParseUUID(tc.ProjectID)
		if err != nil {
			return result, errProjectNotFound
		}
		project, err := e.Store.GetProjectInWorkspace(ctx, db.GetProjectInWorkspaceParams{
			ID:          projectID,
			WorkspaceID: actor.WorkspaceID,
		})
		if err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return result, errProjectNotFound
			}
			return result, err
		}
		facts, err := loadProjectFacts(ctx, e.Store, actor.WorkspaceID, projectID, project.Title, tc.StageID, tc.MaterialIDs)
		if err != nil {
			return result, err
		}
		parsed, ok := parseProjectReply(raw, facts)
		if !ok {
			result.available = false
			result.reason = reasonBadModelOutput
			return result, nil
		}
		result.available = true
		result.reply = parsed.Reply
		_, truncation := facts.promptWithInfo(tc.Question)
		availableMaterials := facts.materialContextItems(tc.Question)
		usedIDs := materialCitationIDs(parsed.Citations)
		if parsed.Grounded {
			usedIDs = append(usedIDs, materialIDsReferencedInText([]string{parsed.Reply}, availableMaterials)...)
		}
		usage := buildMaterialUsage(availableMaterials, usedIDs, truncation.truncated, truncation.notes)
		result.projectText = &projectAvailableReply{
			Available:          true,
			Reply:              parsed.Reply,
			Grounded:           parsed.Grounded,
			Citations:          parsed.Citations,
			SuggestedQuestions: parsed.SuggestedQuestions,
			MaterialUsage:      &usage,
		}
	case StepGapQuestions:
		projectID, err := util.ParseUUID(tc.ProjectID)
		if err != nil {
			return result, errProjectNotFound
		}
		prep, err := loadGapPrep(ctx, e.Store, actor.WorkspaceID, projectID, tc.MaterialIDs)
		if err != nil {
			return result, err
		}
		questions, ok := prep.parse(raw)
		if !ok {
			result.available = false
			result.reason = reasonBadModelOutput
			return result, nil
		}
		result.available = true
		result.questions = questions
	case StepDrafts:
		projectID, err := util.ParseUUID(tc.ProjectID)
		if err != nil {
			return result, errProjectNotFound
		}
		prep, err := e.prepareDrafts(ctx, actor.WorkspaceID, projectID, tc.MaterialIDs)
		if err != nil {
			return result, err
		}
		entries, ok := prep.parse(raw)
		if !ok {
			result.available = false
			result.reason = reasonBadModelOutput
			return result, nil
		}
		result.available = true
		result.entries = entries
	case StepSpecDraft:
		outcome, err := e.parseSpecDraftStep(ctx, actor, tc, raw)
		if err != nil {
			return result, err
		}
		if !outcome.available {
			result.available = false
			result.reason = outcome.reason
			if result.reason == "" {
				result.reason = reasonBadModelOutput
			}
			return result, nil
		}
		result.available = true
		result.spec = &outcome
	case StepImportResources:
		materials, ok := parseImportMaterials(raw)
		if !ok {
			result.available = false
			result.reason = reasonBadModelOutput
			return result, nil
		}
		result.available = true
		result.importMaterials = materials
	default:
		result.available = false
		result.reason = reasonUpstreamFailed
		result.retryable = true
	}
	return result, nil
}

func (e Endpoint) renderReply(tc TaskContext, parsed []parsedStep) any {
	if len(parsed) == 0 {
		return unavailableReplyFor(reasonUpstreamFailed)
	}
	switch tc.ResponseMode {
	case ModeIssue:
		step := parsed[0]
		if !step.available {
			return unavailableReply{Reason: step.reason, Retryable: retryableReason(step.reason)}
		}
		answer := availableReply{Available: true, Reply: step.reply}
		if tc.Analysis {
			answer.ScopeDraft = step.extras.ScopeDraft
			answer.ExclusionDraft = step.extras.ExclusionDraft
			answer.OQSuggestions = step.extras.OQSuggestions
			answer.KnowledgeSuggestions = step.extras.KnowledgeSuggestions
			answer.SplitSuggestions = step.extras.SplitSuggestions
			answer.SplitProblems = step.extras.SplitProblems
			answer.Citations = step.extras.Citations
			answer.MaterialUsage = step.extras.MaterialUsage
		}
		return answer
	case ModeProjectQuestion, ModeAutoSingleQuestion:
		step := parsed[0]
		if !step.available {
			return unavailableReply{Reason: step.reason, Retryable: retryableReason(step.reason)}
		}
		if step.projectText != nil {
			return *step.projectText
		}
		return unavailableReplyFor(reasonBadModelOutput)
	case ModeGapExplicit, ModeAutoSingleGap:
		step := parsed[0]
		if !step.available {
			return unavailableReply{Reason: step.reason, Retryable: retryableReason(step.reason)}
		}
		questions := step.questions
		if questions == nil {
			questions = []gapQuestionItem{}
		}
		if tc.ResponseMode == ModeGapExplicit {
			return gapQuestionsAvailableReply{
				Available: true,
				Questions: questions,
				Intent:    IntentGapQuestions,
				Reply:     gapResultReply(questions),
				Results: []assistantResult{{
					Kind:      "gap_questions",
					Available: true,
					Questions: questions,
				}},
			}
		}
		return assistantIntentAvailableReply{
			Available: true,
			Intent:    IntentGapQuestions,
			Reply:     gapResultReply(questions),
			Results: []assistantResult{{
				Kind:      "gap_questions",
				Available: true,
				Questions: questions,
			}},
		}
	case ModeDraftsIntent, ModeAutoSingleDrafts, ModeDraftsEndpoint:
		step := parsed[0]
		if !step.available {
			return unavailableReply{Reason: step.reason, Retryable: retryableReason(step.reason)}
		}
		entries := step.entries
		if entries == nil {
			entries = []draftItem{}
		}
		if tc.ResponseMode == ModeDraftsEndpoint {
			return draftsAvailableReply{Available: true, Entries: entries}
		}
		return assistantIntentAvailableReply{
			Available: true,
			Intent:    IntentExtractDrafts,
			Reply:     draftResultReply(entries),
			Entries:   entries,
			Results: []assistantResult{{
				Kind:      "drafts",
				Available: true,
				Entries:   entries,
			}},
		}
	case ModeSpecDraft:
		step := parsed[0]
		if !step.available || step.spec == nil {
			reason := step.reason
			if reason == "" {
				reason = reasonBadModelOutput
			}
			return unavailableReply{Reason: reason, Retryable: retryableReason(reason)}
		}
		return specDraftAvailableReply{
			Available: true,
			Kind:      tc.DraftKind,
			Body:      step.spec.body,
			Citations: step.spec.citations,
			Pending:   step.spec.pending,
		}
	case ModeProjectImport:
		step := parsed[0]
		if !step.available {
			return unavailableReply{Reason: step.reason, Retryable: retryableReason(step.reason)}
		}
		materials := step.importMaterials
		if materials == nil {
			materials = []projectImportMaterial{}
		}
		return projectImportAvailableReply{
			Available: true,
			Reply:     projectImportResultReply(materials),
			Materials: materials,
		}
	case ModeAutoMulti:
		results := make([]assistantResult, 0, len(parsed))
		replies := make([]string, 0, len(parsed))
		var topAnswer *projectAvailableReply
		anyAvailable := false
		lastReason := ""
		for _, step := range parsed {
			switch step.step {
			case StepDrafts:
				if step.available {
					anyAvailable = true
					replies = append(replies, draftResultReply(step.entries))
				} else {
					lastReason = step.reason
					replies = append(replies, step.reason)
				}
				results = append(results, assistantResult{
					Kind:      "drafts",
					Available: step.available,
					Reason:    step.reason,
					Retryable: !step.available && retryableReason(step.reason),
					Entries:   step.entries,
				})
			case StepGapQuestions:
				if step.available {
					anyAvailable = true
					replies = append(replies, gapResultReply(step.questions))
				} else {
					lastReason = step.reason
					replies = append(replies, step.reason)
				}
				results = append(results, assistantResult{
					Kind:      "gap_questions",
					Available: step.available,
					Reason:    step.reason,
					Retryable: !step.available && retryableReason(step.reason),
					Questions: step.questions,
				})
			default:
				if step.available && step.projectText != nil {
					anyAvailable = true
					answer := *step.projectText
					topAnswer = &answer
					replies = append(replies, answer.Reply)
					results = append(results, assistantResult{Kind: "question", Available: true})
				} else {
					lastReason = step.reason
					replies = append(replies, step.reason)
					results = append(results, assistantResult{
						Kind:      "question",
						Available: false,
						Reason:    step.reason,
						Retryable: retryableReason(step.reason),
					})
				}
			}
		}
		if !anyAvailable {
			if lastReason == "" {
				lastReason = reasonUpstreamFailed
			}
			return unavailableReply{Reason: lastReason, Retryable: retryableReason(lastReason)}
		}
		reply := strings.Join(replies, " ")
		if reply == "" {
			reply = "已完成处理。"
		}
		response := assistantIntentAvailableReply{
			Available: true,
			Intent:    IntentAuto,
			Reply:     reply,
			Results:   results,
		}
		if topAnswer != nil {
			grounded := topAnswer.Grounded
			response.Grounded = &grounded
			response.Citations = topAnswer.Citations
			response.SuggestedQuestions = topAnswer.SuggestedQuestions
		}
		return response
	default:
		return unavailableReplyFor(reasonUpstreamFailed)
	}
}

// ensure errors import stays used via errors.Is above.
