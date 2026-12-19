// Package workbench is the Go-side customization package for the requirement
// collaboration workbench's research assistant endpoint. It also owns the
// project material -> knowledge draft extraction endpoint (drafts.go).
//
// The endpoint answers one question about one requirement issue. Everything
// that decides what the model sees is fixed here, server-side: the system
// prompt, the model and the context assembly. A client sends only the issue
// id, the stage the page has selected and the message text, so it cannot use
// this endpoint to run a completion of its own choosing — the reason the
// platform removed its generic LLM passthrough.
//
// The context is read here, not supplied by the caller: the requirement body,
// uploaded material filenames, the main chain, the selected stage's four
// blocks, recent requirement comments, the newest workbench-chat comments,
// artifact titles and the names of the agents, squads and people involved.
// Document bodies and attachment contents are never read.
//
// An unconfigured deployment gets `{"available": false, "reason": …}` with a
// 200 — the page then falls back to the plain comment thread instead of
// failing. A caller who is not a member of the workspace gets a 403 before any
// context is read.
package workbench

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/requirementmgmt"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// assistantModel is fixed server-side: the empty string means the deployment's
// configured assist model, which llm.Client resolves on its own. A request
// cannot name a model, a system prompt, a temperature or a token budget.
const assistantModel = ""

// maxCompletionTokens bounds one reply. The answer is a short JSON object, not
// an essay, and the caller's own timeout bounds the wait.
const maxCompletionTokens int64 = 2000

// defaultReplyTimeout bounds one reply end to end. Reasoning-capable models
// (e.g. glm-5.3-flash) can take 30–100s for a workbench answer or extraction,
// so the budget leaves room for them. The Web entry's rewrite proxy timeout
// (apps/web/next.config.ts experimental.proxyTimeout) and the client request
// timeouts in the research workbench must stay above this value so a slow
// model gets a structured timeout reply instead of a bare 500 or an abort.
const defaultReplyTimeout = 100 * time.Second

// maxMessageRunes caps the question a caller may ask. The endpoint is a
// workbench assistant, not a document ingestion path.
const maxMessageRunes = 4000

// conversationLimit is how many workbench-chat comments the model sees.
const conversationLimit = 20

// markerCommentLimit caps the timeline window the flow facts are read from.
// The facts (gate approvals, artifacts, returns) are older than the
// conversation, so they need a wider window than conversationLimit; the cap is
// defensive, not a product rule.
const markerCommentLimit = 500

// Reasons the page shows when the assistant cannot answer. They are product
// copy, not diagnostics: the page falls back to the comment thread and says why.
const (
	reasonModelUnconfigured = "服务端未配置模型，助手不可用"
	reasonModelTimeout      = "模型响应超时"
	reasonUpstreamFailed    = "助手暂时不可用"
	reasonBadModelOutput    = "助手返回的内容无法解析"
)

// HandlerRef names a handler a workflow column or squad roster points at:
// kind is agent, squad or member, and id is that row's UUID.
type HandlerRef struct {
	Kind string `json:"kind"`
	ID   string `json:"id"`
}

// Actor is the authenticated caller an upstream handler resolved. Membership
// is not established here: the endpoint checks it itself so that a non-member
// gets a 403 rather than the workspace middleware's 404.
type Actor struct {
	UserID      pgtype.UUID
	WorkspaceID pgtype.UUID
}

// Endpoint answers workbench questions. Store and Model are injected so the
// upstream handler can build one from its own query handle and LLM client
// without this package importing the packages it is called from.
type Endpoint struct {
	Store Store
	Model Model
	// Timeout bounds one reply; zero uses defaultReplyTimeout.
	Timeout time.Duration
	// ProjectGuard optionally checks the project's visibility for
	// project-scoped questions; nil skips the check.
	ProjectGuard ProjectGuard
}

// Request is what the page sends: which requirement issue (or, for the
// project research workbench, which project), which stage or zone the reader
// has selected, and the question. Intent selects the project-only gap
// questions mode; it does not allow a caller to supply a prompt or model.
type Request struct {
	IssueID     string          `json:"issueId"`
	ProjectID   string          `json:"projectId"`
	StageID     string          `json:"stageId"`
	Message     string          `json:"message"`
	Intent      string          `json:"intent"`
	MaterialIDs []string        `json:"materialIds"`
	Context     *RequestContext `json:"context"`

	// issue and project are the ids parsed once at the edge, so nothing
	// downstream handles a raw string that might not be a UUID.
	issue        pgtype.UUID
	project      pgtype.UUID
	materialIDs  []string
	contextScope string
}

