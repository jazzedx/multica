package handler

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"slices"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type watchPreferences struct {
	Preference string   `json:"preference"`
	Branches   []string `json:"branches"`
	Email      bool     `json:"email"`
	Lark       bool     `json:"lark"`
}
type watchOptions struct {
	watchPreferences
	Owners    []string `json:"owners"`
	CanManage bool     `json:"can_manage"`
	IsOwner   bool     `json:"is_owner"`
	Available bool     `json:"available"`
}
type watchUpdate struct {
	watchPreferences
	Owners         *[]string `json:"owners"`
	PreviousOwners *[]string `json:"previous_owners"`
}

var watchBranchName = regexp.MustCompile(`^[^[:cntrl:][:space:]~^:?*\[\\,]{1,200}$`)

func validWatchBranches(items []string) bool {
	if len(items) == 0 || len(items) > 32 {
		return false
	}
	if len(items) == 1 && items[0] == "*" {
		return true
	}
	seen := map[string]bool{}
	for _, s := range items {
		if seen[s] || !watchBranchName.MatchString(s) || strings.HasPrefix(s, "-") || strings.Contains(s, "..") || strings.Contains(s, "@{") || strings.HasSuffix(s, ".") {
			return false
		}
		for _, seg := range strings.Split(s, "/") {
			if seg == "" || strings.HasPrefix(seg, ".") || strings.HasSuffix(seg, ".lock") {
				return false
			}
		}
		seen[s] = true
	}
	return true
}

func (s repositorySource) sharedWatchSource() bool {
	if s.Provider == "ssh" {
		return s.sshReport != nil
	}
	if s.relayConnection != nil {
		return s.boardToken != "" && s.relayConnection.Provider == "gitlab" && relayHTTPS(s.relayConnection.InstanceUrl) && len(s.Name) <= 4096 && relayRepository.MatchString(s.Name)
	}
	return s.Status == "ready" && (s.boardToken != "" || s.personalConnection == nil && (s.tokenCiphertext != "" || len(s.installations) > 0))
}

