package workbench

import (
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/multica-ai/multica/server/internal/util"
)

// Intent routing for the unified research workbench conversation. A caller
// sends one of: question (legacy), auto (natural language / compound),
// extract_drafts or gap_questions. The server owns the prompts and context
// projection; an intent only selects a fixed capability. Ambiguous auto
// requests default to a project question without any server-side LLM call.
const (
	IntentAuto            = "auto"
	IntentQuestion        = "question"
	IntentExtractDrafts   = "extract_drafts"
	IntentSpecDraft       = "spec_draft"
	IntentImportResources = "import_resources"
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
	return normalizeRequestContextLimit(w, request, maxDraftMaterials)
}

// normalizeRequestContextLimit is normalizeRequestContext with an explicit
// material cap: question answers may scope more materials than the 10-material
// draft-extraction and gap-question intents.
func normalizeRequestContextLimit(w http.ResponseWriter, request Request, maxMaterials int) (Request, bool) {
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
	limit := maxMaterials
	if hasExplicitContext && request.Context.MaterialIDs != nil {
		// The structured context.selection shape keeps its original
		// 10-material contract; top-level question materialIds use the wider
		// question cap.
		limit = maxDraftMaterials
	}
	if len(rawIDs) > limit {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("materialIds supports at most %d materials", limit))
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
	case errors.Is(err, errKnowledgeBaseUnavail):
		writeError(w, http.StatusInternalServerError, message)
	default:
		writeError(w, http.StatusInternalServerError, message)
	}
}

type intentStep struct {
	Intent      string   `json:"intent"`
	MaterialIDs []string `json:"materialIds,omitempty"`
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
