package workbench

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/knowledgebase"
	"github.com/multica-ai/multica/server/internal/custom/requirementmgmt"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// SpecStageID is the project-scoped stageId the docs workbench's Spec & UED
// Studio sends. The spec_draft intent selects a fixed PRD/UED generation
// prompt over the requirement context, so the caller names only the
// requirement and the draft kind and cannot supply a prompt or a model.
const SpecStageID = "docs.spec"

const (
	DraftKindPRD = "prd"
	DraftKindUED = "ued"
)

const (
	specDraftMaxCompletionTokens int64 = 6000
	specDraftMaxMaterials              = 8
	specDraftMaterialRunes             = 2000
	specDraftTotalMaterialRunes        = 9000
	specDraftMaxKnowledge              = 40
	specDraftKnowledgeRunes            = 1200
	specDraftPRDRunes                  = 12000
	specDraftMaxCitations              = 24
	specDraftMaxPending                = 20
)

// reasonSpecUpstreamMissing is returned when a UED draft is requested but the
// requirement has no registered PRD stage doc to base it on. The page falls
// back to its template draft and tells the user why.
const reasonSpecUpstreamMissing = "未找到上游 PRD 文档"

var (
	errIssueNotFound  = errors.New("issue not found")
	errSpecPRDMissing = errors.New("upstream prd missing")
	specReqIDPattern  = regexp.MustCompile(`^REQ-\d{3,}$`)
)

// specPrdSystemPrompt is fixed server-side: it writes a PRD body that the
// existing G3 precheck parses (REQ blocks, rule refs, Given-When-Then
// acceptance) plus the extra chapters the template cannot author.
const specPrdSystemPrompt = `你是文档工作台的「PRD 撰写助手」。用户要求基于需求、关联素材摘录、范围与排除项、已确认业务知识与拆分项，撰写或修订 PRD 草稿。

规则：
- 只使用给出的项目事实与依据来源；不得编造数据、指标、人名、日期、规则、素材或结论。缺少事实时写「待确认」并说明需要确认什么。
- 状态不是「已确认」的知识条目、未决 OQ 必须标注「待确认」，不得写成已确认结论。
- 必须覆盖【已确认业务知识】中列出的每一条 BR-* 规则：在至少一个 REQ 的 ruleRefs 中列出其 ID，并在说明、交互规则或验收标准中引用。
- 只能引用【可用来源 ID】里出现的编号（素材 MAT-NNN、知识条目 BP/BR/TM/RL/PN/OQ-NNN），不要编造 ID。
- 输出结构：按【拆分项】拆成多个 REQ 区块；每个 REQ 必须包含：标题、优先级（P0/P1/P2）、关联规则（ruleRefs）、说明、核心流程（coreFlow，按步骤列出）、异常流（exceptions）、字段（fields）、交互规则（interactions）、验收标准（acceptance）、非功能六项（nonFunctional：性能 performance、安全 security、可用性 usability、兼容性 compatibility、可观测性 observability、可维护性 maintainability）。
- 验收标准必须逐条使用 Given-When-Then 句式，可验证，并标注来源，例如「Given 申请金额超过 5000，When 点击提交，Then 禁用提交按钮并提示超限（来源：BR-001）」。
- 每条关键事实后标注来源，例如（来源：MAT-001）或（来源：BR-001）。
- 在 citations 中列出实际支撑草稿的来源引用（只能引用可用来源 ID；素材可附逐字 quote）；在 pending 中列出所有「待确认」事项。
- 不要输出任何 HTML 注释或流程标记（例如 <!-- ... -->）。
- 只输出一个 JSON 对象，不要输出任何其他文字，也不要包在代码块里。
- JSON 的形状是：
{"requirements":[{"id":"REQ-001","title":"...","priority":"P1","ruleRefs":["BR-001"],"description":"...","coreFlow":["..."],"exceptions":["..."],"fields":[{"name":"...","control":"...","validation":"...","ruleRefs":["BR-001"]}],"interactions":["..."],"acceptance":["Given ... When ... Then ...（来源：BR-001）"],"nonFunctional":{"performance":"...","security":"...","usability":"...","compatibility":"...","observability":"...","maintainability":"..."},"exceptionsNote":"","pending":["待确认：..."]}],"citations":[{"type":"material","id":"MAT-001","quote":"素材原文片段"}],"pending":["待确认：..."]}`

