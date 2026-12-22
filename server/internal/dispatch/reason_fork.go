package dispatch

// Reasons added by the Vertex fork, kept out of reason.go so upstream changes
// to that list merge cleanly.
const (
	// ReasonSharedLeaderUnresolved: the squad is led by a shared agent and the
	// server code asking for the run supplied no way to turn it into the copy
	// of the person the run is for. It points at the calling code, not at the
	// member: nothing the member sets up can fix it.
	ReasonSharedLeaderUnresolved ReasonCode = "shared_leader_unresolved"
	// ReasonSharedAgentSetupRequired: the person the run is for may use the
	// shared agent that leads the squad, but has no single copy of it on their
	// own computer. Choosing a computer, or keeping one copy, fixes it.
	ReasonSharedAgentSetupRequired ReasonCode = "shared_agent_setup_required"
	// ReasonSharedAgentUnavailable: the shared agent behind the target is not,
	// or no longer, shared with the person the run is for, was archived or was
	// made private. The target is their own copy or a squad the agent leads.
	ReasonSharedAgentUnavailable ReasonCode = "shared_agent_unavailable"
)