// ProjectGuard lets the caller's transport confirm the project is visible to
// the asking member before the project-scoped context is read. It reports
// false after writing its own response.
type ProjectGuard func(w http.ResponseWriter, r *http.Request, workspaceID string, projectID pgtype.UUID) bool

// availableReply and unavailableReply are the two response shapes. They are
// separate types so an unavailable answer can never carry a reply and an
// available one always carries its reply. The optional analysis draft fields
// are only present for requirement-analysis replies.
type availableReply struct {
	Available            bool                                 `json:"available"`
	Reply                string                               `json:"reply"`
	ScopeDraft           []string                             `json:"scopeDraft,omitempty"`
	ExclusionDraft       []string                             `json:"exclusionDraft,omitempty"`
	OQSuggestions        []oqSuggestion                       `json:"oqSuggestions,omitempty"`
	KnowledgeSuggestions []knowledgeSuggestion                `json:"knowledgeSuggestions,omitempty"`
	SplitSuggestions     []requirementmgmt.SplitChildProposal `json:"splitSuggestions,omitempty"`
	SplitProblems        []string                             `json:"splitProblems,omitempty"`
}

type knowledgeSuggestion struct {
	ID                  string   `json:"id"`
	CategoryKey         string   `json:"categoryKey,omitempty"`
	Title               string   `json:"title"`
	Content             string   `json:"content,omitempty"`
	Source              string   `json:"source,omitempty"`
	RelatedRequirements []string `json:"relatedRequirements,omitempty"`
	Kind                string   `json:"kind,omitempty"`
	Conflict            bool     `json:"conflict,omitempty"`
	ConflictReason      string   `json:"conflictReason,omitempty"`
}

const maxKnowledgeSuggestions = 10
const maxSplitSuggestions = 12

type oqSuggestion struct {
	ID       string `json:"id"`
	Decision string `json:"decision"`
	Owner    string `json:"owner"`
}

type unavailableReply struct {
	Available bool   `json:"available"`
	Reason    string `json:"reason"`
	// Retryable tells the client whether replaying the same request can
	// succeed without changing anything else. A model timeout or an upstream
	// failure is retryable; an unconfigured model or unusable output is not.
	Retryable bool `json:"retryable,omitempty"`
}

func retryableReason(reason string) bool {
	return reason == reasonModelTimeout || reason == reasonUpstreamFailed
}

func unavailableReplyFor(reason string) unavailableReply {
	return unavailableReply{
		Reason:    reason,
		Retryable: retryableReason(reason),
	}
}

// modelFailureReason maps a model call error to the product reason. A context
// deadline means this endpoint's own budget ran out; anything else is an
// upstream failure. Both stay HTTP 200 so the Web proxy never turns them into
// a bare 500.
func modelFailureReason(err error, ctx context.Context) string {
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return reasonModelTimeout
	}
	return reasonUpstreamFailed
}

