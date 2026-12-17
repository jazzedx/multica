package workbench

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/custom/knowledgebase"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// draftSystemPrompt is fixed server-side. A caller can only name the project
// and the material to read; it cannot supply a prompt, a model or a token
// budget, so this stays a material-to-knowledge extraction endpoint rather
// than a general completion proxy.
const draftSystemPrompt = `你是项目调研工作台的「知识草稿提取助手」。你从给定的一份调研素材中提取可沉淀为项目业务知识的候选条目，供人确认或修订。

规则：
- 只使用【素材】中给出的信息。素材没有提到的不要编造，也不要补充常识性的行业规则。
- 只输出一个 JSON 对象，不要输出任何其他文字，也不要包在代码块里。
- JSON 的形状是：{"entries":[{"category":"...","title":"...","content":"..."}]}
- category 只能是下面六个键之一：
  - business_process（业务流程）
  - business_rule（业务规则）
  - business_term（业务术语）
  - role_responsibility（角色与职责）
  - pain_goal（业务痛点与目标）
  - open_question（待确认问题）
- title 简洁明确，不超过 40 字；content 必须自包含、可验证，保留素材中的条件、时限、角色、数字等关键信息。
- 素材中明确表达为疑问、待确认或没有结论的内容，归入 open_question。
- 【已有知识条目】只用于避免重复；已被它们覆盖的内容不要再输出。
- 最多返回 12 条；素材没有可提取的新内容时返回 {"entries":[]}。
- 不要输出任何 HTML 注释或流程标记（例如 <!-- ... -->）。`

const (
	maxDraftMaterialRunes    = 12000
	maxDraftExistingRunes    = 6000
	maxDraftEntries          = 12
	maxDraftTitleRunes       = 120
	maxDraftContentRunes     = 2000
	maxDraftCompletionTokens = 3000
)

// draftRequest names the project knowledge base and the material to extract
// drafts from. The material id is the stable MAT-NNN id, not a doc UUID.
type draftRequest struct {
	ProjectID  string `json:"projectId"`
	MaterialID string `json:"materialId"`

	project pgtype.UUID
}

type draftItem struct {
	Category string `json:"category"`
	Title    string `json:"title"`
	Content  string `json:"content"`
	Source   string `json:"source"`
}

type draftsAvailableReply struct {
	Available bool        `json:"available"`
	Entries   []draftItem `json:"entries"`
}

// ExtractDrafts answers one extraction request for a project material. The
// model sees only the requested material's searchable text and the existing
// knowledge entries (for de-duplication); the draft source is always the
// material id, never a model-supplied value. Drafts are not written here:
// the client saves them as 待确认 through the normal doc API so a person
// confirms or edits them.
func (e Endpoint) ExtractDrafts(w http.ResponseWriter, r *http.Request, actor Actor) {
	request, ok := decodeDraftRequest(w, r)
	if !ok {
		return
	}

	if _, err := e.Store.GetMemberByUserAndWorkspace(r.Context(), db.GetMemberByUserAndWorkspaceParams{
		UserID:      actor.UserID,
		WorkspaceID: actor.WorkspaceID,
	}); err != nil {
		if !errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusInternalServerError, "failed to verify workspace membership")
			return
		}
		writeError(w, http.StatusForbidden, "not a member of this workspace")
		return
	}

	if e.Model == nil || !e.Model.Enabled() {
		writeJSON(w, http.StatusOK, unavailableReply{Reason: reasonModelUnconfigured})
		return
	}

	workspaceID := util.UUIDToString(actor.WorkspaceID)
	if e.ProjectGuard != nil && !e.ProjectGuard(w, r, workspaceID, request.project) {
		return
	}
	project, err := e.Store.GetProjectInWorkspace(r.Context(), db.GetProjectInWorkspaceParams{
		ID:          request.project,
		WorkspaceID: actor.WorkspaceID,
	})
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			writeError(w, http.StatusNotFound, "project not found")
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to read the project knowledge base")
		return
	}

	knowledgeStore, ok := e.Store.(knowledgebase.Store)
	if !ok {
		writeError(w, http.StatusInternalServerError, "failed to read the project knowledge base")
		return
	}
	catalog, err := knowledgebase.LoadCatalog(r.Context(), knowledgeStore, actor.WorkspaceID, util.UUIDToString(request.project), project.Title)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to read the project knowledge base")
		return
	}

	material := findMaterial(catalog, request.MaterialID)
	if material == nil {
		writeError(w, http.StatusNotFound, "material not found")
		return
	}
	if strings.TrimSpace(material.SearchableText) == "" {
		writeJSON(w, http.StatusOK, draftsAvailableReply{Available: true, Entries: []draftItem{}})
		return
	}

	existing := make([]knowledgebase.KnowledgeEntry, 0)
	for _, category := range catalog.Knowledge {
		existing = append(existing, category.Entries...)
	}

	ctx, cancel := context.WithTimeout(r.Context(), e.timeout())
	defer cancel()

	raw, err := e.Model.GenerateJSON(ctx, assistantModel, draftSystemPrompt, draftPrompt(project.Title, *material, existing), 0, maxDraftCompletionTokens)
	if err != nil {
		writeJSON(w, http.StatusOK, unavailableReply{Reason: reasonUpstreamFailed})
		return
	}
	drafts, ok := parseDraftReply(raw)
	if !ok {
		writeJSON(w, http.StatusOK, unavailableReply{Reason: reasonBadModelOutput})
		return
	}
	for i := range drafts {
		drafts[i].Source = material.MaterialID
	}
	writeJSON(w, http.StatusOK, draftsAvailableReply{Available: true, Entries: drafts})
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
	request.MaterialID = strings.ToUpper(strings.TrimSpace(request.MaterialID))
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
	if request.MaterialID == "" {
		writeError(w, http.StatusBadRequest, "materialId is required")
		return draftRequest{}, false
	}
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

func draftPrompt(projectTitle string, material knowledgebase.MaterialDoc, existing []knowledgebase.KnowledgeEntry) string {
	var b strings.Builder
	project := strings.TrimSpace(projectTitle)
	if project == "" {
		project = "未命名项目"
	}
	b.WriteString("【项目】" + project + "\n")
	b.WriteString("\n【素材】" + material.MaterialID + " " + material.Name + "\n")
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
	b.WriteString("\n【素材可检索文本】\n")
	b.WriteString(truncateRunes(strings.TrimSpace(material.SearchableText), maxDraftMaterialRunes))
	b.WriteString("\n\n【已有知识条目】（仅用于去重）\n")
	if len(existing) == 0 {
		b.WriteString("暂无知识条目。\n")
		return b.String()
	}
	remaining := maxDraftExistingRunes
	for _, entry := range existing {
		if remaining <= 0 {
			break
		}
		line := "- [" + entry.ID + "] " + entry.Title
		body := strings.TrimSpace(entry.Content)
		if body != "" {
			line += "：" + body
		}
		line = truncateRunes(line, remaining) + "\n"
		b.WriteString(line)
		remaining -= utf8.RuneCountInString(line)
	}
	return b.String()
}

func parseDraftReply(raw string) ([]draftItem, bool) {
	var parsed struct {
		Entries []struct {
			Category string `json:"category"`
			Title    string `json:"title"`
			Content  string `json:"content"`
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
		key := category + "\x00" + strings.ToLower(title)
		if seen[key] {
			continue
		}
		seen[key] = true
		drafts = append(drafts, draftItem{Category: category, Title: title, Content: content})
	}
	if len(parsed.Entries) > 0 && len(drafts) == 0 {
		return nil, false
	}
	return drafts, true
}
