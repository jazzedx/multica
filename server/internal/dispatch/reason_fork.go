package dispatch

// Reasons added by the Vertex fork, kept out of reason.go so upstream changes
// to that list merge cleanly.
const (
	// ReasonSharedLeaderUnresolved: the squad is led by a shared agent and the
	// server code asking for the run supplied no way to turn it into the copy
	// of the person the run is for. It points at the calling code, not at the
	// member: nothing the member sets up can fix it.
	ReasonSharedLeaderUnresolved ReasonCode = "shared_leader_unresolved"
)