// Reply answers one workbench question.
//
// Order matters: identity and membership are settled before anything is read,
// and an unconfigured model short-circuits before the context is loaded, so a
// self-hosted deployment without MULTICA_LLM_* spends nothing on the request.
func (e Endpoint) Reply(w http.ResponseWriter, r *http.Request, actor Actor) {
	request, ok := decodeRequest(w, r)
	if !ok {
		return
	}

	if _, err := e.Store.GetMemberByUserAndWorkspace(r.Context(), db.GetMemberByUserAndWorkspaceParams{
		UserID:      actor.UserID,
		WorkspaceID: actor.WorkspaceID,
	}); err != nil {
		if !errors.Is(err, pgx.ErrNoRows) {
			slog.Warn("workbench assistant membership lookup failed", "error", err)
			writeError(w, http.StatusInternalServerError, "failed to verify workspace membership")
			return
		}
		writeError(w, http.StatusForbidden, "not a member of this workspace")
		return
	}

	if e.Model == nil || !e.Model.Enabled() {
		writeJSON(w, http.StatusOK, unavailableReplyFor(reasonModelUnconfigured))
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), e.timeout())
	defer cancel()
	r = r.WithContext(ctx)

	if request.Intent == IntentGapQuestions {
		e.answerGapQuestions(w, r, request, actor)
		return
	}
	if request.Intent == IntentExtractDrafts {
		e.replyExtractDraftsIntent(w, r, request, actor)
		return
	}
	if request.Intent == IntentAuto {
		e.replyAutoIntent(w, r, request, actor)
		return
	}
	if !request.issue.Valid {
		e.replyProject(w, r, request, actor)
		return
	}

	facts, err := loadFacts(r.Context(), e.Store, actor.WorkspaceID, request.issue, request.StageID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "issue not found")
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
	var analysis analysisFacts
	promptText := facts.prompt(request.Message)
	system := systemPrompt
	if isAnalysis {
		loaded, err := loadAnalysisFacts(r.Context(), e.Store, actor.WorkspaceID, facts, facts.commentContents)
		if err != nil {
			slog.Warn("workbench assistant analysis context failed", "issue_id", request.IssueID, "error", err)
			writeError(w, http.StatusInternalServerError, "failed to read the workbench context")
			return
		}
		analysis = loaded
		promptText = analysis.prompt(request.Message)
		system = analysisSystemPrompt
	}

	raw, err := e.Model.GenerateJSON(ctx, assistantModel, system, promptText, 0, maxCompletionTokens)
	if err != nil {
		slog.Warn("workbench assistant model call failed", "issue_id", request.IssueID, "error", err)
		writeJSON(w, http.StatusOK, unavailableReplyFor(modelFailureReason(err, ctx)))
		return
	}

	reply, ok := parseModelReply(raw)
	if !ok {
		slog.Warn("workbench assistant model output was unusable", "issue_id", request.IssueID)
		writeJSON(w, http.StatusOK, unavailableReplyFor(reasonBadModelOutput))
		return
	}
	answer := availableReply{Available: true, Reply: reply}
	if isAnalysis {
		extras := parseAnalysisExtras(raw)
		answer.ScopeDraft = extras.ScopeDraft
		answer.ExclusionDraft = extras.ExclusionDraft
		answer.OQSuggestions = extras.OQSuggestions
		answer.KnowledgeSuggestions = extras.KnowledgeSuggestions
		answer.SplitSuggestions, answer.SplitProblems = validateSplitSuggestions(analysis, extras.SplitSuggestions)
	}
	writeJSON(w, http.StatusOK, answer)
}

// replyProject answers a question scoped to a project's knowledge base: the
// project's parsed materials and six-category knowledge entries are the only
// facts the model sees.
func (e Endpoint) replyProject(w http.ResponseWriter, r *http.Request, request Request, actor Actor) {
	workspaceID := util.UUIDToString(actor.WorkspaceID)
	if e.ProjectGuard != nil && !e.ProjectGuard(w, r, workspaceID, request.project) {
		return
	}
	e.writeProjectQuestionReply(w, r, request, actor)
}

type projectAnswerOutcome struct {
	available bool
	reason    string
	answer    projectAvailableReply
}

func (e Endpoint) writeProjectQuestionReply(w http.ResponseWriter, r *http.Request, request Request, actor Actor) {
	outcome, err := e.answerProjectQuestion(r.Context(), request, actor)
	if err != nil {
		writeProjectLookupError(w, err, "failed to read the workbench context")
		return
	}
	if !outcome.available {
		writeJSON(w, http.StatusOK, unavailableReplyFor(outcome.reason))
		return
	}
	writeJSON(w, http.StatusOK, outcome.answer)
}

