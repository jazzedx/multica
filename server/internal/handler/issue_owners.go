package handler

import (
	"encoding/json"
	"net/http"
	"sort"
	"strconv"
)

// issueOwnersMaxIdentifiers bounds one lookup. A board window that names more
// tasks asks for the first ones and leaves the rest unlinked.
const issueOwnersMaxIdentifiers = 1000

type issueOwnersRequest struct {
	Identifiers []string `json:"identifiers"`
}

// IssueOwnerResponse names who drove one task: the person who asked for it,
// else the person behind its first run, else the member who created it, else
// the nearest visible ancestor's owner. OwnerID is null when nobody is found.
type IssueOwnerResponse struct {
	Identifier string  `json:"identifier"`
	IssueID    string  `json:"issue_id"`
	OwnerID    *string `json:"owner_id"`
}

// issueOwnersSQL resolves the owner of each requested issue with the same
// precedence as the collaboration snapshot's requester, inheriting from the
// nearest ancestor the caller may see when the issue itself names nobody.
//
// $1 workspace, $2 issue numbers, $3 hidden project ids.
const issueOwnersSQL = `
WITH RECURSIVE wanted AS (
    SELECT i.id, i.number
    FROM issue i
    WHERE i.workspace_id = $1::uuid AND i.number = ANY($2::int[])
      AND ($3::uuid[] IS NULL OR NOT (COALESCE(i.project_id,
          '00000000-0000-0000-0000-000000000000'::uuid) = ANY($3::uuid[])))
), chain AS (
    SELECT w.id AS origin, w.id AS node, 0 AS depth FROM wanted w
    UNION ALL
    SELECT c.origin, p.id, c.depth + 1
    FROM chain c
    JOIN issue cur ON cur.id = c.node
    JOIN issue p ON p.id = cur.parent_issue_id AND p.workspace_id = $1::uuid
    WHERE c.depth < 20
      AND ($3::uuid[] IS NULL OR NOT (COALESCE(p.project_id,
          '00000000-0000-0000-0000-000000000000'::uuid) = ANY($3::uuid[])))
), owners AS (
    SELECT c.origin, c.depth, COALESCE(
        i.requester_user_id,
        (SELECT COALESCE(atq.accountable_user_id, atq.originator_user_id)
         FROM agent_task_queue atq WHERE atq.issue_id = i.id
         ORDER BY atq.created_at, atq.id LIMIT 1),
        CASE WHEN i.creator_type = 'member' THEN i.creator_id END) AS owner_id
    FROM chain c JOIN issue i ON i.id = c.node
)
SELECT DISTINCT ON (w.id) w.id::text, w.number, o.owner_id::text
FROM wanted w
LEFT JOIN owners o ON o.origin = w.id AND o.owner_id IS NOT NULL
ORDER BY w.id, o.depth
`

// ResolveIssueOwners handles POST /api/workspaces/{id}/issue-owners. The
// pipeline board names tasks by identifier in commit and merge titles from
// any time range; this resolves them to their owners without loading the
// tasks themselves. Identifiers in another prefix, unknown numbers and tasks
// in projects the caller cannot see are left out of the answer.
func (h *Handler) ResolveIssueOwners(w http.ResponseWriter, r *http.Request) {
	workspaceID := workspaceIDFromRequest(r)
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceID, "workspace id")
	if !ok {
		return
	}
	if _, ok := h.workspaceMember(w, r, workspaceID); !ok {
		return
	}
	var req issueOwnersRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if len(req.Identifiers) > issueOwnersMaxIdentifiers {
		writeError(w, http.StatusBadRequest, "too many identifiers (max "+strconv.Itoa(issueOwnersMaxIdentifiers)+")")
		return
	}
	ws, err := h.Queries.GetWorkspace(r.Context(), wsUUID)
	if err != nil {
		writeError(w, http.StatusNotFound, "workspace not found")
		return
	}
	hidden, ok := h.requestHiddenProjects(w, r, workspaceID)
	if !ok {
		return
	}

	seen := map[int32]struct{}{}
	numbers := make([]int32, 0, len(req.Identifiers))
	for _, identifier := range req.Identifiers {
		number, ok := parseWorkspaceIdentifier(identifier, ws.IssuePrefix)
		if !ok {
			continue
		}
		if _, dup := seen[number]; dup {
			continue
		}
		seen[number] = struct{}{}
		numbers = append(numbers, number)
	}
	owners := make([]IssueOwnerResponse, 0, len(numbers))
	if len(numbers) > 0 {
		rows, err := h.DB.Query(r.Context(), issueOwnersSQL, wsUUID, numbers, hidden.Param())
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to resolve issue owners")
			return
		}
		defer rows.Close()
		for rows.Next() {
			var issueID string
			var number int32
			var ownerID *string
			if err := rows.Scan(&issueID, &number, &ownerID); err != nil {
				writeError(w, http.StatusInternalServerError, "failed to resolve issue owners")
				return
			}
			owners = append(owners, IssueOwnerResponse{
				Identifier: ws.IssuePrefix + "-" + strconv.Itoa(int(number)),
				IssueID:    issueID,
				OwnerID:    ownerID,
			})
		}
		if err := rows.Err(); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to resolve issue owners")
			return
		}
	}
	sort.Slice(owners, func(a, b int) bool { return owners[a].Identifier < owners[b].Identifier })
	writeJSON(w, http.StatusOK, map[string]any{"owners": owners})
}
