package daemon

import "github.com/multica-ai/multica/server/internal/daemon/repocache"

// TaskAttribution is the subset of the claim's attribution the daemon reads.
type TaskAttribution struct {
	// Precise is false for degraded sources (owner fallback, backfill,
	// unattributed), which must not be presented as the work's author.
	Precise   bool             `json:"precise"`
	Initiator *AttributionUser `json:"initiator,omitempty"`
}

type AttributionUser struct {
	Name  string `json:"name,omitempty"`
	Email string `json:"email,omitempty"`
}

// taskCommitIdentity names the human a task's commits are attributed to: the
// member who requested the run, else the precisely attributed accountable
// human (an autopilot rule's owner). Empty leaves the machine's identity.
func taskCommitIdentity(task Task) repocache.CommitIdentity {
	if task.InitiatorEmail != "" {
		return commitIdentity(task.InitiatorName, task.InitiatorEmail)
	}
	if a := task.Attribution; a != nil && a.Precise && a.Initiator != nil && a.Initiator.Email != "" {
		return commitIdentity(a.Initiator.Name, a.Initiator.Email)
	}
	return repocache.CommitIdentity{}
}

func commitIdentity(name, email string) repocache.CommitIdentity {
	if name == "" {
		name = email
	}
	return repocache.CommitIdentity{Name: name, Email: email}
}

// applyCommitIdentityEnv writes the requester's identity into the agent
// process environment, so `git commit` inside ANY checkout the agent uses
// authors the work as the member who asked for it. The shared machine
// gitconfig and a checkout's own user.* (a sticky `vertex-admin`, say) must
// not outrank the requester: commit metadata is what the code host credits
// each person's contribution from, and only Git's environment identity sits
// above all file-scoped config.
//
// A run with no precise requester leaves the inherited environment untouched
// rather than inventing an author (VTX-91).
func applyCommitIdentityEnv(env map[string]string, task Task) {
	id := taskCommitIdentity(task)
	if id.Name == "" || id.Email == "" {
		return
	}
	env["GIT_AUTHOR_NAME"] = id.Name
	env["GIT_AUTHOR_EMAIL"] = id.Email
	env["GIT_COMMITTER_NAME"] = id.Name
	env["GIT_COMMITTER_EMAIL"] = id.Email
}
