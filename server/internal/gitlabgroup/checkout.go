// Package gitlabgroup shares conservative checkout rules between the CLI and daemon.
package gitlabgroup

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/multica-ai/multica/server/internal/gitenv"
)

var groupPathPattern = regexp.MustCompile(`^[A-Za-z0-9_][A-Za-z0-9_.-]*(/[A-Za-z0-9_][A-Za-z0-9_.-]*)*$`)

// ValidPath reports whether path is a GitLab group or project path that Sync
// accepts, so callers can filter paths by the same rule.
func ValidPath(path string) bool {
	return groupPathPattern.MatchString(path)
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

// Machine-readable outcomes of a Sync that did not fail. Callers branch on
// these; the detail string is for display only.
const (
	CodeCloned         = "cloned"
	CodeUpdated        = "updated"
	CodeUpToDate       = "up_to_date"
	CodeLocalChanges   = "local_changes"
	CodeBranchMismatch = "branch_mismatch"
)

// Sync fetches through transport, while retaining the original GitLab URL on
// disk. It returns the status (success, skipped or failed), a Code* constant
// for a status other than failed, and a human-readable detail.
func Sync(ctx context.Context, root, path, remote, branch, transport, authorization string) (string, string, string) {
	dest, err := groupDestination(root, path)
	if err != nil {
		return "failed", "", "invalid or inaccessible destination"
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Minute)
	defer cancel()
	git := func(dir string, network bool, args ...string) (string, error) {
		opts := []string{"-c", "http.followRedirects=false", "-c", "submodule.recurse=false"}
		env := append(gitenv.SanitizedEnv(os.Environ()), "GIT_TERMINAL_PROMPT=0", "GITLAB_TOKEN=")
		if transport != remote {
			// Only the per-request proxy may receive the daemon credential. Do not
			// consult global URL rewrites, credential helpers, hooks or user filters.
			env = append(env, "GIT_CONFIG_GLOBAL="+os.DevNull, "GIT_CONFIG_NOSYSTEM=1", "GIT_ALLOW_PROTOCOL=https:http", "GIT_LFS_SKIP_SMUDGE=1")
			opts = append(opts, "-c", "core.hooksPath="+os.DevNull, "-c", "credential.helper=", "-c", "core.fsmonitor=false")
			if network {
				opts = append(opts, "-c", "url."+transport+".insteadOf="+remote)
			}
		}
		if network && authorization != "" {
			// Keep credentials out of arguments, persisted remotes and diagnostics.
			opts = append(opts, "--config-env=http."+transport+".extraHeader=MULTICA_GITLAB_AUTH")
			env = append(env, "MULTICA_GITLAB_AUTH=Authorization: "+authorization)
		}
		cmd := exec.CommandContext(ctx, "git", append(opts, args...)...)
		cmd.Dir = dir
		cmd.Env = env
		output, err := cmd.Output()
		return strings.TrimSpace(string(output)), err
	}
	if branch == "" || strings.HasPrefix(branch, "-") || strings.HasPrefix(branch, "@{") {
		return "failed", "", "missing or invalid branch"
	}
	if _, err := git("", false, "check-ref-format", "refs/heads/"+branch); err != nil {
		return "failed", "", "invalid branch or Git unavailable"
	}
	if _, err := os.Lstat(dest); os.IsNotExist(err) {
		if _, err := git("", true, "clone", "--quiet", "--branch", branch, "--", remote, dest); err != nil {
			return "failed", "", "clone failed; check branch, repository access and disk space"
		}
		return "success", CodeCloned, "cloned"
	}
	info, err := os.Lstat(filepath.Join(dest, ".git"))
	if err != nil || !info.IsDir() {
		return "failed", "", "destination is not a standalone Git checkout"
	}
	origin, err := git(dest, false, "config", "--get", "remote.origin.url")
	if err != nil || origin != remote {
		return "failed", "", "destination has a different origin"
	}
	current, err := git(dest, false, "symbolic-ref", "--short", "HEAD")
	if err != nil || current != branch {
		return "skipped", CodeBranchMismatch, "different active branch; switch manually or use another directory"
	}
	changes, err := git(dest, false, "status", "--porcelain", "--untracked-files=normal")
	if err != nil {
		return "failed", "", "cannot inspect working tree"
	}
	if changes != "" {
		return "skipped", CodeLocalChanges, "local changes preserved"
	}
	if _, err := git(dest, true, "fetch", "--no-tags", "--no-recurse-submodules", "origin", "refs/heads/"+branch); err != nil {
		return "failed", "", "fetch failed; check branch and access"
	}
	if _, err := git(dest, false, "merge-base", "--is-ancestor", "FETCH_HEAD", "HEAD"); err == nil {
		return "skipped", CodeUpToDate, "already up to date"
	}
	if _, err := git(dest, false, "merge", "--ff-only", "--no-overwrite-ignore", "FETCH_HEAD"); err != nil {
		return "failed", "", "cannot fast-forward safely; inspect local history"
	}
	return "success", CodeUpdated, "updated"
}
