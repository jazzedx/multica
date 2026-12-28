package repocache

import (
	"context"
	"fmt"
	"log/slog"
	"sort"
	"strings"
)

// Git's files ref backend cannot store two refs that differ only in casing on
// a case-insensitive filesystem (NTFS, default APFS). A repository with both
// DEV and dev branches makes `git fetch` fail the whole transaction, which
// used to make the bare cache clone/fetch fail forever. The daemon keeps the
// cache usable by fetching everything except the colliding refs and logging
// each skipped ref.

// isCaseCollisionOutput reports whether git failed because the remote has
// refs that only differ in casing and the repository is on a case-insensitive
// filesystem.
func isCaseCollisionOutput(output string) bool {
	lower := strings.ToLower(output)
	if strings.Contains(lower, "references that only differ in casing") ||
		strings.Contains(lower, "case-insensitive filesystem") {
		return true
	}
	// Fetching into refs/heads/* (the relay seed layout) updates colliding
	// refs as loose files: the first ref's .lock file is still held when the
	// second ref resolves to the same path, so git reports a lock conflict
	// instead of the casing message above.
	return strings.Contains(lower, "cannot lock ref") &&
		strings.Contains(lower, ".lock") &&
		strings.Contains(lower, "file exists")
}

// planCaseCollisionSkips groups remote refs case-insensitively and returns
// the refs that must be skipped for the rest to fit on disk. Keys are skipped
// refs (e.g. refs/heads/dev) and values are the ref they collide with
// (e.g. refs/heads/DEV).
//
// A ref already present in the cache wins, so a sync never switches which
// case variant it keeps: replacing it would require deleting the existing
// loose ref, which on a case-insensitive filesystem can delete the kept
// variant too. The remote default branch is preferred next, then the
// lexicographically first name so every sync chooses the same ref.
func planCaseCollisionSkips(remoteRefs []string, defaultBranch string, existing map[string]bool) map[string]string {
	groups := make(map[string][]string)
	for _, ref := range remoteRefs {
		key := strings.ToLower(ref)
		groups[key] = append(groups[key], ref)
	}
	skipped := make(map[string]string)
	for _, group := range groups {
		if len(group) < 2 {
			continue
		}
		sort.Strings(group)
		keep := ""
		for _, ref := range group {
			if existing[ref] {
				keep = ref
				break
			}
		}
		if keep == "" && defaultBranch != "" {
			for _, ref := range group {
				if ref == defaultBranch {
					keep = ref
					break
				}
			}
		}
		if keep == "" {
			keep = group[0]
		}
		for _, ref := range group {
			if ref != keep {
				skipped[ref] = keep
			}
		}
	}
	return skipped
}

// detectCaseCollisionSkips queries origin for refs that only differ in case
// and chooses one ref to keep per colliding group.
func detectCaseCollisionSkips(ctx context.Context, repoPath string) (map[string]string, string, error) {
	existing, err := cachedRemoteRefNames(ctx, repoPath)
	if err != nil {
		return nil, "", err
	}
	refs, defaultBranch, err := listRemoteRefsForCaseCheck(ctx, repoPath)
	if err != nil {
		return nil, "", err
	}
	return planCaseCollisionSkips(refs, defaultBranch, existing), defaultBranch, nil
}

// cachedRemoteRefNames lists the remote ref names already represented in the
// repository, normalising the refs/remotes/origin/* layout back to the remote
// refs/heads/* names it tracks.
func cachedRemoteRefNames(ctx context.Context, repoPath string) (map[string]bool, error) {
	out, err := runGitOutputContext(ctx, "-C", repoPath, "for-each-ref", "--format=%(refname)")
	if err != nil {
		return nil, fmt.Errorf("list cached refs: %w", err)
	}
	existing := make(map[string]bool)
	for line := range strings.Lines(string(out)) {
		ref := strings.TrimSpace(line)
		switch {
		case strings.HasPrefix(ref, "refs/remotes/origin/"):
			branch := strings.TrimPrefix(ref, "refs/remotes/origin/")
			if branch != "" && branch != "HEAD" {
				existing["refs/heads/"+branch] = true
			}
		case strings.HasPrefix(ref, "refs/heads/"), strings.HasPrefix(ref, "refs/tags/"):
			existing[ref] = true
		}
	}
	return existing, nil
}

