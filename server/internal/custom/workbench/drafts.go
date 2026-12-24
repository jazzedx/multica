package workbench

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/knowledgebase"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/llm"
)

// draftSystemPrompt is fixed server-side. A caller can only name the project
// and the material to read; it cannot supply a prompt, a model or a token
// budget, so this stays a material-to-knowledge extraction endpoint rather
// than a general completion proxy.
const draftSystemPrompt = `你是项目调研工作台的「知识草稿提取助手」。你从给定的调研素材中提取可沉淀为项目业务知识的候选条目，供人确认或修订。

规则：
- 只使用【素材】中给出的信息。素材没有提到的不要编造，也不要补充常识性的行业规则。
- 只输出一个 JSON 对象，不要输出任何其他文字，也不要包在代码块里。
- JSON 的形状是：{"entries":[{"category":"...","title":"...","content":"...","source":"..."}]}
- category 只能是下面六个键之一：
  - business_process（业务流程）
  - business_rule（业务规则）
  - business_term（业务术语）
  - role_responsibility（角色与职责）
  - pain_goal（业务痛点与目标）
  - open_question（待确认问题）
- title 简洁明确，不超过 40 字；content 必须自包含、可验证，保留素材中的条件、时限、角色、数字等关键信息。
- source 填写该条内容出自的素材 ID（只能使用【素材】里给出的 MAT-NNN 编号）；只有一份素材时可省略，服务端会校验并强制写入真实来源。
- 如果某条草稿与【已有知识条目】中的某个条目主题相同但口径矛盾，填写 conflictWith 为该条目的 ID（只能使用【已有知识条目】里出现的编号），并在 conflictReason 用一句话说明矛盾点；没有冲突时不要输出这两个字段。
- 每条草稿输出 quote：所依据素材正文中的逐字原文片段，不超过 200 字；不得改写、拼接或省略；找不到原文时留空。
- 输出 confidence：高（原文明确写出）、中（原文可推断）、低（推测）；不确定时省略。
- 可输出 secondaryType（系统 / 数据对象 / 风险，仅业务流程与痛点目标可用）与 flowStage（AS-IS / TO-BE，仅业务流程可用）；不确定时不要输出。
- 素材中明确表达为疑问、待确认或没有结论的内容，归入 open_question。
- 【已有知识条目】只用于避免重复；已被它们覆盖且不矛盾的内容不要再输出。
- 最多返回 12 条；素材没有可提取的新内容时返回 {"entries":[]}。
- 不要输出任何 HTML 注释或流程标记（例如 <!-- ... -->）。`

const (
	maxDraftMaterials           = 10
	maxDraftMaterialRunes       = 12000
	maxDraftTotalMaterialRunes  = 24000
	maxDraftExistingRunes       = 6000
	maxDraftEntries             = 12
	maxDraftTitleRunes          = 120
	maxDraftContentRunes        = 2000
	maxDraftCompletionTokens    = 3000
	maxDraftConflictReasonRunes = 240
	maxDraftQuoteRunes          = 200
)

// draftRequest names the project knowledge base and the material(s) to
// extract drafts from. `materialId` is the original single-material shape;
// `materialIds` extends it to an ordered, de-duplicated scope of up to
// maxDraftMaterials materials. Material ids are the stable MAT-NNN ids, not
// doc UUIDs.
type draftRequest struct {
	ProjectID   string   `json:"projectId"`
	MaterialID  string   `json:"materialId"`
	MaterialIDs []string `json:"materialIds"`
	AgentID     string   `json:"agentId"`

	project     pgtype.UUID
	materialIDs []string
}

type draftItem struct {
	Category       string `json:"category"`
	Title          string `json:"title"`
	Content        string `json:"content"`
	Source         string `json:"source"`
	Quote          string `json:"quote,omitempty"`
	Confidence     string `json:"confidence,omitempty"`
	SecondaryType  string `json:"secondaryType,omitempty"`
	FlowStage      string `json:"flowStage,omitempty"`
	ConflictWith   string `json:"conflictWith,omitempty"`
	ConflictReason string `json:"conflictReason,omitempty"`
}

type draftsAvailableReply struct {
	Available bool        `json:"available"`
	Entries   []draftItem `json:"entries"`
}

