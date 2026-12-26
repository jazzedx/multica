package platformusage

import "strings"

// ScopeKind is which workspaces the board covers.
type ScopeKind string

const (
	// ScopeAll covers every workspace in the instance.
	ScopeAll ScopeKind = "all"
	// ScopeMine covers the workspaces the viewer is a member of.
	ScopeMine ScopeKind = "mine"
	// ScopeWorkspace covers one named workspace.
	ScopeWorkspace ScopeKind = "workspace"
)

// Scope is the parsed `scope` query parameter.
type Scope struct {
	Kind ScopeKind
	// WorkspaceID is set only for ScopeWorkspace.
	WorkspaceID string
}

// ParseScope validates the `scope` query parameter. An empty value and "all"
// mean every workspace; "mine" means the viewer's workspaces; any other value
// must name a workspace of the instance (`known`), otherwise it is invalid.
func ParseScope(raw string, known map[string]struct{}) (Scope, bool) {
	value := strings.TrimSpace(raw)
	switch {
	case value == "", value == string(ScopeAll):
		return Scope{Kind: ScopeAll}, true
	case value == string(ScopeMine):
		return Scope{Kind: ScopeMine}, true
	}
	if _, ok := known[value]; !ok {
		return Scope{}, false
	}
	return Scope{Kind: ScopeWorkspace, WorkspaceID: value}, true
}

// Echo is the value the response repeats for the parsed scope.
func (s Scope) Echo() string {
	if s.Kind == ScopeWorkspace {
		return s.WorkspaceID
	}
	return string(s.Kind)
}

// WorkspaceIDs resolves the scope to the workspace ids it covers, keeping the
// order of `all` so every derived list stays stable. A ScopeWorkspace whose id
// is not in `all` covers nothing.
func (s Scope) WorkspaceIDs(all, viewer []string) []string {
	switch s.Kind {
	case ScopeAll:
		return append([]string(nil), all...)
	case ScopeWorkspace:
		for _, id := range all {
			if id == s.WorkspaceID {
				return []string{id}
			}
		}
		return nil
	case ScopeMine:
		mine := make(map[string]struct{}, len(viewer))
		for _, id := range viewer {
			mine[id] = struct{}{}
		}
		out := make([]string, 0, len(viewer))
		for _, id := range all {
			if _, ok := mine[id]; ok {
				out = append(out, id)
			}
		}
		return out
	}
	return nil
}
