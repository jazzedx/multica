package repocache

import (
	"context"
	"crypto/sha256"
	"fmt"
	"path/filepath"
	"strings"

	wire "github.com/multica-ai/multica/server/pkg/relayprotocol"
)

const relayCheckoutScopeKey = "multica.relayCheckoutScope"

// Bind a checkout to the workspace and the server-partitioned object seed.
// This is an identity hint, never a credential. A new task must fetch with
// its own authorization before reusing any checkout.
func markRelayRun(ctx context.Context, bare, seed string) error {
	key := sha256.Sum256([]byte(filepath.Base(filepath.Dir(seed)) + "\x00" + filepath.Base(seed)))
	return setRelayCheckoutScope(ctx, bare, fmt.Sprintf("%x", key))
}

func setRelayCheckoutScope(ctx context.Context, path, scope string) error {
	if _, err := runGitOutputContext(ctx, "-C", path, "config", "--local", relayCheckoutScopeKey, scope); err != nil {
		return fmt.Errorf("record relay checkout scope: %w", err)
	}
	return nil
}

func relayCheckoutScope(ctx context.Context, path string) string {
	out, err := runGitOutputContext(ctx, "-C", path, "config", "--local", "--get", relayCheckoutScopeKey)
	if err != nil {
		return ""
	}
	scope := strings.TrimSpace(string(out))
	if len(scope) != 2*sha256.Size {
		return ""
	}
	return scope
}

// A task change may replace exactly the task segment. Both sides must
// independently carry the same scope. Never infer it from a repository name
// or a previous task URL, including in pre-upgrade workdirs.
func sameRelayCheckout(ctx context.Context, bare, path, oldURL string) bool {
	oldTask := wire.GitTaskID(oldURL)
	if oldTask == "" {
		return false
	}
	current, err := isolatedCheckoutOriginContext(ctx, bare)
	if err != nil {
		return false
	}
	task := wire.GitTaskID(current)
	if task == "" || !BareDirMatchesURL(filepath.Base(bare), current) ||
		strings.Replace(oldURL, "/api/relay/git/"+oldTask+"/", "/api/relay/git/"+task+"/", 1) != current {
		return false
	}
	scope := relayCheckoutScope(ctx, bare)
	return scope != "" && scope == relayCheckoutScope(ctx, path)
}

// Different relay tasks have different cache locks, but may target the
// same workdir. Take the path lock first and honor the caller's wait budget.
func (c *Cache) lockCheckoutContext(ctx context.Context, params WorktreeParams) (func(), error) {
	if wire.GitTaskID(params.RepoURL) == "" {
		return c.lockRepoURLContext(ctx, params.WorkspaceID, params.RepoURL)
	}
	path := filepath.Join(params.WorkDir, repoNameFromURL(params.RepoURL))
	lock := c.lockForRepo("checkout:" + path)
	if err := lock.LockContext(ctx); err != nil {
		return nil, err
	}
	unlock, err := c.lockRepoURLContext(ctx, params.WorkspaceID, params.RepoURL)
	if err != nil {
		lock.Unlock()
		return nil, err
	}
	return func() {
		unlock()
		lock.Unlock()
	}, nil
}
