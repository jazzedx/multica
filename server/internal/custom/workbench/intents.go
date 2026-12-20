package workbench

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/multica-ai/multica/server/internal/util"
)

// Intent routing for the unified research workbench conversation. A caller
// sends one of: question (legacy), auto (natural language / compound),
// extract_drafts or gap_questions. The server owns the prompts, model and
// context projection, so an intent only selects a fixed capability.
const (
	IntentAuto          = "auto"
	IntentQuestion      = "question"
	IntentExtractDrafts = "extract_drafts"
	IntentSpecDraft     = "spec_draft"
)

const (
	maxAssistantSteps = 3
)

// RequestContext is the resolved conversation context sent by the page:
// selected materials > currently previewed material > global project
// knowledge base. MaterialIDs is the effective, ordered scope derived from
// the caller's current selection or preview.
type RequestContext struct {
	Scope             string   `json:"scope"`
	MaterialIDs       []string `json:"materialIds"`
	PreviewMaterialID string   `json:"previewMaterialId"`
	EntryID           string   `json:"entryId"`
}

// assistantResult is one generative-UI result block inside a unified reply.
type assistantResult struct {
	Kind      string            `json:"kind"`
	Available bool              `json:"available"`
	Reason    string            `json:"reason,omitempty"`
	Retryable bool              `json:"retryable,omitempty"`
	Entries   []draftItem       `json:"entries,omitempty"`
	Questions []gapQuestionItem `json:"questions,omitempty"`
}

// assistantIntentAvailableReply is the unified /assistant response shape.
// The legacy top-level Entries/Questions fields stay populated for older
// clients; new clients read intent + results.
type assistantIntentAvailableReply struct {
	Available          bool                       `json:"available"`
	Intent             string                     `json:"intent"`
	Reply              string                     `json:"reply"`
	Grounded           *bool                      `json:"grounded,omitempty"`
	Citations          []projectCitation          `json:"citations,omitempty"`
	SuggestedQuestions []projectSuggestedQuestion `json:"suggestedQuestions,omitempty"`
	Entries            []draftItem                `json:"entries,omitempty"`
	Questions          []gapQuestionItem          `json:"questions,omitempty"`
	Results            []assistantResult          `json:"results"`
}

var (
	errProjectNotFound      = errors.New("project not found")
	errMaterialNotFound     = errors.New("material not found")
	errKnowledgeBaseUnavail = errors.New("knowledge base unavailable")
)

// normalizeRequestContext resolves the effective material scope for a
// request. It returns false after writing the 400 response.
func normalizeRequestContext(w http.ResponseWriter, request Request) (Request, bool) {
	var rawIDs []string
	scope := ""
	previewID := ""
	hasExplicitContext := request.Context != nil
	if hasExplicitContext {
		scope = strings.ToLower(strings.TrimSpace(request.Context.Scope))
		previewID = strings.ToUpper(strings.TrimSpace(request.Context.PreviewMaterialID))
		rawIDs = request.Context.MaterialIDs
	}
	if len(rawIDs) == 0 && len(request.MaterialIDs) > 0 {
		rawIDs = request.MaterialIDs
	}
	if hasExplicitContext && request.Context.MaterialIDs != nil && len(request.Context.MaterialIDs) == 0 &&
		(scope == "" || scope == "selection") && previewID == "" {
		writeError(w, http.StatusBadRequest, "materialIds must not be empty")
		return Request{}, false
	}
	if scope == "" {
		switch {
		case len(rawIDs) > 0:
			scope = "selection"
		case previewID != "":
			scope = "preview"
		case request.project.Valid:
			scope = "global"
		}
	}
	switch scope {
	case "", "global", "selection", "preview":
	default:
		writeError(w, http.StatusBadRequest, "unknown context scope")
		return Request{}, false
	}
	if scope == "global" {
		request.materialIDs = nil
		request.contextScope = "global"
		if hasExplicitContext {
			request.Context.PreviewMaterialID = ""
		}
		return request, true
	}
	if len(rawIDs) == 0 && scope == "preview" && previewID != "" {
		rawIDs = []string{previewID}
	}
	if len(rawIDs) == 0 {
		if scope == "selection" || scope == "preview" {
			writeError(w, http.StatusBadRequest, "material scope is empty")
			return Request{}, false
		}
		return request, true
	}
	if len(rawIDs) > maxDraftMaterials {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("materialIds supports at most %d materials", maxDraftMaterials))
		return Request{}, false
	}
	seen := make(map[string]bool, len(rawIDs))
	normalized := make([]string, 0, len(rawIDs))
	for _, raw := range rawIDs {
		id := strings.ToUpper(strings.TrimSpace(raw))
		if id == "" {
			writeError(w, http.StatusBadRequest, "materialIds must not contain empty values")
			return Request{}, false
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		normalized = append(normalized, id)
	}
	request.materialIDs = normalized
	request.contextScope = scope
	return request, true
}