// listRemoteRefsForCaseCheck returns the remote's branch and tag refs and its
// HEAD target from one ls-remote round trip.
func listRemoteRefsForCaseCheck(ctx context.Context, repoPath string) ([]string, string, error) {
	out, err := runGitOutputContext(ctx, "-C", repoPath, "ls-remote", "--symref", "origin")
	if err != nil {
		return nil, "", fmt.Errorf("list remote refs: %s: %w", scrubGitSecrets(strings.TrimSpace(string(out))), err)
	}
	var refs []string
	defaultBranch := ""
	for line := range strings.Lines(string(out)) {
		line = strings.TrimRight(line, "\r\n")
		if sym, ok := strings.CutPrefix(line, "ref: "); ok {
			ref, _, _ := strings.Cut(sym, "\t")
			ref = strings.TrimSpace(ref)
			if strings.HasPrefix(ref, "refs/heads/") {
				defaultBranch = ref
			}
			continue
		}
		_, ref, ok := strings.Cut(line, "\t")
		if !ok {
			continue
		}
		ref = strings.TrimSpace(ref)
		if strings.HasSuffix(ref, "^{}") {
			continue
		}
		if strings.HasPrefix(ref, "refs/heads/") || strings.HasPrefix(ref, "refs/tags/") {
			refs = append(refs, ref)
		}
	}
	return refs, defaultBranch, nil
}

func sortedCaseSkipRefs(skipped map[string]string) []string {
	refs := make([]string, 0, len(skipped))
	for ref := range skipped {
		refs = append(refs, ref)
	}
	sort.Strings(refs)
	return refs
}

func logCaseCollisionSkips(logger *slog.Logger, path string, skipped map[string]string) {
	if logger == nil || len(skipped) == 0 {
		return
	}
	for _, ref := range sortedCaseSkipRefs(skipped) {
		logger.Warn("repo cache: skipped case-colliding ref", "path", path, "ref", ref, "kept_ref", skipped[ref])
	}
}

// addCaseCollisionFetchExclusions records negative fetch refspecs so the next
// `git fetch origin` skips the colliding refs. A colliding tag also switches
// tag fetching to an explicit refspec: auto-followed tags ignore negative
// refspecs, so without this a colliding tag would fail every fetch again.
func addCaseCollisionFetchExclusions(ctx context.Context, repoPath string, skipped map[string]string) error {
	refspecs, err := readFetchRefspecsContext(ctx, repoPath)
	if err != nil {
		return err
	}
	hasRefspec := func(want string) bool {
		for _, ref := range refspecs {
			if ref == want {
				return true
			}
		}
		return false
	}
	needTags := false
	for ref := range skipped {
		if strings.HasPrefix(ref, "refs/tags/") {
			needTags = true
			break
		}
	}
	if needTags {
		if !hasRefspec("+refs/tags/*:refs/tags/*") {
			if err := addFetchRefspecContext(ctx, repoPath, "+refs/tags/*:refs/tags/*"); err != nil {
				return err
			}
			refspecs = append(refspecs, "+refs/tags/*:refs/tags/*")
		}
		if out, err := runGitCombinedOutputContext(ctx, "-C", repoPath, "config", "remote.origin.tagOpt", "--no-tags"); err != nil {
			return fmt.Errorf("set remote.origin.tagOpt: %s: %w", strings.TrimSpace(string(out)), err)
		}
	}
	for _, ref := range sortedCaseSkipRefs(skipped) {
		negative := "^" + ref
		if hasRefspec(negative) {
			continue
		}
		if err := addFetchRefspecContext(ctx, repoPath, negative); err != nil {
			return err
		}
		refspecs = append(refspecs, negative)
	}
	return nil
}

// refreshOriginHeadContext refreshes refs/remotes/origin/HEAD after a fetch.
// When the remote's default branch was skipped as a case-colliding ref, git
// sets HEAD to the skipped name; point it at the kept case variant instead so
// getRemoteDefaultBranch still resolves a usable base ref.
func refreshOriginHeadContext(ctx context.Context, barePath string) {
	_ = runGitContext(ctx, "-C", barePath, "remote", "set-head", "origin", "--auto")
	out, err := runGitOutputContext(ctx, "-C", barePath, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD")
	if err != nil {
		return
	}
	target := strings.TrimSpace(string(out))
	if target == "" || runGitContext(ctx, "-C", barePath, "rev-parse", "--verify", "--quiet", target) == nil {
		return
	}
	refsOut, err := runGitOutputContext(ctx, "-C", barePath, "for-each-ref", "--format=%(refname)", "refs/remotes/origin/")
	if err != nil {
		return
	}
	for line := range strings.Lines(string(refsOut)) {
		ref := strings.TrimSpace(line)
		if ref == "" || ref == "refs/remotes/origin/HEAD" {
			continue
		}
		if strings.EqualFold(ref, target) &&
			runGitContext(ctx, "-C", barePath, "rev-parse", "--verify", "--quiet", ref) == nil {
			_ = runGitContext(ctx, "-C", barePath, "symbolic-ref", "refs/remotes/origin/HEAD", ref)
			return
		}
	}
}
