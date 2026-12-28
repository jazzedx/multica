package repocache

import (
	"bytes"
	"context"
	"crypto/sha256"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/multica-ai/multica/server/internal/daemon/processtree"
	wire "github.com/multica-ai/multica/server/pkg/relayprotocol"
)

// Share only objects received from the upstream. Each run has its own origin,
// local refs, worktrees and lazy object requests. Git's local clone hardlinks
// immutable packs, so removing the seed cannot break existing checkouts.
func (c *Cache) cloneForRun(ctx context.Context, repo RepoInfo, dest string) error {
	partial := c.partialClone.Load()
	if repo.RelayCacheScope == "" || wire.GitTaskID(repo.URL) == "" {
		c.logger.Info("repo cache: cloning", "url", repo.URL, "path", dest, "partial_clone", partial)
		return gitCloneBareWithOptionsContext(ctx, repo.URL, dest, partial, c.logger)
	}

	auth, _ := ctx.Value(gitAuthKey{}).(gitHTTPAuth)
	if auth.relayURL != repo.URL {
		return fmt.Errorf("missing relay task authorization")
	}

	// The server binds the scope to the connection, member, project and
	// repository. Also partition by local workspace, server and clone mode.
	key := sha256.Sum256([]byte(fmt.Sprintf("%s\x00%s\x00%t", auth.origin, repo.RelayCacheScope, partial)))
	seed := filepath.Join(filepath.Dir(dest), fmt.Sprintf("relay.%x.git", key[:16]))
	return c.WithRepoLockContext(ctx, seed, func() error {
		if err := c.refreshRelaySeed(ctx, seed, repo.URL, partial); err != nil {
			return err
		}
		if partial && repo.RelayBranch != "" && isPartialCloneContext(ctx, seed) {
			if err := warmRelayBranch(ctx, seed, repo.RelayBranch); err != nil {
				c.logger.Debug("repo cache: relay blobs will be fetched during checkout", "path", seed, "error", err)
			}
		}
		MarkUsed(seed, c.logger)
		return cloneRelaySeed(ctx, seed, dest, repo.URL, c.logger)
	})
}

// Incomplete updates are never reused. In particular an interrupted fetch may
// have left objects whose refs have since become inaccessible to the caller.
func (c *Cache) refreshRelaySeed(ctx context.Context, seed, url string, partial bool) error {
	// Refuse to replace an unexpected path, including any existing cache
	// that a linked worktree might point to.
	if info, err := os.Lstat(seed); err == nil {
		if !info.IsDir() {
			return fmt.Errorf("unexpected relay seed path")
		}
		links, err := os.ReadDir(filepath.Join(seed, "worktrees"))
		if len(links) > 0 || err != nil && !os.IsNotExist(err) {
			return fmt.Errorf("relay seed has worktrees or cannot be inspected")
		}
	} else if !os.IsNotExist(err) {
		return err
	}
	ready := filepath.Join(seed, ".multica_seed_ready")
	reuse := false
	if isBareRepo(seed) && os.Remove(ready) == nil {
		if err := setIsolatedCheckoutOriginContext(ctx, seed, url); err != nil {
			return err
		}
		if err := configureRepoCABundleContext(ctx, seed); err != nil {
			return err
		}
		before, err := seedRefs(ctx, seed)
		if err != nil {
			return err
		}
		// Explicit refspecs also prune deleted or newly hidden tags. Fetch is
		// mandatory, even when the caller asks for a known commit.
		if err := runRelaySeedFetchContext(ctx, seed, c.logger); err != nil {
			return err
		}
		after, err := seedRefs(ctx, seed)
		if err != nil {
			return err
		}
		reuse = seedHistoryVisible(ctx, seed, before, after)
	}
	if err := ctx.Err(); err != nil {
		return context.Cause(ctx)
	}
	if !reuse {
		// A narrower grant or rewritten history must not expose unreachable
		// objects through a local clone. The seed never hosts worktrees.
		if err := os.RemoveAll(seed); err != nil {
			return err
		}
		c.logger.Info("repo cache: cloning", "url", url, "path", seed, "partial_clone", partial)
		if err := cloneBareSource(ctx, url, seed, partial, c.logger); err != nil {
			return err
		}
		if err := configureRepoCABundleContext(ctx, seed); err != nil {
			return err
		}
	} else {
		c.logger.Info("repo cache: reusing relay objects", "path", seed)
	}
	return os.WriteFile(ready, nil, 0600)
}