// ExtractDrafts answers one extraction request for one or more project
// materials. The model sees only the requested materials' searchable text and
// the existing knowledge entries (for de-duplication); the draft source is
// always a real requested material id, never an unvalidated model-supplied
// value. Drafts are not written here: the client shows them as 待确认 cards
// that a person confirms through the normal doc API.
func (e Endpoint) ExtractDrafts(w http.ResponseWriter, r *http.Request, actor Actor) {
	request, ok := decodeDraftRequest(w, r)
	if !ok {
		return
	}

	if _, ok := e.verifyMember(w, r, actor); !ok {
		return
	}

	// An endpoint built without an agent runner (the direct-model shape used
	// by attachment extraction tests and lightweight deployments) serves both
	// text and attachment materials through the injected model.
	if e.Runner == nil {
		ctx, cancel := context.WithTimeout(r.Context(), e.timeout())
		defer cancel()
		workspaceID := util.UUIDToString(actor.WorkspaceID)
		if e.ProjectGuard != nil && !e.ProjectGuard(w, r, workspaceID, request.project) {
			return
		}
		outcome, err := e.extractDraftsDirect(ctx, actor, request)
		if err != nil {
			writeProjectLookupError(w, err, "failed to read the project knowledge base")
			return
		}
		if !outcome.available {
			writeJSON(w, http.StatusOK, unavailableReplyFor(outcome.reason))
			return
		}
		writeJSON(w, http.StatusOK, draftsAvailableReply{Available: true, Entries: outcome.entries})
		return
	}

	agents, unavailable := e.resolveAssistants(r.Context(), actor, []string{KindKnowledgeDrafts}, request.AgentID)
	outdated := false
	if unavailable != nil {
		if unavailable.Reason != ReasonAssistantRuntimeOutdated {
			writeJSON(w, http.StatusOK, unavailableReplyForReason(*unavailable))
			return
		}
		// The runtime predates workbench assistant support: serve the fixed
		// extraction through the server-side model exactly like the
		// runner-less shape instead of queueing a task it would misread.
		outdated = true
	}

	ctx, cancel := context.WithTimeout(r.Context(), e.timeout())
	defer cancel()
	r = r.WithContext(ctx)

	workspaceID := util.UUIDToString(actor.WorkspaceID)
	if e.ProjectGuard != nil && !e.ProjectGuard(w, r, workspaceID, request.project) {
		return
	}
	prep, err := e.prepareDrafts(ctx, actor.WorkspaceID, request.project, request.materialIDs)
	if err != nil {
		writeProjectLookupError(w, err, "failed to read the project knowledge base")
		return
	}
	if prep.needsDirectModel() || outdated {
		if e.Model == nil || !e.Model.Enabled() {
			reason := reasonModelUnconfigured
			if outdated {
				reason = ReasonAssistantRuntimeOutdated
			}
			writeJSON(w, http.StatusOK, unavailableReplyFor(reason))
			return
		}
		outcome, err := e.extractDraftsFromPrep(ctx, prep)
		if err != nil {
			writeProjectLookupError(w, err, "failed to read the project knowledge base")
			return
		}
		if !outcome.available {
			writeJSON(w, http.StatusOK, unavailableReplyFor(outcome.reason))
			return
		}
		writeJSON(w, http.StatusOK, draftsAvailableReply{Available: true, Entries: outcome.entries})
		return
	}
	e.submitPrepared(w, r, actor, agents, submission{
		Mode:  ModeDraftsEndpoint,
		Plans: []stepPlan{draftPlanFromPrep(util.UUIDToString(request.project), "", request.materialIDs, prep)},
	})
}

// draftPrep is the read-only knowledge-base projection one draft extraction
// sees, kept so the same material scope also validates the agent's output.
type draftPrep struct {
	projectTitle     string
	usable           []knowledgebase.MaterialDoc
	existing         []knowledgebase.KnowledgeEntry
	existingByID     map[string]string
	allowed          map[string]string
	fallbackSource   string
	modelAttachments []ModelAttachment
	attachmentReason string
}

// needsDirectModel reports whether an attachment-only material has to be sent
// directly to the server-side model because no local text layer exists.
func (p draftPrep) needsDirectModel() bool {
	return len(p.modelAttachments) > 0 || (len(p.usable) == 0 && p.attachmentReason != "")
}