// specUedSystemPrompt is fixed server-side: it writes a UED body that the
// existing G4 precheck parses (one block per PRD REQ, matching fields and
// interactions, five explicit states) while adding AI-authored state detail.
const specUedSystemPrompt = `你是文档工作台的「UED 交互撰写助手」。用户要求基于已确认 PRD、项目知识库与关联素材摘录撰写 UED 交互草稿。

规则：
- 只使用给出的项目事实与依据来源；不得编造数据、指标、人名、日期、规则、素材或结论。缺少事实时写「待补充」或「待确认」。
- 状态不是「已确认」的知识条目、未决 OQ 必须标注「待确认」，不得写成已确认结论。
- 输出结构：为【上游 PRD】中的每个 REQ 输出一个区块，区块 id 必须与 PRD 的 REQ 编号一致；每个区块必须包含：字段（fields，名称/控件/校验/规则引用需与 PRD 对应）、交互规则（interactions，需覆盖 PRD 的每条交互规则）、验收标准（acceptance，逐条 Given-When-Then）、状态穷举清单（states）。
- 状态穷举清单必须显式给出五种状态：正常（normal）、空状态（empty）、加载中（loading）、异常（error）、边界（boundary）。每种状态写出具体表现；确实不适用时必须写「不适用：理由」，不得留空或只写「待补充」。
- 状态描述结合素材与已确认业务知识，逐条标注来源，例如（来源：MAT-001）或（来源：BR-001）；只能引用【可用来源 ID】里出现过的编号，不要编造 ID。
- 在 citations 中列出实际支撑草稿的来源引用（素材可附逐字 quote）；在 pending 中列出所有「待确认」事项。
- 不要输出任何 HTML 注释或流程标记（例如 <!-- ... -->）。
- 只输出一个 JSON 对象，不要输出任何其他文字，也不要包在代码块里。
- JSON 的形状是：
{"blocks":[{"id":"REQ-001","title":"...","fields":[{"name":"...","control":"...","validation":"...","ruleRefs":["BR-001"]}],"interactions":["..."],"acceptance":["Given ... When ... Then ...（来源：BR-001）"],"states":{"normal":"...","empty":"...","loading":"...","error":"...","boundary":"..."},"sources":["MAT-001","BR-001"],"pending":["待确认：..."]}],"citations":[{"type":"material","id":"MAT-001","quote":"素材原文片段"}],"pending":["待确认：..."]}`

type specCitation struct {
	Type  string `json:"type"`
	ID    string `json:"id"`
	Title string `json:"title,omitempty"`
	Quote string `json:"quote,omitempty"`
}

type specDraftAvailableReply struct {
	Available bool           `json:"available"`
	Kind      string         `json:"kind"`
	Body      string         `json:"body"`
	Citations []specCitation `json:"citations"`
	Pending   []string       `json:"pending"`
}

type specDraftOutcome struct {
	available bool
	reason    string
	body      string
	citations []specCitation
	pending   []string
}

// specAsset is one citable project source: a material or a knowledge entry.
type specAsset struct {
	Type  string
	ID    string
	Title string
	Quote string // searchable text for materials; empty otherwise
}

type specPRDSource struct {
	DocID    string
	Title    string
	Revision int64
	Content  string
}

type specFacts struct {
	ProjectTitle       string
	RequirementID      string
	RequirementTitle   string
	Description        string
	Scope              []string
	Exclusions         []string
	Materials          []knowledgebase.MaterialDoc
	ConfirmedKnowledge []knowledgebase.KnowledgeEntry
	PendingKnowledge   []knowledgebase.KnowledgeEntry
	PRD                *specPRDSource
	assets             map[string]specAsset
}

// decodeSpecRequest validates the fixed spec_draft intent: the caller names
// only the requirement issue, its project, the requirement id and whether a
// PRD or UED draft is wanted. No prompt, model or free text is accepted.
func decodeSpecRequest(w http.ResponseWriter, request Request) (Request, bool) {
	request.DraftKind = strings.ToLower(strings.TrimSpace(request.DraftKind))
	if request.DraftKind != DraftKindPRD && request.DraftKind != DraftKindUED {
		writeError(w, http.StatusBadRequest, "draftKind must be prd or ued")
		return Request{}, false
	}
	request.RequirementID = strings.TrimSpace(request.RequirementID)
	if request.RequirementID == "" {
		writeError(w, http.StatusBadRequest, "requirementId is required")
		return Request{}, false
	}
	if request.IssueID == "" || request.ProjectID == "" {
		writeError(w, http.StatusBadRequest, "issueId and projectId are required")
		return Request{}, false
	}
	issueID, err := util.ParseUUID(request.IssueID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "issueId must be a UUID")
		return Request{}, false
	}
	projectID, err := util.ParseUUID(request.ProjectID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "projectId must be a UUID")
		return Request{}, false
	}
	request.issue = issueID
	request.project = projectID
	request.StageID = SpecStageID
	request.Message = ""
	return request, true
}

// replySpecDraft runs the fixed PRD/UED draft generation intent through the
// workspace assistant agent queue like the other workbench steps.
func (e Endpoint) replySpecDraft(
	w http.ResponseWriter,
	r *http.Request,
	request Request,
	actor Actor,
	agents map[string]AgentRef,
) {
	if e.ProjectGuard != nil && !e.ProjectGuard(w, r, util.UUIDToString(actor.WorkspaceID), request.project) {
		return
	}
	plan, err := e.prepareSpecDraftPlan(r.Context(), request, actor)
	if err != nil {
		if errors.Is(err, errSpecPRDMissing) {
			writeJSON(w, http.StatusOK, unavailableReplyFor(reasonSpecUpstreamMissing))
			return
		}
		writeProjectLookupError(w, err, "failed to read the project knowledge base")
		return
	}
	e.submitPrepared(w, r, actor, agents, submission{
		Mode:          ModeSpecDraft,
		Intent:        IntentSpecDraft,
		Plans:         []stepPlan{plan},
		ChatSessionID: request.ChatSessionID,
		ChatMessage:   request.chatText,
	})
}

