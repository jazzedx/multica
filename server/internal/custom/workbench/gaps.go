package workbench

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/multica-ai/multica/server/internal/custom/knowledgebase"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// IntentGapQuestions is the assistant request mode that asks the project
// knowledge base to surface unanswered gaps as 待追问 questions. It reuses
// POST /api/workbench/assistant so the existing question/answer contract stays
// untouched; a caller still cannot supply a prompt, a model or a token budget.
const IntentGapQuestions = "gap_questions"

const (
	maxGapMaterialIDs          = 10
	maxGapMaterials            = 20
	maxGapMaterialRunes        = 3000
	maxGapTotalMaterialRunes   = 12000
	maxGapKnowledgeEntries     = 60
	maxGapKnowledgeRunes       = 10000
	maxGapEntryContentRunes    = 400
	maxGapPendingOpenQuestions = 40
	maxGapCompletionTokens     = 3000
	maxGapQuestions            = 8
	maxGapQuestionTitleRunes   = 160
	maxGapQuestionContentRunes = 500
	maxGapQuestionReasonRunes  = 300
	maxGapSources              = 5
)

// gapSystemPrompt is fixed server-side like the other assistant prompts. Only
// facts projected from the project's own knowledge base are added below it.
const gapSystemPrompt = `你是项目调研工作台的「主动追问助手」。你根据项目素材、已有 6 类知识条目和未决待确认问题（OQ），识别知识库中仍然缺失、含糊或待裁决的缺口，生成「待追问问题」供人确认后写入 OQ。

规则：
- 只使用给出的素材与知识条目，不得编造素材内容、知识条目、需求、来源编号或状态。
- 每条待追问问题都必须能对应到给出的真实来源编号（素材 MAT-NNN，知识条目 BP/BR/TM/RL/PN/OQ-NNN）。
- 已存在的未决 OQ 不要重复生成新的问题；如果该 OQ 需要补充，填写该 OQ 的编号到 existingOq 并给出补充内容。
- 已确认的知识条目视为已有结论，不要重新追问已经确认的内容；已废弃的条目只作参考，不要当作现状。
- 状态为「待确认」的条目不是确认结论，引用时要写清其待确认状态。
- 只输出一个 JSON 对象，不要输出任何其他文字，也不要包在代码块里。
- JSON 的形状是：{"questions":[{"title":"...","content":"...","gapType":"...","reason":"...","sources":["MAT-001"],"priority":"high","existingOq":"OQ-001"}]}
- title 是可直接发给客户或业务方的追问问句，简洁明确，不超过 80 字；
- content 说明希望对方补充的信息（可为空）；
- gapType 只能是下面六种之一：
  - missing_rule（缺少业务规则）
  - missing_process（缺少流程步骤）
  - missing_role（缺少角色职责）
  - ambiguous_term（术语或定义含糊）
  - missing_boundary（缺少边界或例外）
  - unresolved_conflict（规则冲突待裁决）
- reason 说明为什么这是缺口、缺少什么依据；
- sources 只能填写上面给出的真实编号，不能为空；priority 只能是 high、medium、low；
- existingOq 只在对应已有未决 OQ 时填写；最多返回 8 条；没有发现新缺口时返回 {"questions":[]}。
- 不要输出任何 HTML 注释或流程标记（例如 <!-- ... -->）。`

type gapMaterialFact struct {
	ID   string
	Name string
	Meta string
	Text string
}

type gapKnowledgeFact struct {
	Category string
	ID       string
	Title    string
	Status   string
	Source   string
	Content  string
}

type gapPendingQuestion struct {
	ID      string
	Title   string
	Content string
	Source  string
	Status  string
}

// gapContext is the bounded, read-only projection of one project the gap
// model sees. allowedIDs is the exact set of ids the model may cite: material
// ids included in the prompt, knowledge entries rendered in the prompt and
// pending OQ ids. Anything else is filtered from the model's answer.
type gapContext struct {
	Materials  []gapMaterialFact
	Knowledge  []gapKnowledgeFact
	PendingOQs []gapPendingQuestion
	allowedIDs map[string]string
}

func (c gapContext) hasUsableMaterial() bool {
	for _, material := range c.Materials {
		if strings.TrimSpace(material.Text) != "" {
			return true
		}
	}
	return false
}

var errGapMaterialNotFound = errors.New("material not found")

