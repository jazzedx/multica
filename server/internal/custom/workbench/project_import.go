package workbench

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// importSystemPrompt is fixed server-side like the other assistant prompts.
// It asks the daemon-side agent to read the project's Git repository or local
// directory (attached through the project claim) and return candidate
// materials as JSON. The server never reads files itself.
const importSystemPrompt = `你是项目调研工作台的「项目素材导入助手」。用户希望把项目绑定的 Git 仓库或本地目录中的文件导入为调研素材。
任务环境里已经挂载了项目资源：本地目录就是当前工作目录；Git 仓库需要用 ` + "`multica repo checkout <url>`" + ` 拉取后只读查看。只读取文件，不要修改、删除或提交任何文件。

规则：
- 从项目资源中挑选最适合作为调研素材的文档文件：README、docs/ 下的文档、PRD、需求、设计、接口、流程、规范、制度、业务规则等文本或办公文档。
- 排除 .git、node_modules、vendor、dist、build、target、lock 文件、二进制文件、媒体文件、缓存和自动生成文件。
- 最多返回 8 份素材；优先选择信息量大、与用户给出的范围提示最相关的文件。
- 每份素材读取文件正文并整理为可检索文本：保留关键原文、条款、流程、角色、数字、术语与接口定义；可以去掉重复的格式噪声，但不要编造文件中没有的内容。
- 只输出一个 JSON 对象，不要输出任何其他文字，也不要包在代码块里。
- JSON 的形状是：{"materials":[{"path":"文件相对路径","title":"素材标题","materialType":"项目背景","content":"可检索文本"}]}
- path 必须使用相对项目根目录的路径，使用 / 分隔，不要填本机绝对路径。
- title 简洁明确，不超过 40 字，默认使用文件名或文档标题。
- materialType 只能是下面之一：访谈纪要、截图或图片、音视频、PDF、规则表或表格、项目背景、其他。代码仓库文档通常用「项目背景」，PDF 用「PDF」，表格用「规则表或表格」。
- content 最多 4000 字，必须来自实际读到的文件内容；读取不到正文的文件不要输出。
- 如果项目没有挂载资源，或没有找到可导入的文件，返回 {"materials":[]}。
- 不要输出任何 HTML 注释或流程标记（例如 <!-- ... -->）。`

const (
	maxImportMaterials    = 8
	maxImportContentRunes = 6000
	maxImportTitleRunes   = 120
)

// projectImportMaterial is one candidate material the agent read from a
// project resource. The server validates and bounds it; the client writes the
// selected materials into 01 原始素材 through the normal doc API.
type projectImportMaterial struct {
	Path         string `json:"path"`
	Title        string `json:"title"`
	MaterialType string `json:"materialType"`
	Content      string `json:"content"`
}

type projectImportAvailableReply struct {
	Available bool                    `json:"available"`
	Reply     string                  `json:"reply"`
	Materials []projectImportMaterial `json:"materials"`
}

var importMaterialTypes = map[string]bool{
	"访谈纪要":   true,
	"截图或图片":  true,
	"音视频":    true,
	"PDF":    true,
	"规则表或表格": true,
	"项目背景":   true,
	"其他":     true,
}

func projectImportResultReply(materials []projectImportMaterial) string {
	if len(materials) == 0 {
		return "项目资源里没有找到可导入的文档素材。"
	}
	return fmt.Sprintf("已从项目资源找到 %d 份可导入素材，确认后写入 01 原始素材。", len(materials))
}

// importMaterialsPrompt renders the fixed import task: project title, the
// project's resource pointers and the optional user scope hint.
func importMaterialsPrompt(projectTitle string, resources []projectResourceFact, hint string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "【项目】%s\n", strings.TrimSpace(projectTitle))
	writeProjectResources(&b, resources)
	b.WriteString("\n【导入范围提示】\n")
	if trimmed := strings.TrimSpace(hint); trimmed != "" {
		b.WriteString(trimmed + "\n")
	} else {
		b.WriteString("未指定，按规则挑选最重要的文档。\n")
	}
	b.WriteString("\n【任务】读取项目资源中的文件，返回最多 8 份可导入为调研素材的文档。\n")
	return b.String()
}