func immediateForDrafts(prep draftPrep) string {
	if len(prep.usable) == 0 {
		return ImmediateDrafts
	}
	return ""
}

// draftPlanFromPrep builds the agent-task step plan for one draft extraction
// from the prepared material scope.
func draftPlanFromPrep(projectID, stageID string, materialIDs []string, prep draftPrep) stepPlan {
	plan := stepPlan{
		Step:         StepDrafts,
		Kind:         KindKnowledgeDrafts,
		ProjectID:    projectID,
		StageID:      stageID,
		MaterialIDs:  materialIDs,
		SystemPrompt: draftSystemPrompt,
		UserPrompt:   prep.prompt(),
	}
	if len(prep.usable) == 0 {
		plan.Immediate = ImmediateDrafts
		plan.SystemPrompt = ""
		plan.UserPrompt = ""
	}
	return plan
}

type draftExtractionOutcome struct {
	available bool
	reason    string
	entries   []draftItem
}

// extractDraftsDirect serves the endpoint when it is built without an agent
// runner: the injected model handles both text and attachment materials.
func (e Endpoint) extractDraftsDirect(ctx context.Context, actor Actor, request draftRequest) (draftExtractionOutcome, error) {
	if e.Model == nil || !e.Model.Enabled() {
		return draftExtractionOutcome{available: false, reason: reasonModelUnconfigured}, nil
	}
	prep, err := e.prepareDrafts(ctx, actor.WorkspaceID, request.project, request.materialIDs)
	if err != nil {
		return draftExtractionOutcome{}, err
	}
	return e.extractDraftsFromPrep(ctx, prep)
}

// extractDraftsFromPrep runs the fixed draft prompt and validates the reply
// against the prepared material scope. Attachment-only materials ride along as
// original model attachments when their local text layer was empty.
func (e Endpoint) extractDraftsFromPrep(ctx context.Context, prep draftPrep) (draftExtractionOutcome, error) {
	if len(prep.usable) == 0 {
		if prep.attachmentReason != "" {
			return draftExtractionOutcome{available: false, reason: prep.attachmentReason}, nil
		}
		return draftExtractionOutcome{available: true, entries: []draftItem{}}, nil
	}
	if e.Model == nil || !e.Model.Enabled() {
		return draftExtractionOutcome{available: false, reason: reasonModelUnconfigured}, nil
	}
	raw, err := e.generateDraftsJSON(ctx, prep.projectTitle, prep.usable, prep.existing, prep.modelAttachments)
	if err != nil {
		if errors.Is(err, llm.ErrUnsupportedAttachment) && len(prep.modelAttachments) > 0 {
			textOnly := make([]knowledgebase.MaterialDoc, 0, len(prep.usable))
			for _, material := range prep.usable {
				if strings.TrimSpace(material.SearchableText) != "" {
					textOnly = append(textOnly, material)
				}
			}
			if len(textOnly) > 0 && len(textOnly) < len(prep.usable) {
				allowed := make(map[string]string, len(textOnly))
				for _, material := range textOnly {
					allowed[strings.ToUpper(material.MaterialID)] = material.MaterialID
				}
				prep.usable = textOnly
				prep.allowed = allowed
				prep.fallbackSource = textOnly[0].MaterialID
				prep.modelAttachments = nil
				raw, err = e.generateDraftsJSON(ctx, prep.projectTitle, prep.usable, prep.existing, nil)
			}
		}
		if err != nil {
			if errors.Is(err, llm.ErrUnsupportedAttachment) {
				return draftExtractionOutcome{available: false, reason: reasonAttachmentUnsupported}, nil
			}
			return draftExtractionOutcome{available: false, reason: modelFailureReason(err, ctx)}, nil
		}
	}
	drafts, ok := prep.parse(raw)
	if !ok {
		return draftExtractionOutcome{available: false, reason: reasonBadModelOutput}, nil
	}
	return draftExtractionOutcome{available: true, entries: drafts}, nil
}