func buildGapContext(catalog *knowledgebase.Catalog, scope []string) (gapContext, error) {
	result := gapContext{allowedIDs: map[string]string{}}
	if catalog == nil {
		return result, nil
	}

	materials := catalog.Materials
	if len(scope) > 0 {
		selected := make([]knowledgebase.MaterialDoc, 0, len(scope))
		for _, materialID := range scope {
			found := findMaterial(catalog, materialID)
			if found == nil {
				return gapContext{}, errGapMaterialNotFound
			}
			selected = append(selected, *found)
		}
		materials = selected
	}

	for _, material := range materials {
		if len(result.Materials) >= maxGapMaterials {
			break
		}
		text := strings.TrimSpace(material.SearchableText)
		if text == "" {
			continue
		}
		meta := material.MaterialType + "；来源：" + material.Source + "；采集时间：" + material.CollectedAt + "；处理状态：" + material.Status
		if related := strings.TrimSpace(strings.Join(material.RelatedRequirements, "、")); related != "" {
			meta += "；关联需求：" + related
		}
		result.Materials = append(result.Materials, gapMaterialFact{
			ID:   material.MaterialID,
			Name: material.Name,
			Meta: meta,
			Text: truncateRunes(text, maxGapMaterialRunes),
		})
		result.allowedIDs[strings.ToUpper(material.MaterialID)] = material.MaterialID
	}

	for _, category := range catalog.Knowledge {
		for _, entry := range category.Entries {
			if len(result.Knowledge) >= maxGapKnowledgeEntries {
				break
			}
			status := strings.TrimSpace(entry.Status)
			if status == "" {
				status = "待确认"
			}
			id := strings.TrimSpace(entry.ID)
			if id == "" {
				continue
			}
			result.Knowledge = append(result.Knowledge, gapKnowledgeFact{
				Category: category.Title,
				ID:       id,
				Title:    strings.TrimSpace(entry.Title),
				Status:   status,
				Source:   strings.TrimSpace(entry.Source),
				Content:  truncateRunes(strings.TrimSpace(strings.ReplaceAll(entry.Content, "\n", " ")), maxGapEntryContentRunes),
			})
			result.allowedIDs[strings.ToUpper(id)] = id
		}
	}

	for _, category := range catalog.Knowledge {
		for _, entry := range category.Entries {
			if len(result.PendingOQs) >= maxGapPendingOpenQuestions {
				break
			}
			if !isGapPendingOpenQuestion(entry) {
				continue
			}
			status := strings.TrimSpace(entry.Status)
			if status == "" {
				status = "待确认"
			}
			id := strings.TrimSpace(entry.ID)
			content := strings.TrimSpace(strings.ReplaceAll(entry.Content, "\n", " "))
			result.PendingOQs = append(result.PendingOQs, gapPendingQuestion{
				ID:      id,
				Title:   strings.TrimSpace(entry.Title),
				Content: truncateRunes(content, maxGapEntryContentRunes),
				Source:  strings.TrimSpace(entry.Source),
				Status:  status,
			})
			result.allowedIDs[strings.ToUpper(id)] = id
		}
	}
	return result, nil
}

func isGapPendingOpenQuestion(entry knowledgebase.KnowledgeEntry) bool {
	id := strings.ToUpper(strings.TrimSpace(entry.ID))
	if !strings.HasPrefix(id, "OQ-") {
		return false
	}
	status := strings.TrimSpace(entry.Status)
	return status == "" || status == "待确认"
}

func (c gapContext) prompt(projectTitle string) string {
	var b strings.Builder
	project := strings.TrimSpace(projectTitle)
	if project == "" {
		project = "未命名项目"
	}
	b.WriteString("【项目】" + project + "\n")

	b.WriteString("\n【项目素材】（仅列出含可检索文本的素材）\n")
	if len(c.Materials) == 0 {
		b.WriteString("暂无可用素材。\n")
	}
	remaining := maxGapTotalMaterialRunes
	for _, material := range c.Materials {
		if remaining <= 0 {
			break
		}
		header := "- " + material.ID + " " + material.Name + "（" + material.Meta + "）\n"
		b.WriteString(header)
		remaining -= utf8.RuneCountInString(header)
		if remaining <= 0 {
			break
		}
		text := truncateRunes(material.Text, remaining)
		b.WriteString("  可检索文本：" + strings.ReplaceAll(text, "\n", "\n  ") + "\n")
		remaining -= utf8.RuneCountInString(text)
	}

	b.WriteString("\n【现有 6 类知识条目】（含分类、ID、状态；用于识别已覆盖内容与缺口）\n")
	if len(c.Knowledge) == 0 {
		b.WriteString("知识条目：暂无。\n")
	}
	knowledgeBudget := maxGapKnowledgeRunes
	for _, entry := range c.Knowledge {
		if knowledgeBudget <= 0 {
			break
		}
		line := "- [" + entry.Category + "] " + entry.ID + " " + entry.Title + "（状态：" + entry.Status
		if entry.Source != "" {
			line += "；来源：" + entry.Source
		}
		line += "）"
		if entry.Content != "" {
			line += "：" + entry.Content
		}
		line += "\n"
		line = truncateRunes(line, knowledgeBudget+1)
		knowledgeBudget -= utf8.RuneCountInString(line)
		b.WriteString(line)
	}

	b.WriteString("\n【未决 OQ 列表】（状态为待确认的 OQ；已存在的问题不要重复生成，可标记补充/更新）\n")
	if len(c.PendingOQs) == 0 {
		b.WriteString("暂无未决 OQ。\n")
	}
	for _, oq := range c.PendingOQs {
		line := "- " + oq.ID + " " + oq.Title
		if oq.Content != "" {
			line += "：" + oq.Content
		}
		line += "（状态：" + oq.Status + "）\n"
		b.WriteString(line)
	}
	return b.String()
}