func (e Endpoint) prepareSpecDraftPlan(rctx context.Context, request Request, actor Actor) (stepPlan, error) {
	facts, err := e.loadSpecDraftFacts(rctx, request.project, request.issue, request.RequirementID, request.DraftKind, actor)
	if err != nil {
		return stepPlan{}, err
	}
	var system, promptText string
	if request.DraftKind == DraftKindUED {
		system = specUedSystemPrompt
		promptText = facts.uedPrompt()
	} else {
		system = specPrdSystemPrompt
		promptText = facts.prdPrompt()
	}
	return stepPlan{
		Step:          StepSpecDraft,
		Kind:          KindResearchQuestion,
		IssueID:       request.IssueID,
		ProjectID:     request.ProjectID,
		StageID:       request.StageID,
		RequirementID: request.RequirementID,
		DraftKind:     request.DraftKind,
		SystemPrompt:  system,
		UserPrompt:    promptText,
	}, nil
}

func (e Endpoint) loadSpecDraftFacts(
	rctx context.Context,
	projectID pgtype.UUID,
	issueID pgtype.UUID,
	requirementID, draftKind string,
	actor Actor,
) (specFacts, error) {
	project, err := e.Store.GetProjectInWorkspace(rctx, db.GetProjectInWorkspaceParams{
		ID:          projectID,
		WorkspaceID: actor.WorkspaceID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return specFacts{}, errProjectNotFound
		}
		return specFacts{}, err
	}

	issue, err := e.Store.GetIssueInWorkspace(rctx, db.GetIssueInWorkspaceParams{
		ID:          issueID,
		WorkspaceID: actor.WorkspaceID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return specFacts{}, errIssueNotFound
		}
		return specFacts{}, err
	}
	if issue.ProjectID.Valid && issue.ProjectID != projectID {
		return specFacts{}, errIssueNotFound
	}

	knowledgeStore, ok := e.Store.(knowledgebase.Store)
	if !ok {
		return specFacts{}, errKnowledgeBaseUnavail
	}
	catalog, err := knowledgebase.LoadCatalog(rctx, knowledgeStore, actor.WorkspaceID, util.UUIDToString(projectID), project.Title)
	if err != nil {
		return specFacts{}, err
	}

	comments, err := e.Store.ListCommentsForIssue(rctx, db.ListCommentsForIssueParams{
		IssueID:     issue.ID,
		WorkspaceID: actor.WorkspaceID,
		Limit:       markerCommentLimit,
	})
	if err != nil {
		return specFacts{}, err
	}
	commentContents := make([]string, 0, len(comments))
	for _, comment := range comments {
		commentContents = append(commentContents, comment.Content)
	}

	description := ""
	if issue.Description.Valid {
		description = issue.Description.String
	}
	facts := buildSpecFacts(project.Title, requirementID, issue.Title, description, catalog, commentContents)
	if draftKind == DraftKindUED {
		prd, err := loadSpecPRD(rctx, knowledgeStore, actor.WorkspaceID, catalog, requirementID)
		if err != nil {
			return specFacts{}, err
		}
		if prd == nil {
			return specFacts{}, errSpecPRDMissing
		}
		facts.PRD = prd
	}
	return facts, nil
}

func (e Endpoint) parseSpecDraftStep(ctx context.Context, actor Actor, tc TaskContext, raw string) (specDraftOutcome, error) {
	projectID, err := util.ParseUUID(tc.ProjectID)
	if err != nil {
		return specDraftOutcome{}, errProjectNotFound
	}
	issueID, err := util.ParseUUID(tc.IssueID)
	if err != nil {
		return specDraftOutcome{}, errIssueNotFound
	}
	facts, err := e.loadSpecDraftFacts(ctx, projectID, issueID, tc.RequirementID, tc.DraftKind, actor)
	if err != nil {
		if errors.Is(err, errSpecPRDMissing) {
			return specDraftOutcome{available: false, reason: reasonSpecUpstreamMissing}, nil
		}
		return specDraftOutcome{}, err
	}
	if tc.DraftKind == DraftKindUED {
		return parseSpecUedReply(raw, facts), nil
	}
	return parseSpecPrdReply(raw, facts), nil
}