// generateDraftsJSON sends the fixed draft prompt, optionally with the
// original attachments of materials that have no locally extracted text.
func (e Endpoint) generateDraftsJSON(
	ctx context.Context,
	projectTitle string,
	materials []knowledgebase.MaterialDoc,
	existing []knowledgebase.KnowledgeEntry,
	attachments []ModelAttachment,
) (string, error) {
	prompt := draftPrompt(projectTitle, materials, existing)
	if len(attachments) == 0 {
		return e.Model.GenerateJSON(ctx, assistantModel, draftSystemPrompt, prompt, 0, maxDraftCompletionTokens)
	}
	attachmentModel, ok := e.Model.(AttachmentModel)
	if !ok {
		return "", llm.ErrUnsupportedAttachment
	}
	return attachmentModel.GenerateJSONWithAttachments(ctx, assistantModel, draftSystemPrompt, prompt, attachments, 0, maxDraftCompletionTokens)
}

// prepareDrafts resolves the effective material scope and the existing
// knowledge entries for one extraction request. An empty material scope
// selects all materials with searchable text (up to the cap), which lets
// auto-routed global requests extract from the whole project. Materials
// without searchable text but with attachments are first parsed locally
// (PDF/Office text layers) and otherwise queued for the attachment model
// fallback.
func (e Endpoint) prepareDrafts(rctx context.Context, workspaceID pgtype.UUID, projectID pgtype.UUID, materialIDs []string) (draftPrep, error) {
	store := e.Store
	project, err := store.GetProjectInWorkspace(rctx, db.GetProjectInWorkspaceParams{
		ID:          projectID,
		WorkspaceID: workspaceID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return draftPrep{}, errProjectNotFound
		}
		return draftPrep{}, err
	}

	knowledgeStore, ok := store.(knowledgebase.Store)
	if !ok {
		return draftPrep{}, errKnowledgeBaseUnavail
	}
	catalog, err := knowledgebase.LoadCatalog(rctx, knowledgeStore, workspaceID, util.UUIDToString(projectID), project.Title)
	if err != nil {
		return draftPrep{}, err
	}

	ids := materialIDs
	if len(ids) == 0 {
		for _, material := range catalog.Materials {
			if strings.TrimSpace(material.SearchableText) == "" {
				continue
			}
			ids = append(ids, material.MaterialID)
			if len(ids) >= maxDraftMaterials {
				break
			}
		}
	}
	materials := make([]knowledgebase.MaterialDoc, 0, len(ids))
	for _, materialID := range ids {
		material := findMaterial(catalog, materialID)
		if material == nil {
			return draftPrep{}, errMaterialNotFound
		}
		materials = append(materials, *material)
	}
	prep := draftPrep{
		projectTitle: project.Title,
		allowed:      make(map[string]string, len(materials)),
		existingByID: map[string]string{},
	}
	for _, material := range materials {
		if strings.TrimSpace(material.SearchableText) != "" {
			prep.usable = append(prep.usable, material)
			continue
		}
		if len(material.Attachments) == 0 {
			continue
		}
		outcome := e.prepareMaterialAttachments(rctx, workspaceID, material)
		if strings.TrimSpace(outcome.text) != "" {
			material.SearchableText = outcome.text
			prep.usable = append(prep.usable, material)
			continue
		}
		if len(outcome.attachments) > 0 {
			if _, supportsAttachments := e.Model.(AttachmentModel); supportsAttachments {
				if len(prep.modelAttachments)+len(outcome.attachments) <= maxModelAttachments {
					prep.usable = append(prep.usable, material)
					prep.modelAttachments = append(prep.modelAttachments, outcome.attachments...)
					continue
				}
				if outcome.reason == "" {
					outcome.reason = reasonAttachmentTooLarge
				}
			} else if outcome.reason == "" {
				outcome.reason = reasonAttachmentUnsupported
			}
		} else if outcome.reason == "" {
			if _, supportsAttachments := e.Model.(AttachmentModel); !supportsAttachments {
				outcome.reason = reasonAttachmentUnsupported
			} else {
				outcome.reason = reasonAttachmentUnreadable
			}
		}
		if outcome.reason != "" && prep.attachmentReason == "" {
			prep.attachmentReason = outcome.reason
		}
	}
	for _, material := range prep.usable {
		prep.allowed[strings.ToUpper(material.MaterialID)] = material.MaterialID
	}
	for _, category := range catalog.Knowledge {
		prep.existing = append(prep.existing, category.Entries...)
	}
	for _, entry := range prep.existing {
		id := strings.TrimSpace(entry.ID)
		if id == "" || strings.TrimSpace(entry.Status) == knowledgebase.EntryStatusDeprecated {
			continue
		}
		prep.existingByID[strings.ToUpper(id)] = id
	}
	if len(prep.usable) > 0 {
		prep.fallbackSource = prep.usable[0].MaterialID
	}
	return prep, nil
}

