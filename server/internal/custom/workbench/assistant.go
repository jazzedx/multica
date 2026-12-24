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

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/requirementmgmt"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// defaultReplyTimeout bounds one assistant agent run end to end. Workspace
// agent runs routinely take minutes, so the polling side applies this deadline
// and cancels a run that outlives it. The client request timeout must stay
// above it so the poller receives the structured timeout reply first.
const defaultReplyTimeout = 5 * time.Minute

// defaultSubmitTimeout bounds context assembly and task enqueue only. The
// agent run itself keeps the full reply budget so a slow model is polled
// instead of holding the HTTP submit open past a gateway timeout.
const defaultSubmitTimeout = 15 * time.Second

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
	ReasonAssistantUnconfigured    = "助手智能体未配置，助手不可用"
	ReasonAssistantMissing         = "助手智能体不存在或已删除"
	ReasonAssistantDisabled        = "助手智能体未启用或已停用"
	ReasonAssistantNotInvokable    = "当前成员无权调用助手智能体"
	ReasonAssistantRuntimeDown     = "助手智能体运行时离线"
	ReasonAssistantRuntimeOutdated = "助手智能体运行时版本过旧，不支持工作台助手，请升级 Multica CLI 后重试"
	ReasonModelTimeout             = "助手智能体响应超时"
	ReasonAssistantSubmitTimeout   = "助手提交超时，请稍后重试"
	ReasonAgentCancelled           = "助手调用已取消"
	ReasonUpstreamFailed           = "助手暂时不可用"
	ReasonBadModelOutput           = "助手返回的内容无法解析"

	reasonAssistantUnconfigured    = ReasonAssistantUnconfigured
	reasonAssistantMissing         = ReasonAssistantMissing
	reasonAssistantDisabled        = ReasonAssistantDisabled
	reasonAssistantNotInvokable    = ReasonAssistantNotInvokable
	reasonAssistantRuntimeDown     = ReasonAssistantRuntimeDown
	reasonAssistantRuntimeOutdated = ReasonAssistantRuntimeOutdated
	reasonModelTimeout             = ReasonModelTimeout
	reasonAgentCancelled           = ReasonAgentCancelled
	reasonUpstreamFailed           = ReasonUpstreamFailed
	reasonBadModelOutput           = ReasonBadModelOutput

	reasonModelUnconfigured     = "服务端未配置模型，助手不可用"
	reasonAttachmentUnsupported = "当前模型渠道不支持直接解析该附件，请补录正文后重试"
	reasonAttachmentTooLarge    = "附件超出直接解析上限（单份不超过 10 MB、PDF 不超过 100 页或附件过多），请拆分或补录正文后重试"
	reasonAttachmentUnreadable  = "素材附件无法读取或解析失败，请重新上传或补录正文后重试"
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

// Endpoint answers workbench questions. Store and Runner are injected so the
// upstream handler can build one from its own query handle and agent task
// channel without this package importing the packages it is called from.
type Endpoint struct {
	Store Store
	// Runner submits, polls and cancels the workspace assistant agent's runs.
	// Nil leaves the assistant unavailable rather than panicking.
	Runner AgentRunner
	// Model optionally serves the attachment fallback for materials without
	// locally extracted text; nil keeps those materials unavailable.
	Model Model
	// Attachments reads original attachment bytes for materials that have no
	// locally extracted searchable text. Nil keeps the text-only path.
	Attachments AttachmentLoader
	// Timeout bounds one assistant run; zero uses defaultReplyTimeout.
	Timeout time.Duration
	// SubmitTimeout bounds context loading and enqueue for one submission;
	// zero uses defaultSubmitTimeout.
	SubmitTimeout time.Duration
	// ProjectGuard optionally checks the project's visibility for
	// project-scoped questions; nil skips the check.
	ProjectGuard ProjectGuard
}