func loadSpecPRD(
	ctx context.Context,
	store knowledgebase.Store,
	workspaceID pgtype.UUID,
	catalog *knowledgebase.Catalog,
	requirementID string,
) (*specPRDSource, error) {
	if catalog == nil {
		return nil, nil
	}
	wanted := strings.ToUpper(strings.TrimSpace(requirementID))
	var chosen *knowledgebase.StageDoc
	for i := range catalog.StageDocs {
		doc := &catalog.StageDocs[i]
		if !strings.EqualFold(strings.TrimSpace(doc.Category), "PRD") || doc.DocID == "" {
			continue
		}
		matched := false
		for _, related := range doc.RelatedRequirements {
			if strings.ToUpper(strings.TrimSpace(related)) == wanted {
				matched = true
				break
			}
		}
		if !matched && wanted != "" && strings.Contains(strings.ToUpper(doc.DocTitle), wanted) {
			matched = true
		}
		if !matched {
			continue
		}
		if chosen == nil || doc.Revision > chosen.Revision {
			chosen = doc
		}
	}
	if chosen == nil {
		return nil, nil
	}
	docUUID, err := util.ParseUUID(chosen.DocID)
	if err != nil {
		return nil, nil
	}
	doc, err := store.GetDoc(ctx, db.GetDocParams{ID: docUUID, WorkspaceID: workspaceID})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, err
	}
	return &specPRDSource{
		DocID:    chosen.DocID,
		Title:    chosen.DocTitle,
		Revision: doc.Revision,
		Content:  doc.Content,
	}, nil
}

func buildSpecFacts(
	projectTitle, requirementID, issueTitle, description string,
	catalog *knowledgebase.Catalog,
	commentContents []string,
) specFacts {
	facts := specFacts{
		ProjectTitle:     strings.TrimSpace(projectTitle),
		RequirementID:    strings.TrimSpace(requirementID),
		RequirementTitle: strings.TrimSpace(issueTitle),
		Description:      strings.TrimSpace(description),
		assets:           map[string]specAsset{},
	}
	decision := requirementmgmt.ParseAnalysisDecision(description, commentContents)
	facts.Scope = decision.Scope
	facts.Exclusions = decision.Exclusions
	if catalog == nil {
		return facts
	}
	trace := requirementmgmt.ParseSourceTrace(description)
	referencedMaterials := map[string]bool{}
	for _, id := range trace.Materials {
		referencedMaterials[strings.ToUpper(strings.TrimSpace(id))] = true
	}
	linkedKnowledge := map[string]bool{}
	for _, id := range trace.Knowledge {
		linkedKnowledge[strings.ToUpper(strings.TrimSpace(id))] = true
	}
	wantedReq := strings.ToUpper(facts.RequirementID)

	for _, material := range catalog.Materials {
		id := strings.ToUpper(strings.TrimSpace(material.MaterialID))
		if id == "" {
			continue
		}
		facts.assets[id] = specAsset{Type: "material", ID: material.MaterialID, Title: material.Name, Quote: material.SearchableText}
		if len(facts.Materials) >= specDraftMaxMaterials || strings.TrimSpace(material.SearchableText) == "" {
			continue
		}
		preferred := referencedMaterials[id]
		for _, related := range material.RelatedRequirements {
			if strings.EqualFold(strings.TrimSpace(related), wantedReq) || strings.EqualFold(strings.TrimSpace(related), facts.RequirementTitle) {
				preferred = true
			}
		}
		if preferred || len(facts.Materials) < 3 {
			facts.Materials = append(facts.Materials, material)
		}
	}
	for _, category := range catalog.Knowledge {
		for _, entry := range category.Entries {
			id := strings.ToUpper(strings.TrimSpace(entry.ID))
			if id == "" {
				continue
			}
			kind := "knowledge"
			if strings.HasPrefix(id, "OQ-") {
				kind = "open_question"
			}
			facts.assets[id] = specAsset{Type: kind, ID: entry.ID, Title: entry.Title}
			if strings.TrimSpace(entry.Status) == "已废弃" {
				continue
			}
			related := linkedKnowledge[id]
			for _, requirement := range entry.RelatedRequirements {
				if strings.EqualFold(strings.TrimSpace(requirement), wantedReq) || strings.EqualFold(strings.TrimSpace(requirement), facts.RequirementTitle) {
					related = true
				}
			}
			if strings.TrimSpace(entry.Status) == "已确认" {
				if len(facts.ConfirmedKnowledge) < specDraftMaxKnowledge || related {
					facts.ConfirmedKnowledge = append(facts.ConfirmedKnowledge, entry)
				}
				continue
			}
			if len(facts.PendingKnowledge) < specDraftMaxKnowledge || related {
				facts.PendingKnowledge = append(facts.PendingKnowledge, entry)
			}
		}
	}
	return facts
}