func (p draftPrep) prompt() string {
	if len(p.usable) == 0 {
		return draftPrompt(p.projectTitle, nil, p.existing)
	}
	return draftPrompt(p.projectTitle, p.usable, p.existing)
}

func (p draftPrep) parse(raw string) ([]draftItem, bool) {
	drafts, ok := parseDraftReply(raw)
	if !ok {
		return nil, false
	}
	for i := range drafts {
		if canonical, ok := p.allowed[strings.ToUpper(strings.TrimSpace(drafts[i].Source))]; ok {
			drafts[i].Source = canonical
		} else {
			drafts[i].Source = p.fallbackSource
		}
	}
	p.validateDraftExtras(drafts)
	for i := range drafts {
		canonical, ok := p.existingByID[strings.ToUpper(strings.TrimSpace(drafts[i].ConflictWith))]
		if !ok {
			drafts[i].ConflictWith = ""
			drafts[i].ConflictReason = ""
			continue
		}
		drafts[i].ConflictWith = canonical
		reason := truncateRunes(strings.TrimSpace(drafts[i].ConflictReason), maxDraftConflictReasonRunes)
		if reason == "" {
			reason = "与现有知识条目存在口径冲突"
		}
		drafts[i].ConflictReason = reason
	}
	return drafts, true
}

// validateDraftExtras applies the deterministic server-side rules for the
// quote, confidence, secondary type and flow stage of each extracted draft.
// A quote that is not a verbatim excerpt of its source material is cleared and
// the confidence is forced to 低 so a model paraphrase never passes as
// evidence; an unknown confidence falls back to 中; secondary type and flow
// stage are filtered through the knowledge-base whitelists.
func (p draftPrep) validateDraftExtras(drafts []draftItem) {
	texts := make(map[string]string, len(p.usable))
	for _, material := range p.usable {
		texts[strings.ToUpper(strings.TrimSpace(material.MaterialID))] = collapseDraftWhitespace(material.SearchableText)
	}
	fallbackText := ""
	if len(p.usable) > 0 {
		fallbackText = texts[strings.ToUpper(strings.TrimSpace(p.usable[0].MaterialID))]
	}
	for i := range drafts {
		text := texts[strings.ToUpper(strings.TrimSpace(drafts[i].Source))]
		if text == "" {
			text = fallbackText
		}
		quote := truncateRunes(strings.TrimSpace(drafts[i].Quote), maxDraftQuoteRunes)
		if quote != "" && !strings.Contains(text, collapseDraftWhitespace(quote)) {
			quote = ""
		}
		drafts[i].Quote = quote
		confidence := strings.TrimSpace(drafts[i].Confidence)
		if confidence != "高" && confidence != "中" && confidence != "低" {
			confidence = "中"
		}
		if quote == "" {
			confidence = "低"
		}
		drafts[i].Confidence = confidence
		secondary := strings.TrimSpace(drafts[i].SecondaryType)
		if secondary != "" && (!knowledgebase.ValidSecondaryType(secondary) || !knowledgebase.SecondaryTypeAllowedForCategory(drafts[i].Category, secondary)) {
			secondary = ""
		}
		drafts[i].SecondaryType = secondary
		stage := knowledgebase.NormalizeFlowStage(drafts[i].FlowStage)
		if stage != "" && !knowledgebase.ValidFlowStage(drafts[i].Category, stage) {
			stage = ""
		}
		drafts[i].FlowStage = stage
	}
}

// collapseDraftWhitespace folds every run of whitespace (including the
// full-width space and newlines) into a single space and trims the ends, so a
// quote matches its source across line wrapping differences.
func collapseDraftWhitespace(value string) string {
	return strings.Join(strings.FieldsFunc(value, func(r rune) bool {
		return r == '\u3000' || r == ' ' || r == '\t' || r == '\n' || r == '\r'
	}), " ")
}