// Request is what the page sends: which requirement issue (or, for the
// project research workbench, which project), which stage or zone the reader
// has selected, and the question. Intent selects the project-only gap
// questions mode; it does not allow a caller to supply a prompt or model.
type Request struct {
	IssueID       string          `json:"issueId"`
	ProjectID     string          `json:"projectId"`
	StageID       string          `json:"stageId"`
	Message       string          `json:"message"`
	Intent        string          `json:"intent"`
	DraftKind     string          `json:"draftKind"`
	RequirementID string          `json:"requirementId"`
	MaterialIDs   []string        `json:"materialIds"`
	Context       *RequestContext `json:"context"`
	// AgentID is the optional chat-picker selection. The server validates it
	// against the workspace and member before using it; prompt/model stay
	// server-owned and are never accepted from the caller.
	AgentID string `json:"agentId"`
	// ChatSessionID optionally links this assistant turn to one shared chat
	// session (VTX-339): the user message and the terminal reply are written
	// into that session so the docs workbench conversation keeps interoperating
	// with workspace chat. The session must belong to the caller, be active,
	// and be bound to the same agent.
	ChatSessionID string `json:"chatSessionId"`
	// UserMessage is the reader's own text recorded into the linked shared
	// chat session. It never reaches the model: the prompt is still built
	// server-side from Message / the fixed intent, so callers that enrich
	// Message (citations, directives) can keep the transcript human-readable.
	UserMessage string `json:"userMessage"`

	// issue and project are the ids parsed once at the edge, so nothing
	// downstream handles a raw string that might not be a UUID.
	issue        pgtype.UUID
	project      pgtype.UUID
	materialIDs  []string
	contextScope string
	chatSession  pgtype.UUID
	// chatText is the user turn recorded into the shared chat session: the
	// explicit UserMessage when given, else the (trimmed) Message before any
	// decode step clears it.
	chatText string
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
	// Citations and MaterialUsage are only present for requirement-analysis
	// replies: which materials were cited and which stayed unused.
	Citations     []projectCitation `json:"citations,omitempty"`
	MaterialUsage *materialUsage    `json:"materialUsage,omitempty"`
	// RequestID lets the client link the terminal reply to its polling
	// request and to the comment written for that turn.
	RequestID string `json:"requestId,omitempty"`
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
	return reason == reasonModelTimeout || reason == reasonUpstreamFailed || reason == reasonAssistantRuntimeDown || reason == ReasonAssistantSubmitTimeout
}

func (e Endpoint) submitTimeout() time.Duration {
	if e.SubmitTimeout > 0 {
		return e.SubmitTimeout
	}
	return defaultSubmitTimeout
}

func unavailableReplyFor(reason string) unavailableReply {
	return unavailableReply{
		Reason:    reason,
		Retryable: retryableReason(reason),
	}
}

// modelFailureReason maps a submission error to the product reason. A context
// deadline means this endpoint's own budget ran out; anything else is an
// upstream failure. Both stay HTTP 200 so the Web proxy never turns them into
// a bare 500.
func modelFailureReason(err error, ctx context.Context) string {
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return reasonModelTimeout
	}
	return reasonUpstreamFailed
}

// Reply submits one workbench question to the workspace assistant agent.
//
// Order matters: identity and membership are settled before anything is read,
// and an unavailable bound agent short-circuits before the context is loaded,
// so a deployment whose assistant agent is missing or offline spends nothing
// on the request. The response carries the existing available/unavailable
// shape; a queued agent run answers with `pending: true` and a requestId the
// client polls.
func (e Endpoint) Reply(w http.ResponseWriter, r *http.Request, actor Actor) {
	request, ok := decodeRequest(w, r)
	if !ok {
		return
	}

	if _, ok := e.verifyMember(w, r, actor); !ok {
		return
	}
	if request.chatSession.Valid {
		session, err := e.Store.GetChatSessionInWorkspace(r.Context(), db.GetChatSessionInWorkspaceParams{
			ID:          request.chatSession,
			WorkspaceID: actor.WorkspaceID,
		})
		if err != nil {
			writeError(w, http.StatusNotFound, "chat session not found")
			return
		}
		if session.CreatorID != actor.UserID {
			writeError(w, http.StatusForbidden, "chat session is not accessible")
			return
		}
		if session.Status != "active" {
			writeError(w, http.StatusBadRequest, "chat session is archived")
			return
		}
		if !session.AgentID.Valid {
			writeError(w, http.StatusBadRequest, "chat session has no agent")
			return
		}
		sessionAgent := util.UUIDToString(session.AgentID)
		if request.AgentID == "" {
			request.AgentID = sessionAgent
		} else if request.AgentID != sessionAgent {
			writeError(w, http.StatusBadRequest, "agentId does not match the chat session")
			return
		}
		request.ChatSessionID = util.UUIDToString(session.ID)
	}

	agents, unavailable := e.resolveAssistants(r.Context(), actor, requestAssistantKinds(request), request.AgentID)
	if unavailable != nil {
		if unavailable.Reason == ReasonAssistantRuntimeOutdated {
			e.replyOutdatedAssistant(w, r, request, actor)
			return
		}
		writeJSON(w, http.StatusOK, unavailableReplyForReason(*unavailable))
		return
	}

	submitCtx, submitCancel := context.WithTimeout(r.Context(), e.submitTimeout())
	defer submitCancel()
	r = r.WithContext(submitCtx)

	if request.Intent == IntentSpecDraft {
		e.replySpecDraft(w, r, request, actor, agents)
		return
	}
	if request.Intent == IntentImportResources {
		e.submitImportResources(w, r, request, actor, agents)
		return
	}
	switch request.Intent {
	case IntentGapQuestions:
		e.submitGapQuestions(w, r, request, actor, agents, ModeGapExplicit)
		return
	case IntentExtractDrafts:
		e.submitExtractDraftsIntent(w, r, request, actor, agents)
		return
	case IntentAuto:
		e.submitAutoIntent(w, r, request, actor, agents)
		return
	}
	if !request.issue.Valid {
		e.submitProjectQuestion(w, r, request, actor, agents)
		return
	}
	e.submitIssueQuestion(w, r, request, actor, agents)
}