// gapQuestionItem is one structured 待追问 suggestion returned to the browser.
type gapQuestionItem struct {
	Title        string   `json:"title"`
	Content      string   `json:"content"`
	GapType      string   `json:"gapType"`
	Reason       string   `json:"reason"`
	Sources      []string `json:"sources"`
	Priority     string   `json:"priority"`
	ExistingOqID string   `json:"existingOqId,omitempty"`
	Updateable   bool     `json:"updateable,omitempty"`
}

type gapQuestionsAvailableReply struct {
	Available bool              `json:"available"`
	Questions []gapQuestionItem `json:"questions"`
	Intent    string            `json:"intent,omitempty"`
	Reply     string            `json:"reply,omitempty"`
	Results   []assistantResult `json:"results,omitempty"`
}

type gapExtractionOutcome struct {
	available bool
	reason    string
	questions []gapQuestionItem
}

func (e Endpoint) answerGapQuestions(w http.ResponseWriter, r *http.Request, request Request, actor Actor) {
	workspaceID := util.UUIDToString(actor.WorkspaceID)
	if e.ProjectGuard != nil && !e.ProjectGuard(w, r, workspaceID, request.project) {
		return
	}
	outcome, err := e.answerGapQuestionsForProject(r.Context(), request, actor)
	if err != nil {
		writeProjectLookupError(w, err, "failed to read the project knowledge base")
		return
	}
	if !outcome.available {
		writeJSON(w, http.StatusOK, unavailableReply{Reason: outcome.reason})
		return
	}
	questions := outcome.questions
	if questions == nil {
		questions = []gapQuestionItem{}
	}
	writeJSON(w, http.StatusOK, gapQuestionsAvailableReply{
		Available: true,
		Questions: questions,
		Intent:    IntentGapQuestions,
		Reply:     gapResultReply(questions),
		Results: []assistantResult{{
			Kind:      "gap_questions",
			Available: true,
			Questions: questions,
		}},
	})
}

// answerGapQuestionsForProject runs the fixed gap analysis for a validated
// request. Membership and visibility are checked by the caller.
func (e Endpoint) answerGapQuestionsForProject(rctx context.Context, request Request, actor Actor) (gapExtractionOutcome, error) {
	project, err := e.Store.GetProjectInWorkspace(rctx, db.GetProjectInWorkspaceParams{
		ID:          request.project,
		WorkspaceID: actor.WorkspaceID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return gapExtractionOutcome{}, errProjectNotFound
		}
		return gapExtractionOutcome{}, err
	}

	knowledgeStore, ok := e.Store.(knowledgebase.Store)
	if !ok {
		return gapExtractionOutcome{}, errKnowledgeBaseUnavail
	}
	catalog, err := knowledgebase.LoadCatalog(rctx, knowledgeStore, actor.WorkspaceID, util.UUIDToString(request.project), project.Title)
	if err != nil {
		return gapExtractionOutcome{}, err
	}

	gapCtx, err := buildGapContext(catalog, request.materialIDs)
	if err != nil {
		if errors.Is(err, errGapMaterialNotFound) {
			return gapExtractionOutcome{}, errGapMaterialNotFound
		}
		return gapExtractionOutcome{}, err
	}
	if !gapCtx.hasUsableMaterial() {
		return gapExtractionOutcome{available: true, questions: []gapQuestionItem{}}, nil
	}

	ctx, cancel := context.WithTimeout(rctx, e.timeout())
	defer cancel()
	raw, err := e.Model.GenerateJSON(ctx, assistantModel, gapSystemPrompt, gapCtx.prompt(project.Title), 0, maxGapCompletionTokens)
	if err != nil {
		return gapExtractionOutcome{available: false, reason: reasonUpstreamFailed}, nil
	}
	questions, ok := parseGapQuestionReply(raw, gapCtx)
	if !ok {
		return gapExtractionOutcome{available: false, reason: reasonBadModelOutput}, nil
	}
	if questions == nil {
		questions = []gapQuestionItem{}
	}
	return gapExtractionOutcome{available: true, questions: questions}, nil
}

