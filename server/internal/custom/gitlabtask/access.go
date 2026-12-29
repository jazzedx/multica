package gitlabtask

import (
	"strings"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
	wire "github.com/multica-ai/multica/server/pkg/relayprotocol"
)

// Access pins both repositories to one task project and one connection.
type Access struct {
	Connection db.VcsConnection
	Project    string
	Scope      Scope
}

func SameIdentity(a, b wire.Auth) bool {
	return a.Mode == b.Mode && a.Username == b.Username && a.Secret == b.Secret
}

func SameConnection(conn db.VcsConnection, current []db.VcsConnection) bool {
	for _, c := range current {
		if c.ID == conn.ID {
			return c.WorkspaceID == conn.WorkspaceID && c.InstanceUrl == conn.InstanceUrl && c.Provider == conn.Provider && c.AuthMode == conn.AuthMode && c.RelayID == conn.RelayID && c.UpdatedAt == conn.UpdatedAt
		}
	}
	return false
}

type Paths map[string]bool

func (paths Paths) Has(path string) bool { return paths[strings.ToLower(path)] }

func (a Access) Current(conns []db.VcsConnection, project string, paths Paths) bool {
	return project == a.Project && SameConnection(a.Connection, conns) && a.Scope.Allowed(paths.Has)
}