func (e Endpoint) timeout() time.Duration {
	if e.Timeout > 0 {
		return e.Timeout
	}
	return defaultReplyTimeout
}

func decodeDraftRequest(w http.ResponseWriter, r *http.Request) (draftRequest, bool) {
	var request draftRequest
	if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON body")
		return draftRequest{}, false
	}
	request.ProjectID = strings.TrimSpace(request.ProjectID)
	request.AgentID = strings.TrimSpace(request.AgentID)
	if request.AgentID != "" {
		if _, err := util.ParseUUID(request.AgentID); err != nil {
			writeError(w, http.StatusBadRequest, "agentId must be a UUID")
			return draftRequest{}, false
		}
	}
	if request.ProjectID == "" {
		writeError(w, http.StatusBadRequest, "projectId is required")
		return draftRequest{}, false
	}
	projectID, err := util.ParseUUID(request.ProjectID)
	if err != nil {
		writeError(w, http.StatusBadRequest, "projectId must be a UUID")
		return draftRequest{}, false
	}
	request.project = projectID

	if request.MaterialIDs != nil {
		if len(request.MaterialIDs) == 0 {
			writeError(w, http.StatusBadRequest, "materialIds must not be empty")
			return draftRequest{}, false
		}
		if len(request.MaterialIDs) > maxDraftMaterials {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("materialIds supports at most %d materials", maxDraftMaterials))
			return draftRequest{}, false
		}
		seen := make(map[string]bool, len(request.MaterialIDs))
		normalized := make([]string, 0, len(request.MaterialIDs))
		for _, raw := range request.MaterialIDs {
			id := strings.ToUpper(strings.TrimSpace(raw))
			if id == "" {
				writeError(w, http.StatusBadRequest, "materialIds must not contain empty values")
				return draftRequest{}, false
			}
			if seen[id] {
				continue
			}
			seen[id] = true
			normalized = append(normalized, id)
		}
		request.materialIDs = normalized
		return request, true
	}

	request.MaterialID = strings.ToUpper(strings.TrimSpace(request.MaterialID))
	if request.MaterialID == "" {
		writeError(w, http.StatusBadRequest, "materialId is required")
		return draftRequest{}, false
	}
	request.materialIDs = []string{request.MaterialID}
	return request, true
}

func findMaterial(catalog *knowledgebase.Catalog, materialID string) *knowledgebase.MaterialDoc {
	if catalog == nil {
		return nil
	}
	for i := range catalog.Materials {
		if strings.EqualFold(catalog.Materials[i].MaterialID, materialID) {
			return &catalog.Materials[i]
		}
	}
	return nil
}