func (f specFacts) writeContext(b *strings.Builder) {
	fmt.Fprintf(b, "【项目】%s\n", fallbackText(f.ProjectTitle, "未命名项目"))
	fmt.Fprintf(b, "【需求】%s %s\n", fallbackText(f.RequirementID, "REQ"), f.RequirementTitle)
	b.WriteString("\n【需求正文】\n")
	if f.Description == "" {
		b.WriteString("暂无需求正文。\n")
	} else {
		b.WriteString(truncateRunes(f.Description, 6000))
		b.WriteString("\n")
	}

	b.WriteString("\n【范围与排除项】\n")
	if len(f.Scope) == 0 {
		b.WriteString("- 范围：缺失（请在草稿中标注待确认）\n")
	} else {
		fmt.Fprintf(b, "- 范围：%s\n", strings.Join(f.Scope, "、"))
	}
	if len(f.Exclusions) == 0 {
		b.WriteString("- 排除项：无或缺失\n")
	} else {
		fmt.Fprintf(b, "- 排除项：%s\n", strings.Join(f.Exclusions, "、"))
	}

	b.WriteString("\n【拆分项】\n")
	if len(f.Scope) == 0 {
		b.WriteString("1. " + fallbackText(f.RequirementTitle, fallbackText(f.RequirementID, "需求")) + "\n")
	} else {
		for index, item := range f.Scope {
			fmt.Fprintf(b, "%d. %s\n", index+1, item)
		}
	}

	b.WriteString("\n【关联素材摘录】\n")
	if len(f.Materials) == 0 {
		b.WriteString("暂无可用素材摘录。\n")
	} else {
		remaining := specDraftTotalMaterialRunes
		for _, material := range f.Materials {
			if remaining <= 0 {
				break
			}
			fmt.Fprintf(b, "- %s《%s》（类型：%s；来源：%s；处理状态：%s）\n", material.MaterialID, material.Name, material.MaterialType, material.Source, material.Status)
			budget := specDraftMaterialRunes
			if remaining < budget {
				budget = remaining
			}
			text := truncateRunes(strings.TrimSpace(material.SearchableText), budget)
			remaining -= utf8.RuneCountInString(text)
			b.WriteString(strings.ReplaceAll(text, "\n", "\n  "))
			b.WriteString("\n")
		}
	}

	b.WriteString("\n【已确认业务知识】\n")
	if len(f.ConfirmedKnowledge) == 0 {
		b.WriteString("暂无已确认知识条目。\n")
	} else {
		for _, entry := range f.ConfirmedKnowledge {
			fmt.Fprintf(b, "- [%s] %s（状态：%s）：%s\n", entry.ID, entry.Title, entry.Status, truncateRunes(knowledgeEntryFactBody(entry), specDraftKnowledgeRunes))
		}
	}
	b.WriteString("\n【待确认知识与未决问题】\n")
	if len(f.PendingKnowledge) == 0 {
		b.WriteString("暂无待确认知识或未决问题。\n")
	} else {
		for _, entry := range f.PendingKnowledge {
			fmt.Fprintf(b, "- [%s] %s（状态：%s）：%s\n", entry.ID, entry.Title, fallbackText(entry.Status, "待确认"), truncateRunes(knowledgeEntryFactBody(entry), specDraftKnowledgeRunes))
		}
	}

	b.WriteString("\n【可用来源 ID】\n")
	ids := sortedKeysFromAssets(f.assets)
	if len(ids) == 0 {
		b.WriteString("暂无可用来源 ID。\n")
	} else {
		b.WriteString(strings.Join(ids, "、"))
		b.WriteString("\n")
	}
}

func (f specFacts) prdPrompt() string {
	var b strings.Builder
	f.writeContext(&b)
	if f.PRD != nil {
		fmt.Fprintf(&b, "\n【已登记 PRD】%s（docId=%s，revision=%d）\n", f.PRD.Title, f.PRD.DocID, f.PRD.Revision)
	}
	fmt.Fprintf(&b, "\n【本次任务】\n为需求 %s %s 撰写 PRD 草稿，只输出规定的 JSON 对象：包含每个拆分项的 REQ 区块（核心流程、异常流、字段、交互规则、逐条 Given-When-Then 验收标准、非功能六项）、citations 与 pending。\n", fallbackText(f.RequirementID, "REQ"), f.RequirementTitle)
	return b.String()
}

func (f specFacts) uedPrompt() string {
	var b strings.Builder
	f.writeContext(&b)
	b.WriteString("\n【上游 PRD】\n")
	if f.PRD == nil {
		b.WriteString("未找到上游 PRD。\n")
	} else {
		fmt.Fprintf(&b, "%s（docId=%s，revision=%d）\n", f.PRD.Title, f.PRD.DocID, f.PRD.Revision)
		b.WriteString(truncateRunes(strings.TrimSpace(f.PRD.Content), specDraftPRDRunes))
		b.WriteString("\n")
	}
	fmt.Fprintf(&b, "\n【本次任务】\n为需求 %s %s 撰写 UED 交互草稿，只输出规定的 JSON 对象：为上游 PRD 的每个 REQ 输出区块（字段、交互规则、逐条 Given-When-Then 验收标准、五态穷举清单）、citations 与 pending。\n", fallbackText(f.RequirementID, "REQ"), f.RequirementTitle)
	return b.String()
}

func sortedKeysFromAssets(assets map[string]specAsset) []string {
	ids := make([]string, 0, len(assets))
	for id := range assets {
		ids = append(ids, id)
	}
	// Stable order: materials then knowledge, each by ID.
	for i := 0; i < len(ids); i++ {
		for j := i + 1; j < len(ids); j++ {
			if specAssetIDLess(assets, ids[j], ids[i]) {
				ids[i], ids[j] = ids[j], ids[i]
			}
		}
	}
	return ids
}

