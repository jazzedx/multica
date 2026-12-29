package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"

	"github.com/multica-ai/multica/server/internal/cli"
	"github.com/spf13/cobra"
)

var repoAPICmd = &cobra.Command{
	Use:   "api <METHOD> <path>",
	Short: "Call the REST API of a configured code host",
	Long: `Call the REST API of a code host configured under Settings → Code
repositories with the connection's identity (your own account when the
connection uses personal sign-in). <path> is relative to /api/v4 on GitLab and /api/v1 on Gitea/Forgejo,
e.g. "projects?membership=true" or "user/repos". URL-encode GitLab project
paths: projects/group%2Fapp/issues. GitLab behind a relay station is reached
through that station.

The code host defaults to the one serving the "origin" remote of the current
directory, or the only configured host; pass --host (host[:port], instance URL
or connection ID) or --repo to choose. Endpoints that create or read tokens,
keys, CI variables or secrets are refused. Inside a task, only paths under the
task's project repositories are allowed (always for a squad task, and for a
host that uses a shared token): call GitLab projects/<url-encoded project
path>/… such as projects/group%2Fapp/merge_requests, or Gitea
repos/<owner>/<repo>/…. GitLab project numbers can be used for project, MR and
repository reads and MR creation when verified against the task project.
Register both the fork and target for cross-project MRs. Project search
remains unavailable to scoped tasks.

The result is {"status", "headers", "body"}; a non-2xx status is the code
host's own answer, not a CLI failure. --paginate follows the next-page links
of a GET and returns every page's items in one array.`,
	Args: cobra.ExactArgs(2),
	RunE: runRepoAPI,
}

func init() {
	repoAPICmd.Flags().String("host", "", "code host: host[:port], instance URL, or connection ID")
	repoAPICmd.Flags().String("repo", "", "pick the code host serving this repository URL")
	repoAPICmd.Flags().String("data", "", "JSON request body")
	repoAPICmd.Flags().String("data-file", "", "read the JSON request body from a file")
	repoAPICmd.Flags().Bool("paginate", false, "GET only: follow next-page links and merge the item arrays")
	repoAPICmd.Flags().Int("max-pages", 50, "upper bound for --paginate")
	repoCmd.AddCommand(repoAPICmd)
}

type repoAPIResult struct {
	Status  int               `json:"status"`
	Headers map[string]string `json:"headers,omitempty"`
	Body    json.RawMessage   `json:"body,omitempty"`
}

var nextLink = regexp.MustCompile(`<([^>]+)>;\s*rel="next"`)

func runRepoAPI(cmd *cobra.Command, args []string) error {
	workspaceID, err := requireWorkspaceID(cmd)
	if err != nil {
		return err
	}
	method := strings.ToUpper(args[0])
	path := strings.TrimPrefix(args[1], "/")
	flag := func(name string) string { v, _ := cmd.Flags().GetString(name); return v }
	payload := map[string]any{"method": method, "path": path}
	switch host, repo := flag("host"), flag("repo"); {
	case host != "":
		payload["host"] = host
	case repo != "":
		payload["repo_url"] = repo
	default:
		if origin := gitOutput("remote", "get-url", "origin"); origin != "" {
			payload["repo_url"] = origin
		}
	}
	body := flag("data")
	if file := flag("data-file"); file != "" {
		data, err := os.ReadFile(file)
		if err != nil {
			return err
		}
		body = string(data)
	}
	if body != "" {
		if !json.Valid([]byte(body)) {
			return fmt.Errorf("--data must be JSON")
		}
		payload["body"] = json.RawMessage(body)
	}
	paginate, _ := cmd.Flags().GetBool("paginate")
	if paginate && method != "GET" {
		return fmt.Errorf("--paginate only applies to GET")
	}
	client, err := newAPIClient(cmd)
	if err != nil {
		return err
	}
	endpoint := "/api/workspaces/" + url.PathEscape(workspaceID) + "/vcs/api"
	call := func() (repoAPIResult, error) {
		ctx, cancel := cli.APIContext(cmd.Context())
		defer cancel()
		var out repoAPIResult
		err := client.PostJSON(ctx, endpoint, payload, &out)
		return out, repoAPIError(err)
	}
	first, err := call()
	if err != nil {
		return err
	}
	if !paginate {
		return cli.PrintJSON(cmd.OutOrStdout(), first)
	}
	maxPages, _ := cmd.Flags().GetInt("max-pages")
	var items []json.RawMessage
	page := first
	pages := 0
	for {
		if page.Status < 200 || page.Status > 299 {
			return cli.PrintJSON(cmd.OutOrStdout(), page)
		}
		var batch []json.RawMessage
		if err := json.Unmarshal(page.Body, &batch); err != nil {
			return fmt.Errorf("--paginate needs an endpoint that returns a JSON array")
		}
		items = append(items, batch...)
		pages++
		next := nextPagePath(path, page.Headers)
		if next == "" || pages >= maxPages {
			break
		}
		path = next
		payload["path"] = path
		if page, err = call(); err != nil {
			return err
		}
	}
	if items == nil {
		items = []json.RawMessage{}
	}
	return cli.PrintJSON(cmd.OutOrStdout(), map[string]any{"status": 200, "pages": pages, "count": len(items), "complete": nextPagePath(path, page.Headers) == "", "body": items})
}

// repoAPIError shows the endpoint's own refusal (which host to pick, an
// unbound domain account, a project-scoped shared token) instead of the
// generic copy for its status; sign-in failures keep the standard handling.
func repoAPIError(err error) error {
	var httpErr *cli.HTTPError
	if !errors.As(err, &httpErr) || httpErr.StatusCode == http.StatusUnauthorized {
		return err
	}
	if msg := cli.ServerMessage(err); msg != "" {
		return cli.WithUserMessage("Code host API call failed: "+msg, err)
	}
	return err
}

// nextPagePath carries the query of the code host's rel="next" link over to
// the relative API path.
func nextPagePath(path string, headers map[string]string) string {
	m := nextLink.FindStringSubmatch(headers["link"])
	if m == nil {
		if n := headers["x-next-page"]; n != "" {
			base, query, _ := strings.Cut(path, "?")
			values, _ := url.ParseQuery(query)
			values.Set("page", n)
			return base + "?" + values.Encode()
		}
		return ""
	}
	next, err := url.Parse(m[1])
	if err != nil || next.RawQuery == "" {
		return ""
	}
	base, _, _ := strings.Cut(path, "?")
	return base + "?" + next.RawQuery
}
