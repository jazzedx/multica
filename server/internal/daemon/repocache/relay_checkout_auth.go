package repocache

import (
	"context"
	"fmt"
	"strings"
)

// applyRelayCheckoutAuthContext records the task's relay Authorization header
// in the checkout's own Git config, next to the credential-helper reset.
//
// The daemon also hands the header to the agent through the task process
// environment (GIT_CONFIG_GLOBAL or GIT_CONFIG_PARAMETERS), but a caller
// adapter or agent shell can rebuild a child environment and drop those
// variables. Git commands started in the workdir — `git sparse-checkout
// disable`, a lazy promisor fetch, an editor's fetch — then reach the relay
// without a header and fail with 403 stage=credential. Git reads the
// repository-local config regardless of its environment, so recording the
// header there keeps those commands authenticated for the task's lifetime.
//
// The header is scoped to the task's relay URL, which carries the task ID and
// therefore changes for every run. A kept checkout reused by a later task has
// its origin rewritten to the new URL before this runs; the previous URL's
// entries are pruned so an expired token is not left behind.
func (c *Cache) applyRelayCheckoutAuthContext(ctx context.Context, checkoutPath, repoURL string) error {
	auth, _ := ctx.Value(gitAuthKey{}).(gitHTTPAuth)
	if checkoutPath == "" || auth.relayURL == "" || auth.authorization == "" {
		return nil
	}
	if auth.relayURL != repoURL {
		return nil
	}
	headerKey := "http." + auth.relayURL + ".extraHeader"
	redirectKey := "http." + auth.relayURL + ".followRedirects"
	if err := removeStaleRelayAuthConfig(ctx, checkoutPath, headerKey, redirectKey); err != nil {
		return err
	}
	for _, kv := range [][2]string{
		{headerKey, "Authorization: " + auth.authorization},
		{redirectKey, "false"},
	} {
		if out, err := runGitCombinedOutputContext(ctx, "-C", checkoutPath, "config", "--local", kv[0], kv[1]); err != nil {
			return fmt.Errorf("record relay checkout authorization: %s: %w", strings.TrimSpace(string(out)), err)
		}
	}
	return nil
}

// removeStaleRelayAuthConfig drops relay header entries for previous task URLs
// from the checkout config, keeping the entries passed in keep.
func removeStaleRelayAuthConfig(ctx context.Context, checkoutPath string, keep ...string) error {
	out, err := runGitCombinedOutputContext(ctx, "-C", checkoutPath, "config", "--local", "--name-only", "--get-regexp", `^http\..*\.(extraHeader|followRedirects)$`)
	if err != nil {
		// git config --get-regexp exits 1 when nothing matches.
		if strings.TrimSpace(string(out)) == "" {
			return nil
		}
		return fmt.Errorf("list relay checkout authorization: %s: %w", strings.TrimSpace(string(out)), err)
	}
	for _, line := range strings.Split(string(out), "\n") {
		name := strings.TrimSpace(line)
		if name == "" || !strings.Contains(strings.ToLower(name), "/api/relay/git/") {
			continue
		}
		if relayAuthConfigKept(name, keep) {
			continue
		}
		if out, err := runGitCombinedOutputContext(ctx, "-C", checkoutPath, "config", "--local", "--unset-all", name); err != nil {
			return fmt.Errorf("remove stale relay checkout authorization: %s: %w", strings.TrimSpace(string(out)), err)
		}
	}
	return nil
}

func relayAuthConfigKept(name string, keep []string) bool {
	for _, key := range keep {
		if strings.EqualFold(name, key) {
			return true
		}
	}
	return false
}