func specAssetIDLess(assets map[string]specAsset, left, right string) bool {
	lt, rt := assets[left].Type, assets[right].Type
	if lt != rt {
		return lt < rt
	}
	return left < right
}

func canonicalSpecIDs(values []string, assets map[string]specAsset, limit int) []string {
	out := make([]string, 0, len(values))
	seen := map[string]bool{}
	for _, raw := range values {
		key := strings.ToUpper(strings.TrimSpace(raw))
		asset, ok := assets[key]
		if !ok || seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, asset.ID)
		if limit > 0 && len(out) >= limit {
			break
		}
	}
	return out
}

func cleanSpecList(values []string, maxItems, maxRunes int) []string {
	out := make([]string, 0, len(values))
	seen := map[string]bool{}
	for _, raw := range values {
		value := truncateRunes(strings.Join(strings.Fields(strings.TrimSpace(raw)), " "), maxRunes)
		if value == "" || seen[value] {
			continue
		}
		seen[value] = true
		out = append(out, value)
		if maxItems > 0 && len(out) >= maxItems {
			break
		}
	}
	return out
}

func cleanSpecPending(values []string) []string {
	pending := cleanSpecList(values, specDraftMaxPending, 300)
	out := make([]string, 0, len(pending))
	for _, item := range pending {
		if strings.HasPrefix(item, "待确认") {
			out = append(out, item)
			continue
		}
		out = append(out, "待确认："+item)
	}
	return out
}

func normalizeSpecCitations(raw []specCitation, assets map[string]specAsset) []specCitation {
	out := make([]specCitation, 0, len(raw))
	seen := map[string]bool{}
	for _, citation := range raw {
		if len(out) >= specDraftMaxCitations {
			break
		}
		key := strings.ToUpper(strings.TrimSpace(citation.ID))
		asset, ok := assets[key]
		if !ok || seen[key] {
			continue
		}
		seen[key] = true
		item := specCitation{Type: asset.Type, ID: asset.ID, Title: asset.Title}
		if asset.Type == "material" {
			quote := strings.TrimSpace(citation.Quote)
			if quote != "" && strings.Contains(asset.Quote, quote) {
				item.Quote = quote
			}
		}
		out = append(out, item)
	}
	return out
}

type specPrdField struct {
	Name       string   `json:"name"`
	Control    string   `json:"control"`
	Validation string   `json:"validation"`
	RuleRefs   []string `json:"ruleRefs"`
}

type specPrdRequirement struct {
	ID            string            `json:"id"`
	Title         string            `json:"title"`
	Priority      string            `json:"priority"`
	RuleRefs      []string          `json:"ruleRefs"`
	Description   string            `json:"description"`
	CoreFlow      []string          `json:"coreFlow"`
	Exceptions    []string          `json:"exceptions"`
	Fields        []specPrdField    `json:"fields"`
	Interactions  []string          `json:"interactions"`
	Acceptance    []string          `json:"acceptance"`
	NonFunctional map[string]string `json:"nonFunctional"`
	Sources       []string          `json:"sources"`
	Pending       []string          `json:"pending"`
}

type specPrdPayload struct {
	Requirements []specPrdRequirement `json:"requirements"`
	Citations    []specCitation       `json:"citations"`
	Pending      []string             `json:"pending"`
}

var specNonFunctionalItems = []struct {
	Key   string
	Label string
}{
	{"performance", "性能"},
	{"security", "安全"},
	{"usability", "可用性"},
	{"compatibility", "兼容性"},
	{"observability", "可观测性"},
	{"maintainability", "可维护性"},
}

func normalizePriority(value string) string {
	switch strings.ToUpper(strings.TrimSpace(value)) {
	case "P0":
		return "P0"
	case "P2":
		return "P2"
	default:
		return "P1"
	}
}

func nextSpecReqID(used map[string]bool, fallback int) string {
	if fallback < 1 {
		fallback = 1
	}
	for index := fallback; ; index++ {
		id := fmt.Sprintf("REQ-%03d", index)
		if !used[id] {
			return id
		}
	}
}

func singleLine(value string, limit int) string {
	return truncateRunes(strings.Join(strings.Fields(strings.TrimSpace(value)), " "), limit)
}

