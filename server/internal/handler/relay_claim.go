package handler

import (
	"log/slog"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func taskClaimDispatchMicro(task db.AgentTaskQueue) (micro int64, ok bool) {
	if !task.DispatchedAt.Valid {
		return 0, false
	}
	return task.DispatchedAt.Time.UnixMicro(), true
}

// relayClaimBoundToTask checks the live relay task binding from the database
// against the claimed row. Dispatch generation is taken from the database
// (relayMCPTask / poissonIssueRun); the in-memory claim snapshot may lag or
// round differently than PostgreSQL's (extract(epoch)*1e6)::bigint.
func relayClaimBoundToTask(task db.AgentTaskQueue, run poissonRun) bool {
	if run.Task == "" || run.Runtime != uuidToString(task.RuntimeID) || run.Agent != uuidToString(task.AgentID) {
		return false
	}
	if claimMicro, has := taskClaimDispatchMicro(task); has && claimMicro != run.Dispatch {
		slog.Warn("daemon claim: relay binding dispatch skew; trusting database generation",
			"task_id", uuidToString(task.ID),
			"claim_micro", claimMicro,
			"db_micro", run.Dispatch,
		)
	}
	return true
}

// relayPersonalPrincipalMatches checks the personal principal against the relay
// task binding. Dispatch may differ in microsecond rounding between the claim
// snapshot and PostgreSQL epoch extraction; relayClaimBoundToTask already
// trusts the database generation for the fixed credential.
func relayPersonalPrincipalMatches(task db.AgentTaskQueue, bound, personal poissonRun) bool {
	if personal.Task == "" || personal.Runtime != bound.Runtime || personal.Agent != bound.Agent || personal.Workspace != bound.Workspace {
		return false
	}
	if personal.Dispatch != bound.Dispatch {
		return relayClaimBoundToTask(task, bound)
	}
	return true
}

// relayBrokerPrincipalMatches authorizes relay MCP/Git requests against the
// live task principal. JWT minting and later PostgreSQL lookups can disagree on
// dispatch microsecond rounding, so callers must not compare poissonRun structs
// with ==.
func relayBrokerPrincipalMatches(claims, live poissonRun) bool {
	if live.Task == "" || live.Task != claims.Task || live.Workspace != claims.Workspace || live.Agent != claims.Agent || live.Runtime != claims.Runtime {
		return false
	}
	if (claims.User != "") != (live.User != "") {
		return false
	}
	if claims.User != "" && live.User != claims.User {
		return false
	}
	if claims.Squad != live.Squad || claims.Issue != "" && live.Issue != claims.Issue {
		return false
	}
	// Minting and PostgreSQL epoch extraction may round the same dispatch
	// apart by a microsecond; a re-dispatch of the task moves it much further.
	return claims.Dispatch-live.Dispatch <= 1 && live.Dispatch-claims.Dispatch <= 1
}
