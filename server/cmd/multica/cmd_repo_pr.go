package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"strconv"
	"strings"

	"github.com/multica-ai/multica/server/internal/cli"
	"github.com/spf13/cobra"
)

var repoPRCmd = &cobra.Command{
	Use:   "pr",
	Short: "Manage pull requests / merge requests on a configured code host",
	Long: `Manage pull requests (Gitea, Forgejo) and merge requests (GitLab) for a
repository hosted on a code host configured under Settings → Code
repositories. The repository defaults to the "origin" remote of the Git
checkout in the current directory; pass --repo to choose another. Inside a
task only repositories of the task's project are allowed. On a code host
that uses a shared token, members who are not workspace owners or admins
may only use repositories registered in the workspace.`,
}

func init() {
	list := &cobra.Command{Use: "list", Short: "List pull requests", Args: cobra.NoArgs, RunE: runRepoPR}
	list.Flags().String("state", "open", "open, closed, merged, or all")
	view := &cobra.Command{Use: "view <number>", Short: "Show one pull request", Args: cobra.ExactArgs(1), RunE: runRepoPR}
	create := &cobra.Command{Use: "create", Short: "Open a pull request", Args: cobra.NoArgs, RunE: runRepoPR}
	create.Flags().String("head", "", "source branch (default: current branch)")
	create.Flags().String("base", "", "target branch (required)")
	create.Flags().String("title", "", "title (required)")
	create.Flags().String("body", "", "description")
	create.Flags().String("body-file", "", "read the description from a file")
	create.Flags().Bool("delete-branch", false, "GitLab: remove the source branch when merged")
	merge := &cobra.Command{Use: "merge <number>", Short: "Merge a pull request", Args: cobra.ExactArgs(1), RunE: runRepoPR}
	merge.Flags().String("method", "merge", "merge, squash, or rebase (Gitea/Forgejo)")
	merge.Flags().Bool("delete-branch", false, "delete the source branch after merging")
	for _, c := range []*cobra.Command{list, view, create, merge} {
		c.Flags().String("repo", "", "repository URL (default: origin remote of the current directory)")
	}
	repoPRCmd.AddCommand(list, view, create, merge)
	repoCmd.AddCommand(repoPRCmd)
}

func gitOutput(args ...string) string {
	out, err := exec.Command("git", args...).Output()
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(out))
}

func runRepoPR(cmd *cobra.Command, args []string) error {
	workspaceID, err := requireWorkspaceID(cmd)
	if err != nil {
		return err
	}
	repo, _ := cmd.Flags().GetString("repo")
	if repo == "" {
		repo = gitOutput("remote", "get-url", "origin")
		if repo == "" {
			return fmt.Errorf("no --repo given and the current directory has no origin remote")
		}
	}
	payload := map[string]any{"repo_url": repo, "action": cmd.Name()}
	if len(args) == 1 {
		n, err := strconv.Atoi(strings.TrimPrefix(args[0], "#"))
		if err != nil || n <= 0 {
			return fmt.Errorf("invalid pull request number %q", args[0])
		}
		payload["number"] = n
	}
	flag := func(name string) string { v, _ := cmd.Flags().GetString(name); return v }
	switch cmd.Name() {
	case "list":
		payload["state"] = flag("state")
	case "create":
		head := flag("head")
		if head == "" {
			head = gitOutput("rev-parse", "--abbrev-ref", "HEAD")
			if head == "" || head == "HEAD" {
				return fmt.Errorf("--head is required when not on a branch")
			}
		}
		if flag("base") == "" || flag("title") == "" {
			return fmt.Errorf("--base and --title are required")
		}
		body := flag("body")
		if file := flag("body-file"); file != "" {
			data, err := os.ReadFile(file)
			if err != nil {
				return err
			}
			body = string(data)
		}
		del, _ := cmd.Flags().GetBool("delete-branch")
		payload["head"], payload["base"], payload["title"], payload["body"], payload["delete_branch"] = head, flag("base"), flag("title"), body, del
	case "merge":
		del, _ := cmd.Flags().GetBool("delete-branch")
		payload["method"], payload["delete_branch"] = flag("method"), del
	}
	client, err := newAPIClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(cmd.Context())
	defer cancel()
	var response json.RawMessage
	if err := client.PostJSON(ctx, "/api/workspaces/"+url.PathEscape(workspaceID)+"/vcs/pull-requests", payload, &response); err != nil {
		return repoPRError(err)
	}
	return cli.PrintJSON(cmd.OutOrStdout(), response)
}

// repoPRError shows the endpoint's own refusal (a task outside its project's
// repositories, a repository outside the workspace) instead of the generic
// copy for 403; sign-in failures keep the standard handling.
func repoPRError(err error) error {
	var httpErr *cli.HTTPError
	if !errors.As(err, &httpErr) || httpErr.StatusCode == http.StatusUnauthorized {
		return err
	}
	if msg := cli.ServerMessage(err); msg != "" {
		return cli.WithUserMessage("Pull request operation failed: "+msg, err)
	}
	return err
}