func parseSpecPrdReply(raw string, facts specFacts) specDraftOutcome {
	var payload specPrdPayload
	if err := json.Unmarshal([]byte(raw), &payload); err != nil {
		return specDraftOutcome{available: false, reason: reasonBadModelOutput}
	}
	used := map[string]bool{}
	normalized := make([]specPrdRequirement, 0, len(payload.Requirements))
	pending := append([]string{}, payload.Pending...)
	for index, item := range payload.Requirements {
		title := singleLine(item.Title, 120)
		if title == "" {
			continue
		}
		id := strings.ToUpper(strings.TrimSpace(item.ID))
		if !specReqIDPattern.MatchString(id) || used[id] {
			id = nextSpecReqID(used, index+1)
		}
		used[id] = true
		req := specPrdRequirement{
			ID:            id,
			Title:         title,
			Priority:      normalizePriority(item.Priority),
			RuleRefs:      canonicalSpecIDs(item.RuleRefs, facts.assets, 20),
			Description:   singleLine(item.Description, 2000),
			CoreFlow:      cleanSpecList(item.CoreFlow, 12, 400),
			Exceptions:    cleanSpecList(item.Exceptions, 12, 400),
			Interactions:  cleanSpecList(item.Interactions, 12, 400),
			Acceptance:    cleanSpecList(item.Acceptance, 12, 500),
			NonFunctional: map[string]string{},
			Sources:       canonicalSpecIDs(item.Sources, facts.assets, 20),
			Pending:       cleanSpecPending(item.Pending),
		}
		for _, field := range item.Fields {
			name := singleLine(field.Name, 80)
			if name == "" {
				continue
			}
			req.Fields = append(req.Fields, specPrdField{
				Name:       name,
				Control:    fallbackText(singleLine(field.Control, 60), "文本输入"),
				Validation: singleLine(field.Validation, 160),
				RuleRefs:   canonicalSpecIDs(field.RuleRefs, facts.assets, 10),
			})
			if len(req.Fields) >= 30 {
				break
			}
		}
		for _, spec := range specNonFunctionalItems {
			req.NonFunctional[spec.Key] = fallbackText(singleLine(item.NonFunctional[spec.Key], 240), "待确认")
		}
		pending = append(pending, req.Pending...)
		normalized = append(normalized, req)
		if len(normalized) >= 20 {
			break
		}
	}
	if len(normalized) == 0 {
		return specDraftOutcome{available: false, reason: reasonBadModelOutput}
	}
	citations := normalizeSpecCitations(payload.Citations, facts.assets)
	pendingList := cleanSpecPending(pending)
	return specDraftOutcome{
		available: true,
		body:      renderSpecPrdBody(normalized, citations, pendingList),
		citations: citations,
		pending:   pendingList,
	}
}

func renderSpecPrdBody(requirements []specPrdRequirement, citations []specCitation, pending []string) string {
	var b strings.Builder
	if len(citations) > 0 {
		b.WriteString("## 来源引用\n")
		for _, citation := range citations {
			line := fmt.Sprintf("- %s《%s》（%s）", citation.ID, citation.Title, citation.Type)
			if citation.Quote != "" {
				line += "：" + singleLine(citation.Quote, 200)
			}
			b.WriteString(line + "\n")
		}
		b.WriteString("\n")
	}
	if len(pending) > 0 {
		b.WriteString("## 待确认\n")
		for _, item := range pending {
			b.WriteString("- " + item + "\n")
		}
		b.WriteString("\n")
	}
	for index, req := range requirements {
		if index > 0 {
			b.WriteString("\n")
		}
		fmt.Fprintf(&b, "### %s %s\n", req.ID, req.Title)
		fmt.Fprintf(&b, "- 优先级：%s\n", req.Priority)
		if len(req.RuleRefs) > 0 {
			fmt.Fprintf(&b, "- 关联规则：%s\n", strings.Join(req.RuleRefs, "、"))
		}
		if req.Description != "" {
			fmt.Fprintf(&b, "- 说明：%s\n", req.Description)
		}
		if len(req.CoreFlow) > 0 {
			b.WriteString("- 核心流程：\n")
			for _, item := range req.CoreFlow {
				b.WriteString("  - " + item + "\n")
			}
		}
		if len(req.Exceptions) > 0 {
			b.WriteString("- 异常流：\n")
			for _, item := range req.Exceptions {
				b.WriteString("  - " + item + "\n")
			}
		}
		b.WriteString("- 非功能：\n")
		for _, spec := range specNonFunctionalItems {
			fmt.Fprintf(&b, "  - %s：%s\n", spec.Label, req.NonFunctional[spec.Key])
		}
		if len(req.Sources) > 0 {
			fmt.Fprintf(&b, "- 来源引用：%s\n", strings.Join(req.Sources, "、"))
		}
		if len(req.Fields) > 0 {
			b.WriteString("- 字段：\n")
			for _, field := range req.Fields {
				refs := "—"
				if len(field.RuleRefs) > 0 {
					refs = strings.Join(field.RuleRefs, "、")
				}
				validation := field.Validation
				if validation == "" {
					validation = "—"
				}
				fmt.Fprintf(&b, "  - %s | %s | %s | %s\n", field.Name, field.Control, validation, refs)
			}
		}
		if len(req.Interactions) > 0 {
			b.WriteString("- 交互规则：\n")
			for _, item := range req.Interactions {
				b.WriteString("  - " + item + "\n")
			}
		}
		if len(req.Acceptance) > 0 {
			b.WriteString("- 验收标准：\n")
			for _, item := range req.Acceptance {
				b.WriteString("  - " + item + "\n")
			}
		}
	}
	return strings.TrimRight(b.String(), "\n")
}

type specUedField struct {
	Name       string   `json:"name"`
	Control    string   `json:"control"`
	Validation string   `json:"validation"`
	RuleRefs   []string `json:"ruleRefs"`
}