// runRelaySeedFetchContext refreshes the seed's heads and tags. On a
// case-insensitive filesystem a repository with branches that differ only in
// case makes git reject the whole fetch; exclude the colliding refs and retry
// instead of failing the relay cache.
func runRelaySeedFetchContext(ctx context.Context, seed string, logger *slog.Logger) error {
	args := []string{"-C", seed, "fetch", "--atomic", "--prune", "--no-tags", "--no-auto-maintenance",
		"origin", "+refs/heads/*:refs/heads/*", "+refs/tags/*:refs/tags/*"}
	out, err := runGitCombinedOutputContext(ctx, args...)
	if err != nil && ctx.Err() == nil && isCaseCollisionOutput(string(out)) {
		skipped, _, detectErr := detectCaseCollisionSkips(ctx, seed)
		if detectErr == nil && len(skipped) > 0 {
			logCaseCollisionSkips(logger, seed, skipped)
			for _, ref := range sortedCaseSkipRefs(skipped) {
				args = append(args, "^"+ref)
			}
			out, err = runGitCombinedOutputContext(ctx, args...)
		}
	}
	if err != nil {
		return fmt.Errorf("refresh relay objects: %s: %w", scrubGitSecrets(strings.TrimSpace(string(out))), err)
	}
	return nil
}

func seedRefs(ctx context.Context, seed string) (map[string]string, error) {
	out, err := runGitOutputContext(ctx, "-C", seed, "for-each-ref", "--format=%(objectname) %(refname)")
	if err != nil {
		return nil, fmt.Errorf("list relay seed refs: %w", err)
	}
	refs := make(map[string]string)
	for line := range strings.Lines(string(out)) {
		oid, ref, ok := strings.Cut(strings.TrimSpace(line), " ")
		if !ok || !(strings.HasPrefix(ref, "refs/heads/") || strings.HasPrefix(ref, "refs/tags/")) {
			return nil, fmt.Errorf("unexpected relay seed ref")
		}
		refs[ref] = oid
	}
	return refs, nil
}

// seedHistoryVisible reports whether every object the seed held before the
// fetch is still reachable from a current head or tag, so a local clone of it
// cannot expose history the caller may no longer read. A deleted or rewritten
// branch whose old tip survives in another ref (merged, then deleted) keeps
// the seed; one reachability walk covers every moved ref.
func seedHistoryVisible(ctx context.Context, seed string, before, after map[string]string) bool {
	var old strings.Builder
	for name, oid := range before {
		if after[name] == oid {
			continue
		}
		// An annotated tag object is not reached by a commit walk, so a
		// moved or deleted tag still forces a fresh seed.
		if !strings.HasPrefix(name, "refs/heads/") {
			return false
		}
		old.WriteString(oid)
		old.WriteByte('\n')
	}
	if old.Len() == 0 {
		return true
	}
	ctx, cancel := context.WithTimeout(ctx, repoCacheGitTimeout)
	defer cancel()
	cmd := newGitCommandContext(ctx, "-C", seed, "rev-list", "--max-count=1", "--stdin", "--not", "--all")
	cmd.Stdin = strings.NewReader(old.String())
	out, err := processtree.Output(ctx, cmd, 5*time.Second)
	return err == nil && len(bytes.TrimSpace(out)) == 0
}