// answerProjectQuestion runs one project-scoped answer with optional material
// scope filtering. It assumes membership and visibility were already checked.
func (e Endpoint) answerProjectQuestion(rctx context.Context, request Request, actor Actor) (projectAnswerOutcome, error) {
	project, err := e.Store.GetProjectInWorkspace(rctx, db.GetProjectInWorkspaceParams{
		ID:          request.project,
		WorkspaceID: actor.WorkspaceID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return projectAnswerOutcome{}, errProjectNotFound
		}
		slog.Warn("workbench assistant project lookup failed", "project_id", request.ProjectID, "error", err)
		return projectAnswerOutcome{}, err
	}

	facts, err := loadProjectFacts(rctx, e.Store, actor.WorkspaceID, request.project, project.Title, request.StageID, request.materialIDs)
	if err != nil {
		if errors.Is(err, errMaterialNotFound) {
			return projectAnswerOutcome{}, errMaterialNotFound
		}
		slog.Warn("workbench assistant project context failed", "project_id", request.ProjectID, "error", err)
		return projectAnswerOutcome{}, err
	}

	timeout := e.Timeout
	if timeout <= 0 {
		timeout = defaultReplyTimeout
	}
	ctx, cancel := context.WithTimeout(rctx, timeout)
	defer cancel()

	raw, err := e.Model.GenerateJSON(ctx, assistantModel, projectSystemPromptForStage(request.StageID), facts.prompt(request.Message), 0, maxCompletionTokens)
	if err != nil {
		slog.Warn("workbench assistant model call failed", "project_id", request.ProjectID, "error", err)
		return projectAnswerOutcome{available: false, reason: modelFailureReason(err, ctx)}, nil
	}

	parsed, ok := parseProjectReply(raw, facts)
	if !ok {
		slog.Warn("workbench assistant model output was unusable", "project_id", request.ProjectID)
		return projectAnswerOutcome{available: false, reason: reasonBadModelOutput}, nil
	}
	return projectAnswerOutcome{
		available: true,
		answer: projectAvailableReply{
			Available:          true,
			Reply:              parsed.Reply,
			Grounded:           parsed.Grounded,
			Citations:          parsed.Citations,
			SuggestedQuestions: parsed.SuggestedQuestions,
		},
	}, nil
}

// parseAnalysisExtras reads the optional G2 draft fields from an analysis
// model reply. Missing or malformed extras are ignored; the reply itself
// still stands.
func parseAnalysisExtras(raw string) availableReply {
	var parsed struct {
		ScopeDraft           []string                             `json:"scopeDraft"`
		ExclusionDraft       []string                             `json:"exclusionDraft"`
		OQSuggestions        []oqSuggestion                       `json:"oqSuggestions"`
		KnowledgeSuggestions []knowledgeSuggestion                `json:"knowledgeSuggestions"`
		SplitSuggestions     []requirementmgmt.SplitChildProposal `json:"splitSuggestions"`
	}
	if err := json.Unmarshal([]byte(raw), &parsed); err != nil {
		return availableReply{}
	}
	trimList := func(values []string) []string {
		out := make([]string, 0, len(values))
		for _, value := range values {
			if trimmed := strings.TrimSpace(value); trimmed != "" {
				out = append(out, trimmed)
			}
		}
		return out
	}
	extras := availableReply{
		ScopeDraft:     trimList(parsed.ScopeDraft),
		ExclusionDraft: trimList(parsed.ExclusionDraft),
	}
	for _, suggestion := range parsed.OQSuggestions {
		id := strings.TrimSpace(suggestion.ID)
		decision := strings.TrimSpace(suggestion.Decision)
		if id == "" || decision == "" {
			continue
		}
		extras.OQSuggestions = append(extras.OQSuggestions, oqSuggestion{
			ID: id, Decision: decision, Owner: strings.TrimSpace(suggestion.Owner),
		})
	}
	for _, suggestion := range parsed.KnowledgeSuggestions {
		if len(extras.KnowledgeSuggestions) >= maxKnowledgeSuggestions {
			break
		}
		id := strings.TrimSpace(suggestion.ID)
		title := strings.TrimSpace(suggestion.Title)
		content := strings.TrimSpace(suggestion.Content)
		if title == "" || (id == "" && content == "") {
			continue
		}
		related := make([]string, 0, len(suggestion.RelatedRequirements))
		for _, value := range suggestion.RelatedRequirements {
			if trimmed := strings.TrimSpace(value); trimmed != "" {
				related = append(related, trimmed)
			}
		}
		extras.KnowledgeSuggestions = append(extras.KnowledgeSuggestions, knowledgeSuggestion{
			ID:                  id,
			CategoryKey:         strings.TrimSpace(suggestion.CategoryKey),
			Title:               title,
			Content:             content,
			Source:              strings.TrimSpace(suggestion.Source),
			RelatedRequirements: related,
			Kind:                strings.TrimSpace(suggestion.Kind),
			Conflict:            suggestion.Conflict,
			ConflictReason:      strings.TrimSpace(suggestion.ConflictReason),
		})
	}
	for _, suggestion := range parsed.SplitSuggestions {
		if len(extras.SplitSuggestions) >= maxSplitSuggestions {
			break
		}
		extras.SplitSuggestions = append(extras.SplitSuggestions, suggestion)
	}
	return extras
}