// decodeProjectIntentRequest validates intents that operate on a project
// only (no requirement issue), matching the existing gap-questions shape.
func decodeProjectIntentRequest(w http.ResponseWriter, request Request, intent string) (Request, bool) {
	if request.ProjectID == "" {
		writeError(w, http.StatusBadRequest, "projectId is required")
		return Request{}, false
	}
	if request.IssueID != "" {
		writeError(w, http.StatusBadRequest, "issueId is not supported for "+intent)
		return Request{}, false
	}
	projectID, err := util.ParseUUID(request.ProjectID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "projectId must be a UUID")
		return Request{}, false
	}
	request.project = projectID
	request.IssueID = ""
	request.StageID = ""
	if request.Message != "" && len([]rune(request.Message)) > maxMessageRunes {
		writeError(w, http.StatusBadRequest, "message is too long")
		return Request{}, false
	}
	return request, true
}

// replyExtractDraftsIntent runs the fixed draft-extraction capability through
// the unified assistant endpoint.
func (e Endpoint) replyExtractDraftsIntent(w http.ResponseWriter, r *http.Request, request Request, actor Actor) {
	if e.ProjectGuard != nil && !e.ProjectGuard(w, r, util.UUIDToString(actor.WorkspaceID), request.project) {
		return
	}
	outcome, err := e.extractDraftsForProject(r.Context(), draftRequest{project: request.project, materialIDs: request.materialIDs}, actor)
	if err != nil {
		writeProjectLookupError(w, err, "failed to read the project knowledge base")
		return
	}
	if !outcome.available {
		writeJSON(w, http.StatusOK, unavailableReplyFor(outcome.reason))
		return
	}
	reply := draftResultReply(outcome.entries)
	writeJSON(w, http.StatusOK, assistantIntentAvailableReply{
		Available: true,
		Intent:    IntentExtractDrafts,
		Reply:     reply,
		Entries:   outcome.entries,
		Results: []assistantResult{{
			Kind:      "drafts",
			Available: true,
			Entries:   outcome.entries,
		}},
	})
}

func draftResultReply(entries []draftItem) string {
	if len(entries) == 0 {
		return "没有提取到新的待确认知识草稿。"
	}
	return fmt.Sprintf("已整理出 %d 条待确认知识草稿，确认后才会写入知识库。", len(entries))
}

func gapResultReply(questions []gapQuestionItem) string {
	if len(questions) == 0 {
		return "未发现新的知识缺口，暂无待追问问题。"
	}
	return fmt.Sprintf("已识别出 %d 条待追问缺口，写入后才会成为 OQ 条目。", len(questions))
}

func writeProjectLookupError(w http.ResponseWriter, err error, message string) {
	switch {
	case errors.Is(err, errProjectNotFound):
		writeError(w, http.StatusNotFound, "project not found")
	case errors.Is(err, errIssueNotFound):
		writeError(w, http.StatusNotFound, "issue not found")
	case errors.Is(err, errMaterialNotFound), errors.Is(err, errGapMaterialNotFound):
		writeError(w, http.StatusNotFound, "material not found")
	default:
		writeError(w, http.StatusInternalServerError, message)
	}
}