func draftPrompt(projectTitle string, materials []knowledgebase.MaterialDoc, existing []knowledgebase.KnowledgeEntry) string {
	var b strings.Builder
	project := strings.TrimSpace(projectTitle)
	if project == "" {
		project = "未命名项目"
	}
	b.WriteString("【项目】" + project + "\n")
	multiple := len(materials) > 1
	if multiple {
		ids := make([]string, 0, len(materials))
		for _, material := range materials {
			ids = append(ids, material.MaterialID)
		}
		b.WriteString("【整理范围】本次合并多份素材整理（" + strings.Join(ids, "、") + "）；每条草稿的 source 必须填写其内容出自的素材 ID，只能从这些 MAT 编号中选择。\n")
	}
	remaining := maxDraftTotalMaterialRunes
	for index, material := range materials {
		header := "【素材】"
		textHeader := "\n【素材可检索文本】\n"
		if multiple {
			header = fmt.Sprintf("【素材 %d】", index+1)
			textHeader = fmt.Sprintf("\n【素材 %d 可检索文本】\n", index+1)
		}
		b.WriteString("\n" + header + material.MaterialID + " " + material.Name + "\n")
		b.WriteString("- 素材类型：" + material.MaterialType + "\n")
		b.WriteString("- 来源：" + material.Source + "\n")
		b.WriteString("- 采集时间：" + material.CollectedAt + "\n")
		related := strings.Join(material.RelatedRequirements, "、")
		if related == "" {
			related = "无"
		}
		b.WriteString("- 关联需求：" + related + "\n")
		b.WriteString("- 处理状态：" + material.Status + "\n")
		if len(material.Attachments) > 0 {
			names := make([]string, 0, len(material.Attachments))
			for _, attachment := range material.Attachments {
				names = append(names, attachment.Name)
			}
			b.WriteString("- 附件：" + strings.Join(names, "、") + "\n")
		}
		b.WriteString(textHeader)
		budget := maxDraftMaterialRunes
		if remaining < budget {
			budget = remaining
		}
		if budget < 0 {
			budget = 0
		}
		materialText := strings.TrimSpace(material.SearchableText)
		if materialText == "" && len(material.Attachments) > 0 {
			materialText = "（本地未提取到正文，请直接解析随消息提供的该素材原始附件）"
		}
		text := truncateRunes(materialText, budget)
		remaining -= utf8.RuneCountInString(text)
		b.WriteString(text)
		if multiple {
			b.WriteString("\n")
		}
	}
	b.WriteString("\n\n【已有知识条目】（仅用于去重）\n")
	if len(existing) == 0 {
		b.WriteString("暂无知识条目。\n")
		return b.String()
	}
	remainingExisting := maxDraftExistingRunes
	for _, entry := range existing {
		if remainingExisting <= 0 {
			break
		}
		line := "- [" + entry.ID + "] " + entry.Title
		body := strings.TrimSpace(entry.Content)
		if body != "" {
			line += "：" + body
		}
		line = truncateRunes(line, remainingExisting) + "\n"
		b.WriteString(line)
		remainingExisting -= utf8.RuneCountInString(line)
	}
	return b.String()
}

func parseDraftReply(raw string) ([]draftItem, bool) {
	var parsed struct {
		Entries []struct {
			Category       string `json:"category"`
			Title          string `json:"title"`
			Content        string `json:"content"`
			Source         string `json:"source"`
			Quote          string `json:"quote"`
			Confidence     string `json:"confidence"`
			SecondaryType  string `json:"secondaryType"`
			FlowStage      string `json:"flowStage"`
			ConflictWith   string `json:"conflictWith"`
			ConflictReason string `json:"conflictReason"`
		} `json:"entries"`
	}
	if err := json.Unmarshal([]byte(raw), &parsed); err != nil {
		return nil, false
	}
	if parsed.Entries == nil {
		return nil, false
	}

	allowed := map[string]bool{}
	for _, category := range knowledgebase.KnowledgeCategories {
		allowed[category.Key] = true
	}

	capacity := len(parsed.Entries)
	if capacity > maxDraftEntries {
		capacity = maxDraftEntries
	}
	drafts := make([]draftItem, 0, capacity)
	seen := map[string]bool{}
	for _, item := range parsed.Entries {
		if len(drafts) >= maxDraftEntries {
			break
		}
		category := strings.ToLower(strings.TrimSpace(item.Category))
		if !allowed[category] {
			continue
		}
		title := strings.TrimSpace(item.Title)
		content := strings.TrimSpace(item.Content)
		if title == "" || content == "" {
			continue
		}
		title = truncateRunes(title, maxDraftTitleRunes)
		content = truncateRunes(content, maxDraftContentRunes)
		source := truncateRunes(strings.TrimSpace(item.Source), 40)
		key := category + "\x00" + strings.ToLower(title)
		if seen[key] {
			continue
		}
		seen[key] = true
		drafts = append(drafts, draftItem{
			Category:       category,
			Title:          title,
			Content:        content,
			Source:         source,
			Quote:          truncateRunes(strings.TrimSpace(item.Quote), maxDraftQuoteRunes),
			Confidence:     strings.TrimSpace(item.Confidence),
			SecondaryType:  truncateRunes(strings.TrimSpace(item.SecondaryType), 40),
			FlowStage:      truncateRunes(strings.TrimSpace(item.FlowStage), 40),
			ConflictWith:   truncateRunes(strings.TrimSpace(item.ConflictWith), 40),
			ConflictReason: truncateRunes(strings.TrimSpace(item.ConflictReason), maxDraftConflictReasonRunes),
		})
	}
	if len(parsed.Entries) > 0 && len(drafts) == 0 {
		return nil, false
	}
	return drafts, true
}