func (h *Handler) repositoryWatch(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	uid, ok := requireUserID(w, r)
	if !ok {
		return
	}
	if isMachineCredentialActor(r) {
		writeError(w, 403, humanActorOnlyMessage)
		return
	}
	sources, ws, member, ok := h.activitySources(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	if member.WorkspaceID != ws || uuidToString(member.UserID) != uid || !roleAllowed(member.Role, "owner", "admin", "member") || (ctxWorkspaceID(ctx) != "" && ctxWorkspaceID(ctx) != uuidToString(ws)) {
		writeError(w, 403, "workspace member required")
		return
	}
	id := chi.URLParam(r, "repoId")
	index := slices.IndexFunc(sources, func(s repositorySource) bool { return s.ID == id })
	if index < 0 {
		writeError(w, 404, "repository not found")
		return
	}
	available := sources[index].Status == "ready" && sources[index].sharedWatchSource()
	if r.Method == http.MethodGet {
		out, err := readWatch(ctx, h.DB, member, id)
		if err != nil {
			writeError(w, 500, "cannot read repository notifications")
			return
		}
		out.Available = available
		writeJSON(w, 200, out)
		return
	}
	var in watchUpdate
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 32768))
	dec.DisallowUnknownFields()
	if dec.Decode(&in) != nil || dec.Decode(&struct{}{}) != io.EOF || !validWatchBranches(in.Branches) || !slices.Contains([]string{"auto", "on", "off"}, in.Preference) || (in.Owners == nil) != (in.PreviousOwners == nil) {
		writeError(w, 400, "invalid watch settings")
		return
	}
	if !available && (in.Owners != nil || in.Preference != "off" || in.Lark || in.Email) {
		writeError(w, 403, "shared repository access required")
		return
	}
	if code, err := h.updateWatch(ctx, member, id, in); err != nil {
		if code == 500 {
			writeError(w, 500, "cannot save repository notifications")
		} else {
			writeError(w, code, err.Error())
		}
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func readWatch(ctx context.Context, q dbExecutor, member db.Member, repo string) (watchOptions, error) {
	out := watchOptions{watchPreferences: watchPreferences{Preference: "auto", Branches: []string{"main", "master", "develop", "dev", "vertex-dev"}}, Owners: []string{}, CanManage: roleAllowed(member.Role, "admin", "owner")}
	rows, err := q.Query(ctx, `SELECT w.member_id,w.is_owner,w.preference,w.branches,w.email,w.lark
 FROM repository_watch w JOIN member m ON m.id=w.member_id AND m.workspace_id=w.workspace_id
 JOIN "user" u ON u.id=m.user_id AND u.kind='human' AND u.deleted_at IS NULL
 WHERE w.workspace_id=$1 AND w.repository_id=$2 AND m.role IN ('admin','member','owner')
 AND (w.member_id=$3 OR w.is_owner) ORDER BY w.member_id`, member.WorkspaceID, repo, member.ID)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	for rows.Next() {
		var id pgtype.UUID
		var owner bool
		var prefs watchPreferences
		if err := rows.Scan(&id, &owner, &prefs.Preference, &prefs.Branches, &prefs.Email, &prefs.Lark); err != nil {
			return out, err
		}
		if owner {
			out.Owners = append(out.Owners, uuidToString(id))
		}
		if member.ID == id {
			out.watchPreferences = prefs
			out.IsOwner = owner
		}
	}
	return out, rows.Err()
}

func (h *Handler) updateWatch(ctx context.Context, member db.Member, repo string, in watchUpdate) (int, error) {
	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		return 500, err
	}
	defer tx.Rollback(ctx)
	ws := member.WorkspaceID
	if _, err = tx.Exec(ctx, "SELECT pg_advisory_xact_lock(hashtextextended($1,0))", "watch:"+repo); err != nil {
		return 500, err
	}
	err = tx.QueryRow(ctx, `SELECT m.role FROM member m JOIN "user" u ON u.id=m.user_id
 WHERE m.id=$1 AND m.workspace_id=$2 AND m.user_id=$3 AND m.role IN ('member','admin','owner')
 AND u.kind='human' AND u.deleted_at IS NULL FOR SHARE OF m`, member.ID, ws, member.UserID).Scan(&member.Role)
	if err != nil {
		return 403, errors.New("workspace member required")
	}
	if in.Owners != nil {
		if !roleAllowed(member.Role, "owner", "admin") {
			return 403, errors.New("admin required")
		}
		current, err := readWatch(ctx, tx, member, repo)
		if err != nil {
			return 500, err
		}
		slices.Sort(*in.PreviousOwners)
		if !slices.Equal(current.Owners, *in.PreviousOwners) {
			return 409, errors.New("owners changed")
		}
		owners := make([]pgtype.UUID, 0, len(*in.Owners))
		for _, raw := range *in.Owners {
			id, err := util.ParseUUID(raw)
			if err != nil || slices.Contains(owners, id) {
				return 400, errors.New("invalid member")
			}
			owners = append(owners, id)
		}
		_, err = tx.Exec(ctx, `UPDATE repository_watch SET is_owner=false,updated_at=now()
 WHERE workspace_id=$1 AND repository_id=$2 AND is_owner AND NOT (member_id=ANY($3::uuid[]))`, ws, repo, owners)
		if err != nil {
			return 500, err
		}
		result, err := tx.Exec(ctx, `INSERT INTO repository_watch (workspace_id,repository_id,member_id,is_owner)
 SELECT m.workspace_id,$2,m.id,true FROM member m JOIN "user" u ON u.id=m.user_id
 WHERE m.workspace_id=$1 AND m.id=ANY($3::uuid[]) AND m.role IN ('owner','admin','member') AND u.kind='human' AND u.deleted_at IS NULL
 ON CONFLICT(workspace_id,repository_id,member_id) DO UPDATE SET is_owner=true,
 updated_at=CASE WHEN repository_watch.is_owner THEN repository_watch.updated_at ELSE now() END`, ws, repo, owners)
		if err != nil {
			return 500, err
		}
		if int(result.RowsAffected()) != len(owners) {
			return 400, errors.New("invalid member")
		}
	}
	_, err = tx.Exec(ctx, `INSERT INTO repository_watch(workspace_id,repository_id,member_id,preference,branches,email,lark)
 VALUES($1,$2,$3,$4,$5,$6,$7)
 ON CONFLICT(workspace_id,repository_id,member_id) DO UPDATE SET
 preference=excluded.preference,branches=excluded.branches,email=excluded.email,lark=excluded.lark,updated_at=now()`, ws, repo, member.ID, in.Preference, in.Branches, in.Email, in.Lark)
	if err != nil {
		return 500, err
	}
	if err := tx.Commit(ctx); err != nil {
		return 500, err
	}
	return http.StatusNoContent, nil
}