// parseAnalysisExtras reads the optional G2 draft fields, validated citations
// and material usage from an analysis model reply. Missing or malformed extras
// are ignored; the reply itself still stands.
func parseAnalysisExtras(
	raw string,
	facts analysisFacts,
	question string,
	truncation promptTruncation,
) availableReply {
	var parsed struct {
		Reply                string                               `json:"reply"`
		ScopeDraft           []string                             `json:"scopeDraft"`
		ExclusionDraft       []string                             `json:"exclusionDraft"`
		OQSuggestions        []oqSuggestion                       `json:"oqSuggestions"`
		KnowledgeSuggestions []knowledgeSuggestion                `json:"knowledgeSuggestions"`
		SplitSuggestions     []requirementmgmt.SplitChildProposal `json:"splitSuggestions"`
		Citations            json.RawMessage                      `json:"citations"`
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

	catalog := facts.citationCatalog()
	var citationItems []json.RawMessage
	if len(parsed.Citations) > 0 {
		_ = json.Unmarshal(parsed.Citations, &citationItems)
	}
	citations := parseCitations(citationItems, catalog)
	texts := []string{parsed.Reply}
	texts = append(texts, extras.ScopeDraft...)
	texts = append(texts, extras.ExclusionDraft...)
	for _, suggestion := range extras.KnowledgeSuggestions {
		texts = append(texts, suggestion.Title, suggestion.Content, suggestion.Source)
	}
	availableItems := facts.materialContextItems(question)
	usedIDs := materialCitationIDs(citations)
	usedIDs = append(usedIDs, materialIDsReferencedInText(texts, availableItems)...)
	seenCitations := make(map[string]bool, len(citations))
	for _, citation := range citations {
		seenCitations[strings.ToUpper(citation.ID)] = true
	}
	for _, id := range normalizeMaterialUsageIDs(usedIDs, availableItems) {
		key := strings.ToUpper(id)
		if seenCitations[key] || len(citations) >= maxProjectCitations {
			continue
		}
		if canonical, ok := catalog.index[key]; ok {
			citations = append(citations, canonical)
			seenCitations[key] = true
		}
	}
	usage := buildMaterialUsage(availableItems, usedIDs, truncation.truncated, truncation.notes)
	extras.Citations = citations
	extras.MaterialUsage = &usage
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
	request.UserMessage = strings.TrimSpace(request.UserMessage)
	if utf8.RuneCountInString(request.UserMessage) > maxMessageRunes {
		writeError(w, http.StatusBadRequest, "userMessage is too long")
		return Request{}, false
	}
	request.chatText = request.Message
	if request.UserMessage != "" {
		request.chatText = request.UserMessage
	}
	request.Intent = strings.ToLower(strings.TrimSpace(request.Intent))
	request.AgentID = strings.TrimSpace(request.AgentID)
	request.ChatSessionID = strings.TrimSpace(request.ChatSessionID)
	if request.ChatSessionID != "" {
		chatSessionID, err := util.ParseUUID(request.ChatSessionID)
		if err != nil {
			writeError(w, http.StatusBadRequest, "chatSessionId must be a UUID")
			return Request{}, false
		}
		request.chatSession = chatSessionID
	}
	if request.AgentID != "" {
		if _, err := util.ParseUUID(request.AgentID); err != nil {
			writeError(w, http.StatusBadRequest, "agentId must be a UUID")
			return Request{}, false
		}
	}
	switch request.Intent {
	case "", "question":
		request.Intent = IntentQuestion
	case IntentGapQuestions, IntentExtractDrafts, IntentAuto, IntentSpecDraft, IntentImportResources:
	default:
		writeError(w, http.StatusBadRequest, "unknown intent")
		return Request{}, false
	}
	if request.Intent == IntentSpecDraft {
		return decodeSpecRequest(w, request)
	}
	if request.Intent == IntentImportResources {
		return decodeProjectIntentRequest(w, request, request.Intent)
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
		return normalizeRequestContextLimit(w, request, maxQuestionMaterials)
	}
	if request.MaterialIDs != nil && len(request.MaterialIDs) == 0 {
		writeError(w, http.StatusBadRequest, "materialIds must not be empty")
		return Request{}, false
	}
	if request.issue.Valid {
		return normalizeRequestContextLimit(w, request, maxQuestionMaterials)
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
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(body); err != nil {
		slog.Warn("workbench assistant response write failed", "error", err)
	}
}

func writeError(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]string{"error": message})
}
