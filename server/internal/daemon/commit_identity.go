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
