package main

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"github.com/spf13/cobra"

	"github.com/multica-ai/multica/server/internal/cli"
)

// issueExportMaxBytes caps a downloaded export. Exports carry the whole
// description and every comment, so the limit is generous but still bounded.
const issueExportMaxBytes = 16 << 20

var issueExportCmd = &cobra.Command{
	Use:   "export <id>",
	Short: "Export an issue's full context as a Markdown handoff file for another Agent CLI",
	Long: `Download the issue's complete task context as a Markdown document: the issue
fields and description, project, workflow step instructions, sub-issues,
the full comment threads and recent agent runs. Use it to hand the task over
to another Agent CLI.

The same document is available from the issue page's "..." menu (Export
context) and at GET /api/issues/{id}/context/export.

Without --output-file the Markdown is written to stdout, so it can be piped
into another CLI:

  multica issue export MUL-123 > MUL-123-context.md`,
	Example: `  # Save the context into the current directory
  $ multica issue export MUL-123 -o MUL-123-context.md

  # Print to stdout
  $ multica issue export MUL-123`,
	Args: exactArgs(1),
	RunE: runIssueExport,
}

func init() {
	issueExportCmd.Flags().String("format", "markdown", "Export format: markdown")
	issueExportCmd.Flags().StringP("output-file", "o", "", "Write the export to this file instead of stdout")
	issueCmd.AddCommand(issueExportCmd)
}

func runIssueExport(cmd *cobra.Command, args []string) error {
	ref := strings.TrimSpace(args[0])
	if ref == "" {
		return fmt.Errorf("issue 标识不能为空")
	}
	format, _ := cmd.Flags().GetString("format")
	format = strings.TrimSpace(strings.ToLower(format))
	switch format {
	case "", "markdown", "md":
		format = "markdown"
	default:
		return fmt.Errorf("不支持的导出格式 %q，可选 markdown", format)
	}

	client, err := newAPIClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(context.Background())
	defer cancel()

	path := "/api/issues/" + url.PathEscape(ref) + "/context/export?format=" + url.QueryEscape(format)
	data, err := client.GetBytes(ctx, path, issueExportMaxBytes)
	if err != nil {
		return fmt.Errorf("导出任务上下文失败: %w", err)
	}

	outputFile, _ := cmd.Flags().GetString("output-file")
	if outputFile == "" {
		_, err = os.Stdout.Write(data)
		return err
	}
	if dir := filepath.Dir(outputFile); dir != "" && dir != "." {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return fmt.Errorf("create output directory: %w", err)
		}
	}
	if err := os.WriteFile(outputFile, data, 0o644); err != nil {
		return fmt.Errorf("write export file: %w", err)
	}
	abs, err := filepath.Abs(outputFile)
	if err != nil {
		abs = outputFile
	}
	fmt.Fprintln(os.Stderr, "Exported:", abs)
	return nil
}