type intentStep struct {
	Intent      string   `json:"intent"`
	MaterialIDs []string `json:"materialIds,omitempty"`
}

// classifyAutoIntent resolves a natural-language message into ordered steps.
// Explicit phrasing is routed deterministically; ambiguous free text asks the
// model for a whitelisted plan, degrading to a plain question when the model
// output is unusable.
func (e Endpoint) classifyAutoIntent(rctx context.Context, request Request) []intentStep {
	if steps, ok := ruleIntentSteps(request.Message); ok {
		return steps
	}
	scopeHint := "全局知识库"
	if len(request.materialIDs) > 0 {
		scopeHint = "已选素材：" + strings.Join(request.materialIDs, "、")
	}
	system := `你是项目调研工作台的意图路由器。只输出一个 JSON 对象，不要输出其他文字：
{"steps":[{"intent":"extract_drafts|gap_questions|question"}]}
规则：
- 用户要求整理/提取知识草稿时使用 extract_drafts；
- 用户要求扫描/识别知识缺口、待追问问题时使用 gap_questions；
- 普通问答使用 question；
- 用户提出复合要求时按执行顺序输出最多 3 步（例如先整理草稿再找缺口）；
- 不要输出任何其他字段或解释文字，不要输出 HTML 注释。`
	user := "【用户消息】\n" + request.Message + "\n【当前上下文】\n" + scopeHint + "\n"
	ctx, cancel := context.WithTimeout(rctx, e.timeout())
	defer cancel()
	raw, err := e.Model.GenerateJSON(ctx, assistantModel, system, user, 0, maxCompletionTokens)
	if err != nil {
		return []intentStep{{Intent: IntentQuestion}}
	}
	return parseIntentSteps(raw)
}

func ruleIntentSteps(message string) ([]intentStep, bool) {
	text := strings.ToLower(strings.TrimSpace(message))
	if text == "" {
		return nil, false
	}
	wantsExtract := containsAny(text, "整理", "草稿", "提取", "抽取")
	wantsGap := containsAny(text, "缺口", "待追问", "追问问题", "扫描", "遗漏", "缺失", "还缺")
	wantsQuestion := containsAny(text, "?", "？", "是什么", "是多少", "多久", "如何", "怎么", "为什么", "哪些", "哪个", "能否", "是否")
	switch {
	case wantsExtract && wantsGap:
		return []intentStep{{Intent: IntentExtractDrafts}, {Intent: IntentGapQuestions}}, true
	case wantsExtract:
		return []intentStep{{Intent: IntentExtractDrafts}}, true
	case wantsGap:
		return []intentStep{{Intent: IntentGapQuestions}}, true
	case wantsQuestion:
		return []intentStep{{Intent: IntentQuestion}}, true
	default:
		return nil, false
	}
}

func containsAny(text string, needles ...string) bool {
	for _, needle := range needles {
		if strings.Contains(text, needle) {
			return true
		}
	}
	return false
}

func parseIntentSteps(raw string) []intentStep {
	var parsed struct {
		Steps []struct {
			Intent string `json:"intent"`
		} `json:"steps"`
	}
	if err := json.Unmarshal([]byte(raw), &parsed); err != nil {
		return []intentStep{{Intent: IntentQuestion}}
	}
	steps := make([]intentStep, 0, maxAssistantSteps)
	seen := map[string]bool{}
	for _, item := range parsed.Steps {
		if len(steps) >= maxAssistantSteps {
			break
		}
		intent := strings.ToLower(strings.TrimSpace(item.Intent))
		switch intent {
		case IntentExtractDrafts, IntentGapQuestions, IntentQuestion:
		default:
			continue
		}
		if seen[intent] {
			continue
		}
		seen[intent] = true
		steps = append(steps, intentStep{Intent: intent})
	}
	if len(steps) == 0 {
		return []intentStep{{Intent: IntentQuestion}}
	}
	return steps
}

