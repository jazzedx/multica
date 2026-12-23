package main

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"strconv"
	"strings"

	"github.com/spf13/cobra"

	"github.com/multica-ai/multica/server/internal/cli"
	"github.com/multica-ai/multica/server/internal/custom/runfast"
)

var issueContextCmd = &cobra.Command{
	Use:   "context <id>",
	Short: "One-shot bounded context for an issue (issue, comments, project, workflow)",
	Long: `Return the issue's state together with the four context segments an agent
needs at the start of a turn: the issue itself, recent root comments, the
project, and the workflow step for the current status. Unlike running
separate issue get / comment list / project reads, this is one API round trip
with bounded output (comment_limit 1-100, excerpt 400 B, total excerpt budget
32 KiB, per-segment byte caps). Use --fields to trim segments; unselected
segments are omitted from the response.`,
	Args: exactArgs(1),
	RunE: runIssueContext,
}

func init() {
	issueContextCmd.Flags().String("output", "json", "Output format: json or table")
	issueContextCmd.Flags().String("fields", "", "Comma-separated segments to include: issue,comments,project,workflow (default: all)")
	issueContextCmd.Flags().Int("comment-limit", runfast.DefaultCommentLimit, fmt.Sprintf("Maximum root comments to include (1-%d)", runfast.MaxCommentLimit))
	issueCmd.AddCommand(issueContextCmd)
}

func runIssueContext(cmd *cobra.Command, args []string) error {
	ref := strings.TrimSpace(args[0])
	if ref == "" {
		return fmt.Errorf("issue 标识不能为空")
	}

	output, _ := cmd.Flags().GetString("output")
	if output != "json" && output != "table" {
		return fmt.Errorf("不支持的输出格式 %q，可选 json 或 table", output)
	}

	fieldsRaw, _ := cmd.Flags().GetString("fields")
	fields, err := runfast.ParseFields(fieldsRaw)
	if err != nil {
		return fmt.Errorf("--fields 参数无效：仅支持 issue,comments,project,workflow，且不能包含空项或未知值")
	}

	limit, _ := cmd.Flags().GetInt("comment-limit")
	if limit < 1 || limit > runfast.MaxCommentLimit {
		return fmt.Errorf("--comment-limit 必须在 1 到 %d 之间", runfast.MaxCommentLimit)
	}

	client, err := newAPIClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()

	query := url.Values{}
	if fieldsRaw != "" {
		query.Set("fields", strings.Join(fields, ","))
	}
	query.Set("comment_limit", strconv.Itoa(limit))
	path := "/api/issues/" + url.PathEscape(ref) + "/context?" + query.Encode()

	var payload map[string]any
	if err := client.GetJSON(ctx, path, &payload); err != nil {
		return fmt.Errorf("获取 issue 上下文失败: %w", err)
	}
	if output == "json" {
		return cli.PrintJSON(os.Stdout, payload)
	}
	return printIssueContextTable(payload)
}

func printIssueContextTable(payload map[string]any) error {
	if issue, ok := payload["issue"].(map[string]any); ok {
		cli.PrintTable(os.Stdout,
			[]string{"KEY", "TITLE", "STATUS", "PRIORITY", "DESCRIPTION"},
			[][]string{{
				strVal(issue, "identifier"),
				strVal(issue, "title"),
				strVal(issue, "status"),
				strVal(issue, "priority"),
				strVal(issue, "description"),
			}})
	}
	if comments, ok := payload["comments"].(map[string]any); ok {
		rows := [][]string{}
		if roots, ok := comments["roots"].([]any); ok {
			for _, item := range roots {
				root, ok := item.(map[string]any)
				if !ok {
					continue
				}
				rows = append(rows, []string{
					strVal(root, "id"),
					strconv.FormatBool(boolVal(root, "pinned")),
					strVal(root, "author_type"),
					strVal(root, "excerpt"),
				})
			}
		}
		if len(rows) > 0 {
			cli.PrintTable(os.Stdout, []string{"COMMENT", "PINNED", "AUTHOR", "EXCERPT"}, rows)
		}
	}
	if project, ok := payload["project"].(map[string]any); ok {
		cli.PrintTable(os.Stdout,
			[]string{"PROJECT", "TITLE", "DESCRIPTION"},
			[][]string{{strVal(project, "id"), strVal(project, "title"), strVal(project, "description")}})
	}
	if workflow, ok := payload["workflow"].(map[string]any); ok {
		cli.PrintTable(os.Stdout,
			[]string{"STATUS", "NEXT", "BACK", "INSTRUCTIONS"},
			[][]string{{
				strVal(workflow, "status_key"),
				strVal(workflow, "next_status_key"),
				strVal(workflow, "back_status_key"),
				strVal(workflow, "instructions"),
			}})
	}
	return nil
}

func boolVal(m map[string]any, key string) bool {
	v, _ := m[key].(bool)
	return v
}