func (e Endpoint) prepareImportPlan(ctx context.Context, request Request, actor Actor) (stepPlan, error) {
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
	resources, err := loadProjectResourceFacts(ctx, e.Store, actor.WorkspaceID, request.project)
	if err != nil {
		return stepPlan{}, err
	}
	plan := stepPlan{
		Step:                   StepImportResources,
		Kind:                   KindResearchQuestion,
		ProjectID:              request.ProjectID,
		StageID:                request.StageID,
		Question:               request.Message,
		AttachProjectResources: true,
	}
	if len(resources) == 0 {
		plan.Immediate = ImmediateImportEmpty
		return plan, nil
	}
	plan.SystemPrompt = importSystemPrompt
	plan.UserPrompt = importMaterialsPrompt(project.Title, resources, request.Message)
	return plan, nil
}

func (e Endpoint) submitImportResources(w http.ResponseWriter, r *http.Request, request Request, actor Actor, agents map[string]AgentRef) {
	workspaceID := util.UUIDToString(actor.WorkspaceID)
	if e.ProjectGuard != nil && !e.ProjectGuard(w, r, workspaceID, request.project) {
		return
	}
	plan, err := e.prepareImportPlan(r.Context(), request, actor)
	if err != nil {
		writeProjectLookupError(w, err, "failed to read the project resources")
		return
	}
	e.submitPrepared(w, r, actor, agents, submission{
		Mode:          ModeProjectImport,
		Intent:        IntentImportResources,
		Plans:         []stepPlan{plan},
		ChatSessionID: request.ChatSessionID,
		ChatMessage:   request.chatText,
	})
}

// parseImportMaterials validates the import assistant's JSON. It normalizes
// paths to repository-relative form, drops unreadable entries, dedupes by
// path and caps count, title and content length. It reports false only when
// the payload is not a JSON object.
func parseImportMaterials(raw string) ([]projectImportMaterial, bool) {
	var payload struct {
		Materials []projectImportMaterial `json:"materials"`
	}
	if err := json.Unmarshal([]byte(raw), &payload); err != nil {
		return nil, false
	}
	materials := make([]projectImportMaterial, 0, len(payload.Materials))
	seenPaths := map[string]bool{}
	for _, item := range payload.Materials {
		if len(materials) >= maxImportMaterials {
			break
		}
		path, ok := normalizeCitedFilePath(item.Path)
		if !ok || seenPaths[strings.ToLower(path)] {
			continue
		}
		content := truncateRunes(strings.TrimSpace(item.Content), maxImportContentRunes)
		if content == "" {
			continue
		}
		title := truncateRunes(strings.TrimSpace(item.Title), maxImportTitleRunes)
		if title == "" {
			title = importMaterialTitleFromPath(path)
		}
		materialType := strings.TrimSpace(item.MaterialType)
		if !importMaterialTypes[materialType] {
			materialType = importMaterialTypeForPath(path)
		}
		seenPaths[strings.ToLower(path)] = true
		materials = append(materials, projectImportMaterial{
			Path:         path,
			Title:        title,
			MaterialType: materialType,
			Content:      content,
		})
	}
	return materials, true
}

func importMaterialTitleFromPath(path string) string {
	base := path
	if slash := strings.LastIndex(base, "/"); slash >= 0 {
		base = base[slash+1:]
	}
	if dot := strings.LastIndex(base, "."); dot > 0 {
		base = base[:dot]
	}
	base = strings.TrimSpace(base)
	if base == "" {
		return "导入素材"
	}
	return truncateRunes(base, maxImportTitleRunes)
}

func importMaterialTypeForPath(path string) string {
	lower := strings.ToLower(path)
	switch {
	case strings.HasSuffix(lower, ".pdf"):
		return "PDF"
	case strings.HasSuffix(lower, ".csv"), strings.HasSuffix(lower, ".xlsx"), strings.HasSuffix(lower, ".xls"):
		return "规则表或表格"
	default:
		return "项目背景"
	}
}
