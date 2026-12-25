package platformusage

import (
	"reflect"
	"testing"
)

func TestParseScope(t *testing.T) {
	known := map[string]struct{}{"ws-1": {}, "ws-2": {}}
	cases := []struct {
		raw   string
		want  Scope
		valid bool
	}{
		{"", Scope{Kind: ScopeAll}, true},
		{"all", Scope{Kind: ScopeAll}, true},
		{"mine", Scope{Kind: ScopeMine}, true},
		{"ws-1", Scope{Kind: ScopeWorkspace, WorkspaceID: "ws-1"}, true},
		{"ws-9", Scope{}, false},
		{"everything", Scope{}, false},
	}
	for _, tc := range cases {
		got, ok := ParseScope(tc.raw, known)
		if ok != tc.valid || got != tc.want {
			t.Errorf("ParseScope(%q) = (%+v, %v), want (%+v, %v)", tc.raw, got, ok, tc.want, tc.valid)
		}
	}
}

func TestScopeEcho(t *testing.T) {
	if got := (Scope{Kind: ScopeAll}).Echo(); got != "all" {
		t.Errorf("all echo = %q", got)
	}
	if got := (Scope{Kind: ScopeMine}).Echo(); got != "mine" {
		t.Errorf("mine echo = %q", got)
	}
	if got := (Scope{Kind: ScopeWorkspace, WorkspaceID: "ws-1"}).Echo(); got != "ws-1" {
		t.Errorf("workspace echo = %q", got)
	}
}

func TestScopeWorkspaceIDs(t *testing.T) {
	all := []string{"ws-1", "ws-2", "ws-3"}
	viewer := []string{"ws-3", "ws-1"}
	cases := []struct {
		name  string
		scope Scope
		want  []string
	}{
		{"all keeps order", Scope{Kind: ScopeAll}, []string{"ws-1", "ws-2", "ws-3"}},
		{"mine keeps the order of all", Scope{Kind: ScopeMine}, []string{"ws-1", "ws-3"}},
		{"workspace", Scope{Kind: ScopeWorkspace, WorkspaceID: "ws-2"}, []string{"ws-2"}},
		{"unknown workspace covers nothing", Scope{Kind: ScopeWorkspace, WorkspaceID: "ws-9"}, nil},
	}
	for _, tc := range cases {
		got := tc.scope.WorkspaceIDs(all, viewer)
		if !reflect.DeepEqual(got, tc.want) {
			t.Errorf("%s: WorkspaceIDs = %v, want %v", tc.name, got, tc.want)
		}
	}
}
