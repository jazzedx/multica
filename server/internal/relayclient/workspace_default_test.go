//go:build linux || windows

package relayclient

import (
	"os"
	"path/filepath"
	"testing"
)

// A registered station admits workspace connections without the operator
// editing its manifest: only an explicit false turns them off.
func TestWorkspaceConnectionsDefaultToEnabled(t *testing.T) {
	for _, tc := range []struct {
		name    string
		manifest string
		write   bool
		want    bool
	}{
		{name: "no manifest", want: true},
		{name: "no key", manifest: `{"resources":[]}`, write: true, want: true},
		{name: "enabled", manifest: `{"trust_workspace_connections":true}`, write: true, want: true},
		{name: "disabled", manifest: `{"trust_workspace_connections":false}`, write: true, want: false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			dir := t.TempDir()
			if err := os.Chmod(dir, 0700); err != nil {
				t.Fatal(err)
			}
			if tc.write {
				if err := os.WriteFile(filepath.Join(dir, "resources.json"), []byte(tc.manifest), 0600); err != nil {
					t.Fatal(err)
				}
			}
			resources, err := loadResources(dir)
			if err != nil {
				t.Fatal(err)
			}
			if resources.trustWorkspaceConnections != tc.want {
				t.Fatalf("trustWorkspaceConnections = %v, want %v", resources.trustWorkspaceConnections, tc.want)
			}
		})
	}
}