// Fetch the files of just the requested branch tip once, not all history.
// Resolve the name in the already authorized set so an arbitrary caller
// revision cannot cause an unrelated object to enter this cache.
func warmRelayBranch(ctx context.Context, seed, branch string) error {
	refs, err := seedRefs(ctx, seed)
	if err != nil {
		return err
	}
	oid := refs["refs/heads/"+strings.TrimPrefix(branch, "refs/heads/")]
	if oid == "" {
		return nil
	}
	out, err := runGitOutputContext(ctx, "-C", seed, "rev-list", "--max-count=1", "--objects", "--no-object-names", "--missing=print", oid)
	if err != nil {
		return err
	}
	var missing strings.Builder
	for line := range strings.Lines(string(out)) {
		if id, ok := strings.CutPrefix(line, "?"); ok {
			missing.WriteString(id)
		}
	}
	if missing.Len() == 0 {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, repoCacheGitTimeout)
	defer cancel()
	cmd := newGitCommandContext(ctx, "-C", seed, "fetch", "--no-tags", "--no-write-fetch-head", "--no-auto-maintenance", "--recurse-submodules=no", "--filter="+partialCloneFilter, "--stdin", "origin")
	cmd.Stdin = strings.NewReader(missing.String())
	return processtree.Run(ctx, cmd, 5*time.Second)
}

func cloneRelaySeed(ctx context.Context, seed, dest, url string, logger *slog.Logger) error {
	tmp, err := os.MkdirTemp(filepath.Dir(dest), ".relay-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)

	args := []string{"clone", "--bare"}
	if runtime.GOOS == "windows" {
		args = append(args, "--no-hardlinks")
	}
	if out, err := runGitCombinedOutputContext(ctx, append(args, seed, tmp)...); err != nil {
		return fmt.Errorf("copy relay objects: %s: %w", scrubGitSecrets(strings.TrimSpace(string(out))), err)
	}
	if err := setIsolatedCheckoutOriginContext(ctx, tmp, url); err != nil {
		return err
	}
	if isPartialCloneContext(ctx, seed) {
		if err := configurePromisorRemoteContext(ctx, tmp); err != nil {
			return err
		}
	}
	if err := copyRelayTrackingRefs(ctx, tmp, logger); err != nil {
		return err
	}
	if err := finishBareCloneContextWithLogger(ctx, tmp, logger); err != nil {
		return err
	}
	if err := markRelayRun(ctx, tmp, seed); err != nil {
		return err
	}
	return os.Rename(tmp, dest)
}

// copyRelayTrackingRefs gives a run's clone the remote-tracking layout from the
// refs it just copied from the seed. The seed was refreshed with this task's
// authorization a moment ago, so fetching the same refs again would only add a
// round trip. This authorizes nothing: a checkout still has to fetch from the
// relay, and that fetch also corrects a default branch that has since changed.
func copyRelayTrackingRefs(ctx context.Context, bare string, logger *slog.Logger) error {
	refs, err := seedRefs(ctx, bare)
	if err != nil {
		return err
	}
	names := make([]string, 0, len(refs))
	for ref := range refs {
		names = append(names, ref)
	}
	skipped := planCaseCollisionSkips(names, bareHeadBranchContext(ctx, bare), nil)
	logCaseCollisionSkips(logger, bare, skipped)
	var updates strings.Builder
	for ref, oid := range refs {
		if _, collide := skipped[ref]; collide {
			continue
		}
		if branch, ok := strings.CutPrefix(ref, "refs/heads/"); ok {
			fmt.Fprintf(&updates, "update refs/remotes/origin/%s %s\n", branch, oid)
		}
	}
	updateCtx, cancel := context.WithTimeout(ctx, repoCacheGitTimeout)
	defer cancel()
	cmd := newGitCommandContext(updateCtx, "-C", bare, "update-ref", "--stdin")
	cmd.Stdin = strings.NewReader(updates.String())
	if err := processtree.Run(updateCtx, cmd, 5*time.Second); err != nil {
		return fmt.Errorf("copy relay tracking refs: %w", err)
	}
	// Without a usable HEAD the default branch stays unset, as it does when the
	// remote does not name one.
	if head := bareHeadBranchContext(ctx, bare); head != "" {
		target := "refs/remotes/origin/" + strings.TrimPrefix(head, "refs/heads/")
		if err := runGitContext(ctx, "-C", bare, "symbolic-ref", "refs/remotes/origin/HEAD", target); err != nil {
			return fmt.Errorf("copy relay default branch: %w", err)
		}
	}
	// Set last: this is what marks the layout as complete.
	return setFetchRefspecContext(ctx, bare, modernFetchRefspec)
}
