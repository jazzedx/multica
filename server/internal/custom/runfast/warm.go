package runfast

// WarmReuse values recorded on the context receipt. They describe which reuse
// facts already held at launch; none of them changes the worktree lifecycle.
const (
	WarmReuseFallbackFresh        = "fallback_fresh"
	WarmReuseReusedSessionWorkdir = "reused_session_workdir"
	WarmReuseReusedWorkdir        = "reused_workdir"
	WarmReuseReusedSession        = "reused_session"
	WarmReuseCold                 = "cold"
)

// WarmReuse derives the receipt value from launch facts in priority order:
// a cold retry after a rejected resume wins, then a reused workdir combined
// with a resumed session, then each fact alone, then cold.
func WarmReuse(envReused, resumedSession, freshRetry bool) string {
	switch {
	case freshRetry:
		return WarmReuseFallbackFresh
	case envReused && resumedSession:
		return WarmReuseReusedSessionWorkdir
	case envReused:
		return WarmReuseReusedWorkdir
	case resumedSession:
		return WarmReuseReusedSession
	default:
		return WarmReuseCold
	}
}

// IsValidWarmReuse reports whether s is one of the five receipt values.
func IsValidWarmReuse(s string) bool {
	switch s {
	case WarmReuseFallbackFresh,
		WarmReuseReusedSessionWorkdir,
		WarmReuseReusedWorkdir,
		WarmReuseReusedSession,
		WarmReuseCold:
		return true
	default:
		return false
	}
}
