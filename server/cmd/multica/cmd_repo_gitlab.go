package main

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/multica-ai/multica/server/internal/cli"
	"github.com/spf13/cobra"
)

type groupOptions struct {
	project, dir, filter, branch, output string
	all, subgroups, interactive          bool
	selected, overrides                  []string
}

func init() {
	var o groupOptions
	cmd := &cobra.Command{Use: "gitlab-group <https://host/group>", Short: "List or import GitLab group repositories into a project and local folder", Long: `List GitLab projects, or select repositories to link and download.
For private projects set GITLAB_HOST to the exact hostname (including port if needed)
and GITLAB_TOKEN to a token with read_api and read_repository access.
The token stays local. Existing checkouts must be clean, on the selected branch
and able to fast-forward. Retry one repository with --select group/path.`,
		Example: `  multica repo gitlab-group https://gitlab.example.com/team --subgroups
  multica repo gitlab-group https://gitlab.example.com/team --project App --dir ./src --interactive
  multica repo gitlab-group https://gitlab.example.com/team --project App --dir ./src --subgroups --all --branch main --override team/api=dev`,
		Args: cobra.ExactArgs(1), RunE: func(cmd *cobra.Command, args []string) error { return o.run(cmd, args[0]) }}
	f := cmd.Flags()
	f.StringVar(&o.project, "project", "", "Project ID or name")
	f.StringVar(&o.dir, "dir", "", "Local parent directory for full namespace paths")
	f.StringVar(&o.filter, "filter", "", "Filter by name or namespace")
	f.StringVar(&o.branch, "branch", "", "Branch for all selected repositories (default: each default branch)")
	f.StringVar(&o.output, "output", "table", "table or json")
	f.BoolVar(&o.all, "all", false, "Import every matching repository")
	f.BoolVar(&o.subgroups, "subgroups", false, "Include nested groups")
	f.BoolVar(&o.interactive, "interactive", false, "Select repositories and branches by number")
	f.StringSliceVar(&o.selected, "select", nil, "Full paths to import, comma-separated or repeated")
	f.StringArrayVar(&o.overrides, "override", nil, "Per-repository branch: group/repo=branch (repeatable)")
	cmd.MarkFlagsMutuallyExclusive("all", "select", "interactive")
	repoCmd.AddCommand(cmd)
}

type gitLabProject struct {
	Path    string `json:"path_with_namespace"`
	Name    string `json:"name"`
	Default string `json:"default_branch"`
}