// replyAutoIntent classifies and runs a natural-language or compound request,
// returning one reply with sequential result cards.
func (e Endpoint) replyAutoIntent(w http.ResponseWriter, r *http.Request, request Request, actor Actor) {
	workspaceID := util.UUIDToString(actor.WorkspaceID)
	if e.ProjectGuard != nil && !e.ProjectGuard(w, r, workspaceID, request.project) {
		return
	}
	steps := e.classifyAutoIntent(r.Context(), request)
	if len(steps) == 1 && steps[0].Intent == IntentQuestion {
		e.writeProjectQuestionReply(w, r, request, actor)
		return
	}

	results := make([]assistantResult, 0, len(steps))
	replies := make([]string, 0, len(steps))
	var topAnswer *projectAvailableReply
	anyAvailable := false
	lastReason := ""
	for _, step := range steps {
		switch step.Intent {
		case IntentExtractDrafts:
			outcome, err := e.extractDraftsForProject(r.Context(), draftRequest{project: request.project, materialIDs: request.materialIDs}, actor)
			if err != nil {
				writeProjectLookupError(w, err, "failed to read the project knowledge base")
				return
			}
			if outcome.available {
				anyAvailable = true
				replies = append(replies, draftResultReply(outcome.entries))
			} else {
				lastReason = outcome.reason
				replies = append(replies, outcome.reason)
			}
			results = append(results, assistantResult{
				Kind:      "drafts",
				Available: outcome.available,
				Reason:    outcome.reason,
				Retryable: !outcome.available && retryableReason(outcome.reason),
				Entries:   outcome.entries,
			})
		case IntentGapQuestions:
			outcome, err := e.answerGapQuestionsForProject(r.Context(), request, actor)
			if err != nil {
				writeProjectLookupError(w, err, "failed to read the project knowledge base")
				return
			}
			if outcome.available {
				anyAvailable = true
				replies = append(replies, gapResultReply(outcome.questions))
			} else {
				lastReason = outcome.reason
				replies = append(replies, outcome.reason)
			}
			results = append(results, assistantResult{
				Kind:      "gap_questions",
				Available: outcome.available,
				Reason:    outcome.reason,
				Retryable: !outcome.available && retryableReason(outcome.reason),
				Questions: outcome.questions,
			})
		case IntentQuestion:
			outcome, err := e.answerProjectQuestion(r.Context(), request, actor)
			if err != nil {
				writeProjectLookupError(w, err, "failed to read the project knowledge base")
				return
			}
			if outcome.available {
				anyAvailable = true
				answer := outcome.answer
				topAnswer = &answer
				replies = append(replies, answer.Reply)
				results = append(results, assistantResult{Kind: "question", Available: true})
			} else {
				lastReason = outcome.reason
				replies = append(replies, outcome.reason)
				results = append(results, assistantResult{
					Kind:      "question",
					Available: false,
					Reason:    outcome.reason,
					Retryable: retryableReason(outcome.reason),
				})
			}
		}
	}
	if !anyAvailable {
		if lastReason == "" {
			lastReason = reasonUpstreamFailed
		}
		writeJSON(w, http.StatusOK, unavailableReplyFor(lastReason))
		return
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
	if len(steps) == 1 && steps[0].Intent == IntentExtractDrafts {
		response.Intent = IntentExtractDrafts
	}
	if len(steps) == 1 && steps[0].Intent == IntentGapQuestions {
		response.Intent = IntentGapQuestions
	}
	if topAnswer != nil {
		grounded := topAnswer.Grounded
		response.Grounded = &grounded
		response.Citations = topAnswer.Citations
		response.SuggestedQuestions = topAnswer.SuggestedQuestions
	}
	writeJSON(w, http.StatusOK, response)
}
