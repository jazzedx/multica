package daemon

import "github.com/multica-ai/multica/server/internal/daemon/execenv"

// preserveReusableArtifactCaches keeps pattern-matched dependency and build
// caches (node_modules, dist, .turbo, ...) in an environment that a later run
// resumes, instead of dropping them after the short GCArtifactTTL idle window.
//
// A resumed environment on the same issue, chat, or doc reuses its workdir, so
// the artifacts are not disposable scratch: deleting them costs a full
// dependency install and rebuild on the next run, which is exactly what an
// active conversation sees when it pauses overnight. Whole-environment
// retention (terminal cleanup, the completed-task TTL), the daemon's own
// managed Codex caches, and disk-quota LRU eviction still bound what stays on
// disk; only the unconditional scheduled sweep of the reusable workdir is
// skipped. Set MULTICA_GC_PRESERVE_REUSABLE_ARTIFACTS=0 to restore the
// upstream artifact-only cleanup.
//
// local_directory tasks point WorkDir at the user's own tree, so their
// envRoot artifacts are a different policy and keep the upstream behavior.
func (d *Daemon) preserveReusableArtifactCaches(meta *execenv.GCMeta, action gcAction) gcAction {
	if !d.cfg.GCPreserveReusableArtifacts || meta == nil || meta.LocalDirectory {
		return action
	}
	switch meta.Kind {
	case execenv.GCKindIssue, execenv.GCKindChat, execenv.GCKindDoc:
	default:
		return action
	}
	switch action {
	case gcActionCleanArtifacts, gcActionCleanChatArtifacts:
		return gcActionSkip
	default:
		return action
	}
}