var groupPathPattern = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]*(/[A-Za-z0-9_][A-Za-z0-9_.-]*)*$`)

func parseGitLabGroup(raw string) (string, string, error) {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.Fragment != "" {
		return "", "", errors.New("enter an HTTPS GitLab group URL without credentials, query or fragment")
	}
	path := strings.Trim(strings.TrimPrefix(u.Path, "/groups/"), "/")
	path, _, _ = strings.Cut(path, "/-/")
	if !groupPathPattern.MatchString(path) {
		return "", "", errors.New("invalid GitLab group path")
	}
	return "https://" + u.Host, path, nil
}

func listGitLabGroup(ctx context.Context, client *http.Client, base, group, token string, subgroups bool, filter string) ([]gitLabProject, error) {
	projects := []gitLabProject{}
	seen := map[string]bool{}
	for page := 1; ; page++ {
		endpoint := fmt.Sprintf("%s/api/v4/groups/%s/projects?with_shared=false&include_subgroups=%t&per_page=100&page=%d&order_by=id&sort=asc", base, url.PathEscape(group), subgroups, page)
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
		if err != nil {
			return nil, err
		}
		if token != "" {
			req.Header.Set("PRIVATE-TOKEN", token)
		}
		res, err := client.Do(req)
		if err != nil {
			return nil, fmt.Errorf("list GitLab group: %w", err)
		}
		var batch []gitLabProject
		err = json.NewDecoder(io.LimitReader(res.Body, 16<<20)).Decode(&batch)
		res.Body.Close()
		if res.StatusCode != 200 {
			return nil, fmt.Errorf("GitLab returned HTTP %d; check group and read_api access", res.StatusCode)
		}
		if err != nil {
			return nil, errors.New("invalid GitLab projects response")
		}
		before := len(seen)
		for _, p := range batch {
			if !groupPathPattern.MatchString(p.Path) || !strings.HasPrefix(p.Path, group+"/") || seen[p.Path] {
				continue
			}
			if !subgroups && strings.Contains(strings.TrimPrefix(p.Path, group+"/"), "/") {
				continue
			}
			seen[p.Path] = true
			if strings.Contains(strings.ToLower(p.Path+" "+p.Name), strings.ToLower(filter)) {
				projects = append(projects, p)
			}
		}
		next := res.Header.Get("X-Next-Page")
		if next == "" && (len(batch) < 100 || res.Header.Values("X-Next-Page") != nil) {
			break
		}
		if len(seen) == before || (next != "" && next != strconv.Itoa(page+1)) {
			return nil, errors.New("invalid GitLab pagination")
		}
	}
	return projects, nil
}

func (o *groupOptions) choose(cmd *cobra.Command, projects []gitLabProject) error {
	for i, p := range projects {
		fmt.Fprintf(cmd.ErrOrStderr(), "%d  %s  %q\n", i+1, p.Path, p.Default)
	}
	fmt.Fprint(cmd.ErrOrStderr(), "Select numbers (1,3,4=dev) or all, optionally with overrides (all,4=dev): ")
	line, err := bufio.NewReader(cmd.InOrStdin()).ReadString('\n')
	if err != nil {
		return err
	}
	for _, part := range strings.Split(strings.TrimSpace(line), ",") {
		index, branch, override := strings.Cut(strings.TrimSpace(part), "=")
		if index == "all" && !override {
			o.all = true
			continue
		}
		n, err := strconv.Atoi(index)
		if err != nil || n < 1 || n > len(projects) {
			return errors.New("invalid selection")
		}
		path := projects[n-1].Path
		o.selected = append(o.selected, path)
		if override {
			o.overrides = append(o.overrides, path+"="+branch)
		}
	}
	return nil
}

type groupResult struct {
	Path   string `json:"path"`
	Branch string `json:"branch"`
	Status string `json:"status"`
	Reason string `json:"reason"`
}

func (o groupOptions) run(cmd *cobra.Command, raw string) error {
	base, group, err := parseGitLabGroup(raw)
	if err != nil {
		return err
	}
	token := os.Getenv("GITLAB_TOKEN")
	if token != "" && !strings.EqualFold(strings.TrimPrefix(base, "https://"), os.Getenv("GITLAB_HOST")) {
		return errors.New("set GITLAB_HOST to the trusted GitLab host before using GITLAB_TOKEN")
	}
	httpClient := &http.Client{Timeout: 30 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	ctx := cmd.Context()
	projects, err := listGitLabGroup(ctx, httpClient, base, group, token, o.subgroups, o.filter)
	if err != nil {
		return err
	}
	out := cmd.OutOrStdout()
	if o.interactive && len(projects) > 0 {
		if err := o.choose(cmd, projects); err != nil {
			return err
		}
	}
	if !o.all && len(o.selected) == 0 {
		if o.output == "json" {
			return cli.PrintJSON(out, projects)
		}
		rows := [][]string{}
		for _, p := range projects {
			rows = append(rows, []string{p.Path, p.Default})
		}
		cli.PrintTable(out, []string{"REPOSITORY", "DEFAULT BRANCH"}, rows)
		return nil
	}
	if o.dir == "" || o.project == "" {
		return errors.New("import requires --project and --dir")
	}
	chosen := map[string]bool{}
	for _, p := range projects {
		if o.all || slices.Contains(o.selected, p.Path) {
			chosen[p.Path] = true
		}
	}
	for _, name := range o.selected {
		if !chosen[name] {
			return fmt.Errorf("%q is not visible in this selection", name)
		}
	}
	overrides := map[string]string{}
	for _, item := range o.overrides {
		path, branch, ok := strings.Cut(item, "=")
		if !ok || branch == "" || !chosen[path] {
			return fmt.Errorf("invalid override %q: use group/path=branch for a selected repository", item)
		}
		overrides[path] = branch
	}
	client, _, err := repoCommandClient(cmd)
	if err != nil {
		return err
	}
	project, err := resolveProjectID(ctx, client, o.project)
	if err != nil {
		return err
	}
	endpoint := "/api/projects/" + project.ID + "/resources"
	var existing struct {
		Resources []struct {
			Ref struct {
				URL    string `json:"url"`
				Branch string `json:"ref"`
			} `json:"resource_ref"`
		} `json:"resources"`
	}
	if err = client.GetJSON(ctx, endpoint, &existing); err != nil {
		return err
	}
	linked := map[string]string{}
	for _, r := range existing.Resources {
		linked[groupRepoKey(r.Ref.URL)] = r.Ref.Branch
	}
	results := []groupResult{}
	failures := 0
	rows := [][]string{}
	for _, p := range projects {
		if !chosen[p.Path] {
			continue
		}
		remote := base + "/" + p.Path + ".git"
		oldRef, exists := linked[groupRepoKey(remote)]
		branch := overrides[p.Path]
		if branch == "" {
			branch = o.branch
		}
		if branch == "" {
			branch = oldRef
		}
		if branch == "" {
			branch = p.Default
		}
		result := groupResult{Path: p.Path, Branch: branch}
		result.Status, result.Reason = syncGitLabRepo(ctx, o.dir, p.Path, remote, branch, token)
		if result.Status != "failed" && !exists {
			body := map[string]any{"resource_type": "github_repo", "resource_ref": map[string]string{"url": remote, "ref": branch}}
			var created map[string]any
			if err := client.PostJSON(ctx, endpoint, body, &created); err != nil {
				result.Status = "failed"
				result.Reason += "; project link failed: " + err.Error()
			} else {
				result.Status = "success"
				result.Reason += "; linked"
			}
		} else if exists && oldRef != "" && oldRef != branch {
			result.Reason += "; retained existing project branch " + oldRef
		}
		if result.Status == "failed" {
			failures++
		}
		results = append(results, result)
		rows = append(rows, []string{p.Path, branch, result.Status, result.Reason})
	}
	if o.output == "json" {
		if err := cli.PrintJSON(out, results); err != nil {
			return err
		}
	} else {
		cli.PrintTable(out, []string{"REPOSITORY", "BRANCH", "STATUS", "DETAIL"}, rows)
	}
	if failures > 0 {
		return fmt.Errorf("%d repositories failed; retry individually with --select group/path", failures)
	}
	return nil
}

func groupRepoKey(raw string) string {
	raw = strings.TrimSuffix(strings.TrimSuffix(raw, "/"), ".git")
	if strings.HasPrefix(raw, "git@") {
		return strings.Replace(strings.TrimPrefix(raw, "git@"), ":", "/", 1)
	}
	if u, err := url.Parse(raw); err == nil && u.Host != "" {
		return strings.ToLower(u.Host) + u.Path
	}
	return raw
}

// Keep checkout paths under the selected directory. Never follow a symlink
// from a previously imported project into a different working tree.
func groupDestination(root, path string) (string, error) {
	if !groupPathPattern.MatchString(path) {
		return "", errors.New("invalid repository path")
	}
	if err := os.MkdirAll(root, 0755); err != nil {
		return "", err
	}
	dir, err := filepath.Abs(root)
	if err != nil {
		return "", err
	}
	parts := strings.Split(path, "/")
	for i, part := range parts {
		if !filepath.IsLocal(part) || strings.HasSuffix(part, ".") {
			return "", errors.New("unsupported path component")
		}
		dir = filepath.Join(dir, part)
		if i < len(parts)-1 {
			if err := os.Mkdir(dir, 0755); err != nil && !os.IsExist(err) {
				return "", err
			}
		}
		info, err := os.Lstat(dir)
		if os.IsNotExist(err) && i == len(parts)-1 {
			return dir, nil
		}
		if err != nil || !info.IsDir() {
			return "", errors.New("expected a directory, not a file or symlink")
		}
	}
	return dir, nil
}

func syncGitLabRepo(ctx context.Context, root, path, remote, branch, token string) (string, string) {
	dest, err := groupDestination(root, path)
	if err != nil {
		return "failed", err.Error()
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Minute)
	defer cancel()
	git := func(dir string, network bool, args ...string) (string, error) {
		opts := []string{"-c", "http.followRedirects=false", "-c", "submodule.recurse=false"}
		env := append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "GITLAB_TOKEN=")
		if network && token != "" {
			// Keep credentials out of arguments, persisted remotes and diagnostics.
			opts = append(opts, "--config-env=http."+remote+".extraHeader=MULTICA_GITLAB_AUTH")
			env = append(env, "MULTICA_GITLAB_AUTH=Authorization: Basic "+base64.StdEncoding.EncodeToString([]byte("oauth2:"+token)))
		}
		cmd := exec.CommandContext(ctx, "git", append(opts, args...)...)
		cmd.Dir = dir
		cmd.Env = env
		output, err := cmd.Output()
		return strings.TrimSpace(string(output)), err
	}
	if branch == "" || strings.HasPrefix(branch, "-") || strings.HasPrefix(branch, "@{") {
		return "failed", "missing or invalid branch"
	}
	if _, err := git("", false, "check-ref-format", "refs/heads/"+branch); err != nil {
		return "failed", "invalid branch or Git unavailable"
	}
	if _, err := os.Lstat(dest); os.IsNotExist(err) {
		if _, err := git("", true, "clone", "--quiet", "--branch", branch, "--", remote, dest); err != nil {
			return "failed", "clone failed; check branch, repository access and disk space"
		}
		return "success", "cloned"
	}
	info, err := os.Lstat(filepath.Join(dest, ".git"))
	if err != nil || !info.IsDir() {
		return "failed", "destination is not a standalone Git checkout"
	}
	origin, err := git(dest, false, "config", "--get", "remote.origin.url")
	if err != nil || origin != remote {
		return "failed", "destination has a different origin"
	}
	current, err := git(dest, false, "symbolic-ref", "--short", "HEAD")
	if err != nil || current != branch {
		return "skipped", "different active branch; switch manually or use another directory"
	}
	changes, err := git(dest, false, "status", "--porcelain", "--untracked-files=normal")
	if err != nil {
		return "failed", "cannot inspect working tree"
	}
	if changes != "" {
		return "skipped", "local changes preserved"
	}
	if _, err := git(dest, true, "fetch", "--no-tags", "--no-recurse-submodules", "origin", "refs/heads/"+branch); err != nil {
		return "failed", "fetch failed; check branch and access"
	}
	if _, err := git(dest, false, "merge-base", "--is-ancestor", "FETCH_HEAD", "HEAD"); err == nil {
		return "skipped", "already up to date"
	}
	if _, err := git(dest, false, "merge", "--ff-only", "--no-overwrite-ignore", "FETCH_HEAD"); err != nil {
		return "failed", "cannot fast-forward safely; inspect local history"
	}
	return "success", "updated"
}
