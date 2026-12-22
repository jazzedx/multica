package service

import db "github.com/multica-ai/multica/server/pkg/db/generated"

// copyWaitsForComputer reports whether a run may be queued on a squad leader
// that cannot start now. A personal copy is bound to one member's own computer,
// which is often just closed, so its run waits there. Any other leader keeps
// the stricter rule, and so does a computer that needs a repair.
func copyWaitsForComputer(leader db.Agent, verdict AgentVerdict) bool {
	return leader.DefinitionSourceID.Valid && !verdict.Blocked()
}