type specUedBlock struct {
	ID           string            `json:"id"`
	Title        string            `json:"title"`
	Fields       []specUedField    `json:"fields"`
	Interactions []string          `json:"interactions"`
	Acceptance   []string          `json:"acceptance"`
	States       map[string]string `json:"states"`
	Sources      []string          `json:"sources"`
	Pending      []string          `json:"pending"`
}

type specUedPayload struct {
	Blocks    []specUedBlock `json:"blocks"`
	Citations []specCitation `json:"citations"`
	Pending   []string       `json:"pending"`
}

var specUedStates = []struct {
	Key   string
	Label string
}{
	{"normal", "正常"},
	{"empty", "空状态"},
	{"loading", "加载中"},
	{"error", "异常"},
	{"boundary", "边界"},
}

func parseSpecUedReply(raw string, facts specFacts) specDraftOutcome {
	var payload specUedPayload
	if err := json.Unmarshal([]byte(raw), &payload); err != nil {
		return specDraftOutcome{available: false, reason: reasonBadModelOutput}
	}
	used := map[string]bool{}
	blocks := make([]specUedBlock, 0, len(payload.Blocks))
	pending := append([]string{}, payload.Pending...)
	for index, item := range payload.Blocks {
		title := singleLine(item.Title, 120)
		id := strings.ToUpper(strings.TrimSpace(item.ID))
		if title == "" && id == "" {
			continue
		}
		if !specReqIDPattern.MatchString(id) || used[id] {
			id = nextSpecReqID(used, index+1)
		}
		used[id] = true
		if title == "" {
			title = id
		}
		block := specUedBlock{
			ID:           id,
			Title:        title,
			Interactions: cleanSpecList(item.Interactions, 12, 400),
			Acceptance:   cleanSpecList(item.Acceptance, 12, 500),
			States:       map[string]string{},
			Sources:      canonicalSpecIDs(item.Sources, facts.assets, 20),
			Pending:      cleanSpecPending(item.Pending),
		}
		for _, field := range item.Fields {
			name := singleLine(field.Name, 80)
			if name == "" {
				continue
			}
			block.Fields = append(block.Fields, specUedField{
				Name:       name,
				Control:    fallbackText(singleLine(field.Control, 60), "文本输入"),
				Validation: singleLine(field.Validation, 160),
				RuleRefs:   canonicalSpecIDs(field.RuleRefs, facts.assets, 10),
			})
			if len(block.Fields) >= 30 {
				break
			}
		}
		for _, state := range specUedStates {
			block.States[state.Key] = fallbackText(singleLine(item.States[state.Key], 300), "待补充")
		}
		pending = append(pending, block.Pending...)
		blocks = append(blocks, block)
		if len(blocks) >= 20 {
			break
		}
	}
	if len(blocks) == 0 {
		return specDraftOutcome{available: false, reason: reasonBadModelOutput}
	}
	citations := normalizeSpecCitations(payload.Citations, facts.assets)
	pendingList := cleanSpecPending(pending)
	return specDraftOutcome{
		available: true,
		body:      renderSpecUedBody(blocks, citations, pendingList),
		citations: citations,
		pending:   pendingList,
	}
}

func renderSpecUedBody(blocks []specUedBlock, citations []specCitation, pending []string) string {
	var b strings.Builder
	if len(citations) > 0 {
		b.WriteString("## 来源引用\n")
		for _, citation := range citations {
			line := fmt.Sprintf("- %s《%s》（%s）", citation.ID, citation.Title, citation.Type)
			if citation.Quote != "" {
				line += "：" + singleLine(citation.Quote, 200)
			}
			b.WriteString(line + "\n")
		}
		b.WriteString("\n")
	}
	if len(pending) > 0 {
		b.WriteString("## 待确认\n")
		for _, item := range pending {
			b.WriteString("- " + item + "\n")
		}
		b.WriteString("\n")
	}
	for index, block := range blocks {
		if index > 0 {
			b.WriteString("\n")
		}
		fmt.Fprintf(&b, "## %s %s\n", block.ID, block.Title)
		if len(block.Fields) == 0 {
			b.WriteString("- 字段：待补充\n")
		} else {
			for _, field := range block.Fields {
				line := fmt.Sprintf("- 字段：%s（%s", field.Name, field.Control)
				if field.Validation != "" {
					line += "，" + field.Validation
				}
				line += "）"
				if len(field.RuleRefs) > 0 {
					line += " 关联 " + strings.Join(field.RuleRefs, "、")
				}
				b.WriteString(line + "\n")
			}
		}
		for _, interaction := range block.Interactions {
			b.WriteString("- 交互：" + interaction + "\n")
		}
		for _, acceptance := range block.Acceptance {
			b.WriteString("- 验收：" + acceptance + "\n")
		}
		b.WriteString("- 状态覆盖：\n")
		for _, state := range specUedStates {
			fmt.Fprintf(&b, "  - %s：%s\n", state.Label, block.States[state.Key])
		}
		if len(block.Sources) > 0 {
			fmt.Fprintf(&b, "- 来源引用：%s\n", strings.Join(block.Sources, "、"))
		}
	}
	return strings.TrimRight(b.String(), "\n")
}