// parseModelReply turns the model's JSON into the reply text. It reports false
// when there is no usable reply at all.
func parseModelReply(raw string) (string, bool) {
	var parsed struct {
		Reply string `json:"reply"`
	}
	if err := json.Unmarshal([]byte(raw), &parsed); err != nil {
		return "", false
	}
	reply := strings.TrimSpace(parsed.Reply)
	if reply == "" {
		return "", false
	}
	return reply, true
}

// decodeRequest reads the body and rejects a question the endpoint will not
// forward. It reports false after writing the response.
func decodeRequest(w http.ResponseWriter, r *http.Request) (Request, bool) {
	var request Request
	if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return Request{}, false
	}
	request.IssueID = strings.TrimSpace(request.IssueID)
	request.ProjectID = strings.TrimSpace(request.ProjectID)
	request.StageID = strings.TrimSpace(request.StageID)
	request.Message = strings.TrimSpace(request.Message)
	request.Intent = strings.ToLower(strings.TrimSpace(request.Intent))
	switch request.Intent {
	case "", "question":
		request.Intent = IntentQuestion
	case IntentGapQuestions, IntentExtractDrafts, IntentAuto:
	default:
		writeError(w, http.StatusBadRequest, "unknown intent")
		return Request{}, false
	}
	if request.Context != nil {
		request.Context.Scope = strings.TrimSpace(request.Context.Scope)
		request.Context.EntryID = strings.TrimSpace(request.Context.EntryID)
	}
	if request.Intent == IntentGapQuestions {
		return decodeGapRequest(w, request)
	}
	if request.Intent == IntentExtractDrafts || request.Intent == IntentAuto {
		request, ok := decodeProjectIntentRequest(w, request, request.Intent)
		if !ok {
			return Request{}, false
		}
		if request.Intent == IntentAuto && request.Message == "" {
			writeError(w, http.StatusBadRequest, "message is required")
			return Request{}, false
		}
		if request.MaterialIDs != nil && len(request.MaterialIDs) == 0 {
			writeError(w, http.StatusBadRequest, "materialIds must not be empty")
			return Request{}, false
		}
		return normalizeRequestContext(w, request)
	}
	if request.IssueID == "" && request.ProjectID == "" {
		writeError(w, http.StatusBadRequest, "issueId or projectId is required")
		return Request{}, false
	}
	if request.IssueID != "" {
		issueID, err := util.ParseUUID(request.IssueID)
		if err != nil {
			writeError(w, http.StatusBadRequest, "issueId must be a UUID")
			return Request{}, false
		}
		request.issue = issueID
	}
	if request.ProjectID != "" {
		projectID, err := util.ParseUUID(request.ProjectID)
		if err != nil {
			writeError(w, http.StatusBadRequest, "projectId must be a UUID")
			return Request{}, false
		}
		request.project = projectID
	}
	if request.Message == "" {
		writeError(w, http.StatusBadRequest, "message is required")
		return Request{}, false
	}
	if utf8.RuneCountInString(request.Message) > maxMessageRunes {
		writeError(w, http.StatusBadRequest, "message is too long")
		return Request{}, false
	}
	if request.project.Valid {
		if request.MaterialIDs != nil && len(request.MaterialIDs) == 0 {
			writeError(w, http.StatusBadRequest, "materialIds must not be empty")
			return Request{}, false
		}
		return normalizeRequestContext(w, request)
	}
	return request, true
}

// decodeGapRequest validates the project-scoped gap-questions mode. A caller
// names only the project and an optional material scope: no question text is
// accepted into the prompt.
func decodeGapRequest(w http.ResponseWriter, request Request) (Request, bool) {
	if request.ProjectID == "" {
		writeError(w, http.StatusBadRequest, "projectId is required")
		return Request{}, false
	}
	if request.IssueID != "" {
		writeError(w, http.StatusBadRequest, "issueId is not supported for gap_questions")
		return Request{}, false
	}
	projectID, err := util.ParseUUID(request.ProjectID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "projectId must be a UUID")
		return Request{}, false
	}
	request.project = projectID
	request.IssueID = ""
	request.Message = ""
	request.StageID = ""
	if request.MaterialIDs != nil && len(request.MaterialIDs) == 0 {
		writeError(w, http.StatusBadRequest, "materialIds must not be empty")
		return Request{}, false
	}
	return normalizeRequestContext(w, request)
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(body); err != nil {
		slog.Warn("workbench assistant response write failed", "error", err)
	}
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}