var gapQuestionTypes = map[string]bool{
	"missing_rule":         true,
	"missing_process":      true,
	"missing_role":         true,
	"ambiguous_term":       true,
	"missing_boundary":     true,
	"unresolved_conflict":  true,
}

func normalizeGapTitle(value string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(strings.TrimSpace(value)) {
		if unicode.IsSpace(r) || unicode.IsPunct(r) || unicode.IsSymbol(r) {
			continue
		}
		b.WriteRune(r)
	}
	return b.String()
}

func parseGapQuestionReply(raw string, gapCtx gapContext) ([]gapQuestionItem, bool) {
	var parsed struct {
		Questions []struct {
			Title      string   `json:"title"`
			Content    string   `json:"content"`
			GapType    string   `json:"gapType"`
			Reason     string   `json:"reason"`
			Sources    []string `json:"sources"`
			Priority   string   `json:"priority"`
			ExistingOq string   `json:"existingOq"`
		} `json:"questions"`
	}
	if err := json.Unmarshal([]byte(raw), &parsed); err != nil {
		return nil, false
	}
	if parsed.Questions == nil {
		return nil, false
	}

	pendingByID := map[string]string{}
	pendingByTitle := map[string]string{}
	for _, oq := range gapCtx.PendingOQs {
		upper := strings.ToUpper(strings.TrimSpace(oq.ID))
		if upper == "" {
			continue
		}
		pendingByID[upper] = oq.ID
		if title := normalizeGapTitle(oq.Title); title != "" {
			pendingByTitle[title] = oq.ID
		}
	}

	capacity := len(parsed.Questions)
	if capacity > maxGapQuestions {
		capacity = maxGapQuestions
	}
	questions := make([]gapQuestionItem, 0, capacity)
	seen := map[string]bool{}
	for _, item := range parsed.Questions {
		if len(questions) >= maxGapQuestions {
			break
		}
		gapType := strings.ToLower(strings.TrimSpace(item.GapType))
		if !gapQuestionTypes[gapType] {
			continue
		}
		title := truncateRunes(strings.TrimSpace(item.Title), maxGapQuestionTitleRunes)
		if title == "" {
			continue
		}
		content := truncateRunes(strings.TrimSpace(item.Content), maxGapQuestionContentRunes)
		reason := truncateRunes(strings.TrimSpace(item.Reason), maxGapQuestionReasonRunes)
		if reason == "" && content == "" {
			continue
		}

		sources := make([]string, 0, maxGapSources)
		seenSources := map[string]bool{}
		addSource := func(rawID string) {
			if len(sources) >= maxGapSources {
				return
			}
			canonical, ok := gapCtx.allowedIDs[strings.ToUpper(strings.TrimSpace(rawID))]
			if !ok {
				return
			}
			key := strings.ToUpper(canonical)
			if seenSources[key] {
				return
			}
			seenSources[key] = true
			sources = append(sources, canonical)
		}
		for _, rawSource := range item.Sources {
			addSource(rawSource)
		}

		existingOqID := ""
		if canonical, ok := pendingByID[strings.ToUpper(strings.TrimSpace(item.ExistingOq))]; ok {
			existingOqID = canonical
		}
		if existingOqID == "" {
			if canonical, ok := pendingByTitle[normalizeGapTitle(title)]; ok {
				existingOqID = canonical
			}
		}
		if existingOqID != "" {
			addSource(existingOqID)
		}
		if len(sources) == 0 {
			continue
		}

		priority := strings.ToLower(strings.TrimSpace(item.Priority))
		switch priority {
		case "high", "medium", "low":
		default:
			priority = "medium"
		}

		dedupeKey := "title:" + normalizeGapTitle(title)
		if existingOqID != "" {
			dedupeKey = "existing:" + strings.ToUpper(existingOqID)
		}
		if seen[dedupeKey] {
			continue
		}
		seen[dedupeKey] = true
		questions = append(questions, gapQuestionItem{
			Title:        title,
			Content:      content,
			GapType:      gapType,
			Reason:       reason,
			Sources:      sources,
			Priority:     priority,
			ExistingOqID: existingOqID,
			Updateable:   existingOqID != "",
		})
	}
	if len(parsed.Questions) > 0 && len(questions) == 0 {
		return nil, false
	}
	return questions, true
}
