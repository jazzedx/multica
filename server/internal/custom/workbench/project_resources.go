package workbench

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// projectResourceFact is one project resource (Git repository or local
// directory) as the workbench prompts present it. It is a pointer, not
// content: the daemon-side agent reads the files inside its task environment.
type projectResourceFact struct {
	Type          string
	URL           string
	Ref           string
	Label         string
	LocalPath     string
	ExecutionMode string
}

// loadProjectResourceFacts reads the project's attached resources for prompt
// rendering and file-citation validation. Unknown resource types are ignored
// so a newer server's resource never breaks the prompt.
func loadProjectResourceFacts(ctx context.Context, store Store, workspaceID, projectID pgtype.UUID) ([]projectResourceFact, error) {
	rows, err := store.ListProjectResourcesInWorkspace(ctx, db.ListProjectResourcesInWorkspaceParams{
		ProjectID:   projectID,
		WorkspaceID: workspaceID,
	})
	if err != nil {
		return nil, err
	}
	return projectResourceFacts(rows), nil
}

func projectResourceFacts(rows []db.ProjectResource) []projectResourceFact {
	facts := make([]projectResourceFact, 0, len(rows))
	for _, row := range rows {
		label := ""
		if row.Label.Valid {
			label = strings.TrimSpace(row.Label.String)
		}
		switch row.ResourceType {
		case "github_repo":
			var ref struct {
				URL string `json:"url"`
				Ref string `json:"ref"`
			}
			if json.Unmarshal(row.ResourceRef, &ref) != nil || strings.TrimSpace(ref.URL) == "" {
				continue
			}
			facts = append(facts, projectResourceFact{
				Type:  "github_repo",
				URL:   strings.TrimSpace(ref.URL),
				Ref:   strings.TrimSpace(ref.Ref),
				Label: label,
			})
		case "local_directory":
			var ref struct {
				LocalPath     string `json:"local_path"`
				Label         string `json:"label"`
				ExecutionMode string `json:"execution_mode"`
			}
			if json.Unmarshal(row.ResourceRef, &ref) != nil || strings.TrimSpace(ref.LocalPath) == "" {
				continue
			}
			if label == "" {
				label = strings.TrimSpace(ref.Label)
			}
			facts = append(facts, projectResourceFact{
				Type:          "local_directory",
				LocalPath:     strings.TrimSpace(ref.LocalPath),
				Label:         label,
				ExecutionMode: strings.TrimSpace(ref.ExecutionMode),
			})
		}
	}
	return facts
}

// formatProjectResourceLine renders one resource pointer for prompts.
func formatProjectResourceLine(resource projectResourceFact) string {
	switch resource.Type {
	case "github_repo":
		parts := []string{"Git 仓库：" + resource.URL}
		if resource.Ref != "" {
			parts = append(parts, "起点："+resource.Ref)
		}
		if resource.Label != "" {
			parts = append(parts, "名称："+resource.Label)
		}
		return strings.Join(parts, "；")
	case "local_directory":
		label := resource.Label
		if label == "" {
			label = resource.LocalPath
		}
		parts := []string{"本地目录：" + label + "（" + resource.LocalPath + "）"}
		if resource.ExecutionMode == "worktree" {
			parts = append(parts, "执行方式：worktree")
		}
		return strings.Join(parts, "；")
	default:
		return resource.Type
	}
}

// researchStageUsesProjectResources reports whether a project-scoped stage
// belongs to the research workbench and may therefore read the project's
// attached resources. The docs workbench stages (docs.*) keep their existing
// knowledge-base-only behavior.
func researchStageUsesProjectResources(stageID string) bool {
	return !strings.HasPrefix(strings.ToLower(strings.TrimSpace(stageID)), "docs.")
}

// writeProjectResources emits the project resource pointer list into a
// prompt. It returns false when the project has no usable resources.
func writeProjectResources(b *strings.Builder, resources []projectResourceFact) bool {
	if len(resources) == 0 {
		return false
	}
	b.WriteString("\n【项目资源】\n")
	for _, resource := range resources {
		fmt.Fprintf(b, "- %s\n", formatProjectResourceLine(resource))
	}
	b.WriteString("项目资源由智能体在任务环境中只读查看：本地目录就是当前工作目录；Git 仓库可用 `multica repo checkout <url>` 拉取后查看。只读取与任务相关的文件，不要修改、删除或提交任何文件。\n")
	return true
}
