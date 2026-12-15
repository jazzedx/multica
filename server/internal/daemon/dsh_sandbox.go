package daemon

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
)

const dshSandboxPatchName = "dsh-sandbox.patch.yml"

// writeDshSandboxPatch writes the Cordis patch that lets a dsh task's
// workspace-write sandbox write the workspace's repo cache. Checkouts are
// linked worktrees whose Git directory lives in that cache, outside the
// session directory, so fetch, commit, and every other write to the Git
// directory is denied without the grant. A patch replaces the row's whole
// config, so the base mode and root defaults are restated.
func writeDshSandboxPatch(taskRoot, repoCacheDir string) (string, error) {
	if err := os.MkdirAll(repoCacheDir, 0o755); err != nil {
		return "", err
	}
	// The sandbox rejects symlinked grants, so pass the physical directory.
	physical, err := filepath.EvalSymlinks(repoCacheDir)
	if err != nil {
		return "", err
	}
	physical, err = filepath.Abs(physical)
	if err != nil {
		return "", err
	}
	quoted, err := json.Marshal(physical)
	if err != nil {
		return "", err
	}
	patch := fmt.Sprintf(`- id: sandbox-policy
  config:
    mode: !!js process.env.DSH_PERMISSION_MODE ?? 'workspace-write'
    workspaceRoot: !!js process.cwd()
    additionalWritableRoots:
      - %s
`, quoted)
	path := filepath.Join(taskRoot, dshSandboxPatchName)
	if err := os.WriteFile(path, []byte(patch), 0o600); err != nil {
		return "", err
	}
	return path, nil
}
