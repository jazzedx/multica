package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"path"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/externalwiki"
	"github.com/multica-ai/multica/server/internal/kbsync"
	"github.com/multica-ai/multica/server/internal/poissonaccount"
	"github.com/multica-ai/multica/server/internal/relay"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// External knowledge base sync. A source names one remote wiki reachable
// through a workspace relay and the member whose domain account reads it. A
// run copies the remote page tree into the workspace docs; nothing ever
// travels the other way.

const (
	docSyncSourceNameMaxLen = 120
	docSyncRunTimeout       = 30 * time.Minute
	docSyncStaleRunAfter    = 2 * time.Hour
	docSyncRemoteIDMaxLen   = 200
	docSyncAssetMaxBytes    = 2 << 20
	docSyncSelectionMax     = 5000
	docSyncPreviewTimeout   = 90 * time.Second
	docSyncBaseURLMaxLen    = 500
)

// docSyncAdapterFor maps a provider to the relay adapter that can serve it.
var docSyncAdapterFor = map[string]string{
	string(kbsync.ProviderConfluence): "confluence",
	string(kbsync.ProviderOnes):       "ones-wiki",
	string(kbsync.ProviderFeishu):     "feishu",
	string(kbsync.ProviderDingtalk):   "dingtalk",
}

// docSyncProviderNames is what a client may submit as a provider.
const docSyncProviderNames = "ones、confluence、feishu 或 dingtalk"

type DocSyncRunResponse struct {
	ID             string  `json:"id"`
	SourceID       string  `json:"source_id"`
	Status         string  `json:"status"`
	DocsCreated    int32   `json:"docs_created"`
	DocsUpdated    int32   `json:"docs_updated"`
	DocsDeleted    int32   `json:"docs_deleted"`
	FoldersCreated int32   `json:"folders_created"`
	FoldersDeleted int32   `json:"folders_deleted"`
	AssetsSkipped  int32   `json:"assets_skipped"`
	Error          string  `json:"error"`
	StartedAt      string  `json:"started_at"`
	FinishedAt     *string `json:"finished_at"`
}

type DocSyncSourceResponse struct {
	ID              string   `json:"id"`
	WorkspaceID     string   `json:"workspace_id"`
	Name            string   `json:"name"`
	Provider        string   `json:"provider"`
	Connection      string   `json:"connection"`
	RelayID         string   `json:"relay_id"`
	MCPServerID     string   `json:"mcp_server_id"`
	BaseURL         string   `json:"base_url"`
	RemoteSpace     string   `json:"remote_space"`
	RemoteSpaceName string   `json:"remote_space_name"`
	RemoteRootID    string   `json:"remote_root_id"`
	RemoteSelection []string `json:"remote_selection"`
	TargetFolderID  *string  `json:"target_folder_id"`
	Enabled         bool     `json:"enabled"`
	CreatedByType   string   `json:"created_by_type"`
	CreatedByID     string   `json:"created_by_id"`
	LastStatus      *string  `json:"last_status"`
	LastError       string   `json:"last_error"`
	// HasToken reports that the source authenticates with its own personal
	// access token. The token itself is write-only.
	HasToken bool `json:"has_token"`
	// Team is the ONES team a token connection belongs to. Empty for a
	// Confluence token and for a domain-account source.
	Team string `json:"team"`
	// AppID names the application a Feishu or DingTalk source signs in with.
	// The application secret is write-only, like a token.
	AppID     string              `json:"app_id"`
	LastRunAt *string             `json:"last_run_at"`
	LastRun   *DocSyncRunResponse `json:"last_run"`
	CreatedAt string              `json:"created_at"`
	UpdatedAt string              `json:"updated_at"`
}

type docSyncSourceRow struct {
	ID              string
	WorkspaceID     string
	Name            string
	Provider        string
	Connection      string
	RelayID         string
	MCPServerID     string
	BaseURL         string
	AppID           string
	RemoteSpace     string
	RemoteSpaceName string
	RemoteRootID    string
	RemoteSelection []string
	TargetFolderID  *string
	Enabled         bool
	CreatedByType   string
	CreatedByID     string
	LastStatus      *string
	LastError       string
	PATSealed       string
	PATTeam         string
	LastRunAt       pgtype.Timestamptz
	CreatedAt       time.Time
	UpdatedAt       time.Time
}

type docSyncRunRow struct {
	ID             pgtype.UUID
	WorkspaceID    pgtype.UUID
	SourceID       pgtype.UUID
	Status         string
	DocsCreated    int32
	DocsUpdated    int32
	DocsDeleted    int32
	FoldersCreated int32
	FoldersDeleted int32
	AssetsSkipped  int32
	Error          string
	StartedAt      pgtype.Timestamptz
	FinishedAt     pgtype.Timestamptz
}

const docSyncSourceColumns = `id::text, workspace_id::text, name, provider, connection,
COALESCE(relay_id::text, ''), COALESCE(mcp_server_id::text, ''), base_url, app_id,
remote_space, remote_space_name, remote_root_id, remote_selection, target_folder_id::text, enabled,
created_by_type, created_by_id::text, last_status, last_error, pat_sealed, pat_team, last_run_at, created_at, updated_at`

const docSyncRunColumns = `id, workspace_id, source_id, status, docs_created, docs_updated, docs_deleted,
folders_created, folders_deleted, assets_skipped, error, started_at, finished_at`

func scanDocSyncSource(scanner interface{ Scan(...any) error }) (docSyncSourceRow, error) {
	var row docSyncSourceRow
	err := scanner.Scan(&row.ID, &row.WorkspaceID, &row.Name, &row.Provider, &row.Connection,
		&row.RelayID, &row.MCPServerID, &row.BaseURL, &row.AppID,
		&row.RemoteSpace, &row.RemoteSpaceName, &row.RemoteRootID, &row.RemoteSelection, &row.TargetFolderID,
		&row.Enabled, &row.CreatedByType, &row.CreatedByID,
		&row.LastStatus, &row.LastError, &row.PATSealed, &row.PATTeam, &row.LastRunAt, &row.CreatedAt, &row.UpdatedAt)
	return row, err
}

func scanDocSyncRun(scanner interface{ Scan(...any) error }) (docSyncRunRow, error) {
	var row docSyncRunRow
	err := scanner.Scan(&row.ID, &row.WorkspaceID, &row.SourceID, &row.Status, &row.DocsCreated, &row.DocsUpdated,
		&row.DocsDeleted, &row.FoldersCreated, &row.FoldersDeleted, &row.AssetsSkipped, &row.Error, &row.StartedAt, &row.FinishedAt)
	return row, err
}

func (h *Handler) docSyncSource(w http.ResponseWriter, r *http.Request) (docSyncSourceRow, bool) {
	_, wsUUID, _, ok := h.docWorkspace(w, r)
	if !ok {
		return docSyncSourceRow{}, false
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "source id")
	if !ok {
		return docSyncSourceRow{}, false
	}
	row, err := scanDocSyncSource(h.DB.QueryRow(r.Context(), `SELECT `+docSyncSourceColumns+`
FROM doc_sync_source WHERE id = $1 AND workspace_id = $2`, id, wsUUID))
	if err != nil {
		if isNotFound(err) {
			writeError(w, http.StatusNotFound, "sync source not found")
		} else {
			writeError(w, http.StatusInternalServerError, "failed to load sync source")
		}
		return docSyncSourceRow{}, false
	}
	return row, true
}

func docSyncSourceToResponse(row docSyncSourceRow, lastRun *DocSyncRunResponse) DocSyncSourceResponse {
	resp := DocSyncSourceResponse{
		ID:              row.ID,
		WorkspaceID:     row.WorkspaceID,
		Name:            row.Name,
		Provider:        row.Provider,
		Connection:      row.Connection,
		RelayID:         row.RelayID,
		MCPServerID:     row.MCPServerID,
		BaseURL:         row.BaseURL,
		AppID:           row.AppID,
		RemoteSpace:     row.RemoteSpace,
		RemoteSpaceName: row.RemoteSpaceName,
		RemoteRootID:    row.RemoteRootID,
		RemoteSelection: row.RemoteSelection,
		TargetFolderID:  row.TargetFolderID,
		Enabled:         row.Enabled,
		CreatedByType:   row.CreatedByType,
		CreatedByID:     row.CreatedByID,
		LastStatus:      row.LastStatus,
		LastError:       row.LastError,
		HasToken:        row.PATSealed != "",
		Team:            row.PATTeam,
		LastRun:         lastRun,
		CreatedAt:       row.CreatedAt.Format(time.RFC3339),
		UpdatedAt:       row.UpdatedAt.Format(time.RFC3339),
	}
	if row.LastRunAt.Valid {
		formatted := row.LastRunAt.Time.Format(time.RFC3339)
		resp.LastRunAt = &formatted
	}
	return resp
}

func docSyncRunToResponse(row docSyncRunRow) DocSyncRunResponse {
	resp := DocSyncRunResponse{
		ID:             uuidToString(row.ID),
		SourceID:       uuidToString(row.SourceID),
		Status:         row.Status,
		DocsCreated:    row.DocsCreated,
		DocsUpdated:    row.DocsUpdated,
		DocsDeleted:    row.DocsDeleted,
		FoldersCreated: row.FoldersCreated,
		FoldersDeleted: row.FoldersDeleted,
		AssetsSkipped:  row.AssetsSkipped,
		Error:          row.Error,
		StartedAt:      timestampToString(row.StartedAt),
	}
	if row.FinishedAt.Valid {
		finished := timestampToString(row.FinishedAt)
		resp.FinishedAt = &finished
	}
	return resp
}

// ListDocSyncSources GET /api/docs/sync/sources
func (h *Handler) ListDocSyncSources(w http.ResponseWriter, r *http.Request) {
	_, wsUUID, _, ok := h.docWorkspace(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	rows, err := h.DB.Query(ctx, `SELECT `+docSyncSourceColumns+`
FROM doc_sync_source WHERE workspace_id = $1 ORDER BY lower(name), created_at`, wsUUID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list sync sources")
		return
	}
	var sources []docSyncSourceRow
	for rows.Next() {
		row, err := scanDocSyncSource(rows)
		if err != nil {
			rows.Close()
			writeError(w, http.StatusInternalServerError, "failed to list sync sources")
			return
		}
		sources = append(sources, row)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list sync sources")
		return
	}
	lastRuns := h.latestDocSyncRuns(ctx, wsUUID)
	response := make([]DocSyncSourceResponse, 0, len(sources))
	for _, row := range sources {
		response = append(response, docSyncSourceToResponse(row, lastRuns[row.ID]))
	}
	writeJSON(w, http.StatusOK, map[string]any{"sources": response})
}

// latestDocSyncRuns returns the newest run of each source in the workspace.
func (h *Handler) latestDocSyncRuns(ctx context.Context, wsUUID pgtype.UUID) map[string]*DocSyncRunResponse {
	rows, err := h.DB.Query(ctx, `SELECT DISTINCT ON (source_id) `+docSyncRunColumns+`
FROM doc_sync_run WHERE workspace_id = $1 ORDER BY source_id, started_at DESC`, wsUUID)
	if err != nil {
		return nil
	}
	defer rows.Close()
	out := make(map[string]*DocSyncRunResponse)
	for rows.Next() {
		run, err := scanDocSyncRun(rows)
		if err != nil {
			return nil
		}
		response := docSyncRunToResponse(run)
		out[response.SourceID] = &response
	}
	return out
}

type CreateDocSyncSourceRequest struct {
	Name       string `json:"name"`
	Provider   string `json:"provider"`
	Connection string `json:"connection"`
	// BaseURL is the platform's own endpoint: an ONES or Confluence site, or a
	// private gateway in front of a hosted platform. Empty means the default.
	BaseURL string `json:"base_url"`
	// AppID names the application a Feishu or DingTalk source signs in with.
	AppID           string   `json:"app_id"`
	MCPServerID     string   `json:"mcp_server_id"`
	RemoteSpace     string   `json:"remote_space"`
	RemoteSpaceName string   `json:"remote_space_name"`
	RemoteRootID    string   `json:"remote_root_id"`
	RemoteSelection []string `json:"remote_selection"`
	TargetFolderID  *string  `json:"target_folder_id"`
	// Token is an optional personal access token for the remote wiki. When it
	// is set the source syncs with the token rather than the creator's domain
	// account, and the token is sealed before it is stored.
	Token string `json:"token"`
	// Team is the ONES team a token connection belongs to.
	Team string `json:"team"`
}

// normalizeDocSyncSelection dedupes the page ids a source mirrors and enforces
// the same size limits the tree itself has.
func normalizeDocSyncSelection(selection []string) ([]string, error) {
	out := make([]string, 0, len(selection))
	seen := make(map[string]bool, len(selection))
	for _, raw := range selection {
		id := strings.TrimSpace(raw)
		if id == "" || seen[id] {
			continue
		}
		if len([]rune(id)) > docSyncRemoteIDMaxLen {
			return nil, errors.New("remote selection entries must be at most 200 characters")
		}
		if len(out) >= docSyncSelectionMax {
			return nil, fmt.Errorf("remote selection may list at most %d pages", docSyncSelectionMax)
		}
		seen[id] = true
		out = append(out, id)
	}
	return out, nil
}

// CreateDocSyncSource POST /api/docs/sync/sources. Only a workspace
// owner/admin may add a source: the sync acts with the creator's domain
// account, so it must not be something any member can point at a server.
func (h *Handler) CreateDocSyncSource(w http.ResponseWriter, r *http.Request) {
	userID, wsUUID, workspaceID, ok := h.docWorkspace(w, r)
	if !ok {
		return
	}
	member, err := h.getWorkspaceMember(r.Context(), userID, workspaceID)
	if err != nil {
		writeError(w, http.StatusForbidden, "not a member of this workspace")
		return
	}
	if !roleAllowed(member.Role, "owner", "admin") {
		writeError(w, http.StatusForbidden, "only a workspace owner or admin can add a sync source")
		return
	}
	var req CreateDocSyncSourceRequest
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	name := strings.TrimSpace(req.Name)
	if name == "" || len([]rune(name)) > docSyncSourceNameMaxLen {
		writeError(w, http.StatusBadRequest, "name must be between 1 and 120 characters")
		return
	}
	provider := strings.TrimSpace(req.Provider)
	adapter, ok := docSyncAdapterFor[provider]
	if !ok {
		writeError(w, http.StatusBadRequest, "provider must be "+docSyncProviderNames)
		return
	}
	connection, err := normalizeDocSyncConnection(req.Connection)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	baseURL, err := normalizeDocSyncBaseURL(provider, req.BaseURL)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	// A relay source must name a station that can serve the provider; a direct
	// source needs no station at all.
	var server db.WorkspaceMcpServer
	if connection == kbsync.ConnectionRelay {
		server, ok = h.docSyncMcpServer(w, r, wsUUID, req.MCPServerID, adapter)
		if !ok {
			return
		}
	}
	var targetFolder *string
	if req.TargetFolderID != nil && strings.TrimSpace(*req.TargetFolderID) != "" {
		folderUUID, ok := parseUUIDOrBadRequest(w, *req.TargetFolderID, "target_folder_id")
		if !ok {
			return
		}
		if _, err := h.Queries.GetDocFolder(r.Context(), db.GetDocFolderParams{ID: folderUUID, WorkspaceID: wsUUID}); err != nil {
			writeError(w, http.StatusBadRequest, "target_folder_id does not name a folder in this workspace")
			return
		}
		value := uuidToString(folderUUID)
		targetFolder = &value
	}
	space := strings.TrimSpace(req.RemoteSpace)
	spaceName := strings.TrimSpace(req.RemoteSpaceName)
	root := strings.TrimSpace(req.RemoteRootID)
	if len([]rune(space)) > docSyncRemoteIDMaxLen || len([]rune(root)) > docSyncRemoteIDMaxLen ||
		len([]rune(spaceName)) > docSyncRemoteIDMaxLen {
		writeError(w, http.StatusBadRequest, "remote space, name and root id must be at most 200 characters")
		return
	}
	selection, err := normalizeDocSyncSelection(req.RemoteSelection)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	token, err := normalizeDocSyncToken(req.Token)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	// A connection that cannot authenticate fails every run with an opaque 502,
	// so refuse to save one here and name the missing field instead.
	team := strings.TrimSpace(req.Team)
	appID := strings.TrimSpace(req.AppID)
	if len([]rune(appID)) > docSyncRemoteIDMaxLen || len([]rune(baseURL)) > docSyncBaseURLMaxLen {
		writeError(w, http.StatusBadRequest, "app_id and base_url must be at most 200 and 500 characters")
		return
	}
	if problem := docSyncConnectionProblem(provider, token, team, appID); problem != "" {
		writeError(w, http.StatusBadRequest, problem)
		return
	}
	sealed := ""
	if token != "" {
		sealed, err = h.sealVCSSecret(token)
		if err != nil {
			slog.Error("seal doc sync token", "error", err)
			writeError(w, http.StatusInternalServerError, "failed to store the personal access token")
			return
		}
	}

	// Only a relay source keeps a station; a direct source has neither a relay
	// nor an MCP server to record.
	relayID, mcpServerID := (*string)(nil), (*string)(nil)
	if connection == kbsync.ConnectionRelay {
		relay, serverID := uuidToString(server.RelayID), uuidToString(server.ID)
		relayID, mcpServerID = &relay, &serverID
	}

	var id string
	var createdAt, updatedAt time.Time
	if err := h.DB.QueryRow(r.Context(), `INSERT INTO doc_sync_source
(workspace_id, name, provider, connection, base_url, app_id, relay_id, mcp_server_id, remote_space, remote_space_name, remote_root_id, remote_selection, target_folder_id, created_by_type, created_by_id, pat_sealed, pat_team)
VALUES ($1::uuid, $2, $3, $4, $5, $6, $7::uuid, $8::uuid, $9, $10, $11, $12, $13::uuid, 'member', $14::uuid, $15, $16)
RETURNING id::text, created_at, updated_at`,
		wsUUID, name, provider, connection, baseURL, appID, relayID, mcpServerID, space, spaceName, root, selection,
		targetFolder, userID, sealed, team).Scan(&id, &createdAt, &updatedAt); err != nil {
		slog.Error("create doc sync source", "error", err)
		writeError(w, http.StatusInternalServerError, "failed to create sync source")
		return
	}
	row := docSyncSourceRow{
		ID: id, WorkspaceID: workspaceID, Name: name, Provider: provider,
		Connection: connection, BaseURL: baseURL, AppID: appID,
		RelayID: uuidToString(server.RelayID), MCPServerID: uuidToString(server.ID),
		RemoteSpace: space, RemoteSpaceName: spaceName, RemoteRootID: root, RemoteSelection: selection,
		TargetFolderID: targetFolder, PATSealed: sealed, PATTeam: team,
		Enabled: true, CreatedByType: "member", CreatedByID: userID, CreatedAt: createdAt, UpdatedAt: updatedAt,
	}
	writeJSON(w, http.StatusCreated, docSyncSourceToResponse(row, nil))
}

// docSyncMcpServer loads the named workspace MCP server and checks that it is
// a relay adapter for the requested provider that signs in per member.
func (h *Handler) docSyncMcpServer(w http.ResponseWriter, r *http.Request, wsUUID pgtype.UUID, rawID, adapter string) (db.WorkspaceMcpServer, bool) {
	serverID, ok := parseUUIDOrBadRequest(w, rawID, "mcp_server_id")
	if !ok {
		return db.WorkspaceMcpServer{}, false
	}
	server, err := h.Queries.GetWorkspaceMcpServer(r.Context(), db.GetWorkspaceMcpServerParams{ID: serverID, WorkspaceID: wsUUID})
	if err != nil {
		writeError(w, http.StatusBadRequest, "mcp_server_id does not name a server in this workspace")
		return db.WorkspaceMcpServer{}, false
	}
	if !server.RelayID.Valid {
		writeError(w, http.StatusBadRequest, "the MCP server must be bound to a relay station")
		return db.WorkspaceMcpServer{}, false
	}
	config, err := h.storedWorkspaceMcpConfig(server)
	if err != nil {
		writeError(w, http.StatusBadRequest, "the MCP server configuration is unreadable")
		return db.WorkspaceMcpServer{}, false
	}
	request, err := relayMCPRequest(config, uuidToString(server.ID), true)
	if err != nil || request.Adapter != adapter {
		writeError(w, http.StatusBadRequest, "the MCP server must be a relay adapter for "+adapter)
		return db.WorkspaceMcpServer{}, false
	}
	if !server.PersonalAuth {
		writeError(w, http.StatusBadRequest, "the MCP server must use each member's own domain account")
		return db.WorkspaceMcpServer{}, false
	}
	if h.RelaySessions == nil {
		writeError(w, http.StatusServiceUnavailable, "relay is not available")
		return db.WorkspaceMcpServer{}, false
	}
	return server, true
}

type docSyncRemoteSpacesRequest struct {
	MCPServerID string `json:"mcp_server_id"`
	Provider    string `json:"provider"`
	Connection  string `json:"connection"`
	BaseURL     string `json:"base_url"`
	AppID       string `json:"app_id"`
	// Token is the personal access token the picker collected. It is used for
	// this call only and is never echoed back.
	Token string `json:"token"`
	// Team is the ONES team a token connection belongs to. ONES tokens name no
	// team, so the picker sends one.
	Team string `json:"team"`
}

type docSyncRemoteTeamsRequest struct {
	MCPServerID string `json:"mcp_server_id"`
	Provider    string `json:"provider"`
	Connection  string `json:"connection"`
	BaseURL     string `json:"base_url"`
	AppID       string `json:"app_id"`
	// Token is the personal access token the picker collected, used for this
	// call only and never echoed back.
	Token string `json:"token"`
}

type docSyncRemoteTeamResponse struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type docSyncRemoteSpaceResponse struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	RootID string `json:"root_id"`
}

type docSyncRemoteTreeRequest struct {
	MCPServerID string `json:"mcp_server_id"`
	Provider    string `json:"provider"`
	Connection  string `json:"connection"`
	BaseURL     string `json:"base_url"`
	AppID       string `json:"app_id"`
	SpaceID     string `json:"space_id"`
	RootID      string `json:"root_id"`
	// Token is the personal access token the picker collected, used instead of
	// the caller's domain account for this call only.
	Token string `json:"token"`
	// Team is the ONES team a token connection belongs to.
	Team string `json:"team"`
}

type docSyncRemoteNodeResponse struct {
	ID          string `json:"id"`
	ParentID    string `json:"parent_id"`
	Title       string `json:"title"`
	HasChildren bool   `json:"has_children"`
}

// docSyncSetup validates the member and relay a discovery request names. The
// picker runs before a source exists, so it validates the same things a source
// creation would: an owner/admin, a relay-bound personal-auth adapter for the
// provider, and the caller's own domain account.
func (h *Handler) docSyncSetup(w http.ResponseWriter, r *http.Request) (string, pgtype.UUID, string, bool) {
	userID, wsUUID, workspaceID, ok := h.docWorkspace(w, r)
	if !ok {
		return "", pgtype.UUID{}, "", false
	}
	member, err := h.getWorkspaceMember(r.Context(), userID, workspaceID)
	if err != nil {
		writeError(w, http.StatusForbidden, "not a member of this workspace")
		return "", pgtype.UUID{}, "", false
	}
	if !roleAllowed(member.Role, "owner", "admin") {
		writeError(w, http.StatusForbidden, "only a workspace owner or admin can configure a sync source")
		return "", pgtype.UUID{}, "", false
	}
	return userID, wsUUID, workspaceID, true
}

// docSyncTokenMaxLen bounds a personal access token. Real tokens are far
// shorter; the limit only stops a client from storing a document.
const docSyncTokenMaxLen = 4096

// docSyncConnectionProblem names what a connection is missing to sync at all.
// ONES Wiki reads its OpenAPI with a personal access token and no domain
// account, and such a token names no team, so both a token and a team are part
// of the connection. An empty answer means the connection is complete.
func docSyncConnectionProblem(provider, token, team, appID string) string {
	switch kbsync.ConnectionProblem(kbsync.Provider(provider), token, team, appID) {
	case kbsync.MissingToken:
		switch kbsync.Provider(provider) {
		case kbsync.ProviderFeishu:
			return "飞书同步需要应用的 App Secret"
		case kbsync.ProviderDingtalk:
			return "钉钉同步需要应用的 App Secret"
		}
		return "ONES Wiki 同步需要个人访问令牌：请粘贴用于同步的 Key"
	case kbsync.MissingTeam:
		return "ONES Wiki 同步需要选择个人访问令牌所属的团队"
	case kbsync.MissingAppID:
		if kbsync.Provider(provider) == kbsync.ProviderDingtalk {
			return "钉钉同步需要应用的 App Key"
		}
		return "飞书同步需要应用的 App ID"
	}
	return ""
}

// normalizeDocSyncConnection names the way a source reaches its platform. An
// empty value means a direct connection, which is the default a member gets.
func normalizeDocSyncConnection(raw string) (string, error) {
	switch strings.TrimSpace(raw) {
	case "", kbsync.ConnectionDirect:
		return kbsync.ConnectionDirect, nil
	case kbsync.ConnectionRelay:
		return kbsync.ConnectionRelay, nil
	default:
		return "", errors.New("connection must be direct or relay")
	}
}

// normalizeDocSyncBaseURL validates the endpoint a source names. An empty
// endpoint means the platform's default site.
func normalizeDocSyncBaseURL(provider, raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if len([]rune(trimmed)) > docSyncBaseURLMaxLen {
		return "", errors.New("base_url must be at most 500 characters")
	}
	if trimmed == "" {
		return "", nil
	}
	if _, err := externalwiki.NormalizeSite(externalwiki.Provider(provider), trimmed); err != nil {
		return "", errors.New("base_url 必须是 http(s) 地址，且不能带查询参数或内嵌账号")
	}
	return strings.TrimRight(trimmed, "/"), nil
}

// normalizeDocSyncToken trims a submitted token and rejects anything a header
// cannot carry. An empty token is allowed and means "use the domain account".
func normalizeDocSyncToken(raw string) (string, error) {
	token := strings.TrimSpace(raw)
	if len(token) > docSyncTokenMaxLen {
		return "", errors.New("the personal access token is too long")
	}
	for _, char := range token {
		if char < 0x20 || char == 0x7f {
			return "", errors.New("the personal access token contains invalid characters")
		}
	}
	return token, nil
}

// docSyncReadCaller returns the reader a picker's discovery call goes
// through: the server itself for a direct connection, or the station adapter
// the request names for a relay connection.
func (h *Handler) docSyncReadCaller(w http.ResponseWriter, r *http.Request, wsUUID pgtype.UUID, userID, provider, connection, baseURL, appID, token string, server db.WorkspaceMcpServer) (kbsync.Client, bool) {
	if connection == kbsync.ConnectionRelay {
		return h.docSyncPreviewCaller(w, r, wsUUID, server, userID, token, appID)
	}
	credential, ok := h.docSyncDirectCredential(w, r, userID, token, appID)
	if !ok {
		return nil, false
	}
	client, err := kbsync.NewDirectClient(kbsync.Provider(provider), baseURL, credential)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return nil, false
	}
	return client, true
}

// docSyncDirectCredential resolves what a direct read authenticates with. A
// submitted token wins over the caller's domain account; the hosted platforms
// have no domain account and always sign in an application.
func (h *Handler) docSyncDirectCredential(w http.ResponseWriter, r *http.Request, userID, token, appID string) (externalwiki.Credential, bool) {
	credential := externalwiki.Credential{PAT: token, AppID: strings.TrimSpace(appID)}
	if token != "" || appID != "" {
		return credential, true
	}
	if h.PoissonAccounts == nil {
		writeError(w, http.StatusServiceUnavailable, "domain accounts are not configured")
		return externalwiki.Credential{}, false
	}
	bound, boundSecret, err := h.PoissonAccounts.Get(r.Context(), userID)
	if err != nil {
		if errors.Is(err, poissonaccount.ErrNotConfigured) {
			writeErrorCode(w, http.StatusForbidden, "personal_account_required", "bind your domain account or provide a personal access token")
			return externalwiki.Credential{}, false
		}
		writeError(w, http.StatusServiceUnavailable, "domain accounts are unavailable")
		return externalwiki.Credential{}, false
	}
	credential.Username, credential.Secret = bound, boundSecret
	return credential, true
}

// docSyncPreviewCaller returns a reader for a relay adapter, without a stored
// source. A submitted personal access token takes precedence over the member's
// domain account, so the picker can verify a standalone connection.
func (h *Handler) docSyncPreviewCaller(w http.ResponseWriter, r *http.Request, wsUUID pgtype.UUID, server db.WorkspaceMcpServer, userID, token, appID string) (kbsync.Client, bool) {
	// The hosted platforms sign in an application: the app id travels as the
	// station credential's username and the secret as its personal access
	// token, so one auth carries both kinds of connection.
	if appID != "" {
	} else if token == "" {
		if h.PoissonAccounts == nil {
			writeError(w, http.StatusServiceUnavailable, "domain accounts are not configured")
			return nil, false
		}
		bound, boundSecret, err := h.PoissonAccounts.Get(r.Context(), userID)
		if err != nil {
			if errors.Is(err, poissonaccount.ErrNotConfigured) {
				writeErrorCode(w, http.StatusForbidden, "personal_account_required", "bind your domain account or provide a personal access token")
				return nil, false
			}
			writeError(w, http.StatusServiceUnavailable, "domain accounts are unavailable")
			return nil, false
		}
		token = ""
		config, err := h.storedWorkspaceMcpConfig(server)
		if err != nil {
			writeError(w, http.StatusBadRequest, "the MCP server configuration is unreadable")
			return nil, false
		}
		request, err := relayMCPRequest(config, uuidToString(server.ID), true)
		if err != nil {
			writeError(w, http.StatusBadRequest, "the MCP server configuration is invalid")
			return nil, false
		}
		return &docSyncClient{
			h: h,
			source: kbsync.Source{
				WorkspaceID: uuidToString(wsUUID),
				RelayID:     uuidToString(server.RelayID),
				MCPServerID: uuidToString(server.ID),
			},
			adapter:  request.Adapter,
			username: bound,
			secret:   boundSecret,
		}, true
	}
	config, err := h.storedWorkspaceMcpConfig(server)
	if err != nil {
		writeError(w, http.StatusBadRequest, "the MCP server configuration is unreadable")
		return nil, false
	}
	request, err := relayMCPRequest(config, uuidToString(server.ID), true)
	if err != nil {
		writeError(w, http.StatusBadRequest, "the MCP server configuration is invalid")
		return nil, false
	}
	return &docSyncClient{
		h: h,
		source: kbsync.Source{
			WorkspaceID: uuidToString(wsUUID),
			RelayID:     uuidToString(server.RelayID),
			MCPServerID: uuidToString(server.ID),
		},
		adapter:  request.Adapter,
		username: strings.TrimSpace(appID),
		pat:      token,
	}, true
}

// docSyncDiscoveryError turns a provider failure into a response the picker
// can show verbatim.
func docSyncDiscoveryError(w http.ResponseWriter, err error) {
	if errors.Is(err, kbsync.ErrCapability) {
		writeError(w, http.StatusConflict, err.Error())
		return
	}
	writeError(w, http.StatusBadGateway, err.Error())
}

// ListDocSyncRemoteTeams POST /api/docs/sync/remote/teams lists the ONES teams
// a personal access token can read, so the picker offers them instead of
// asking for a team UUID. Confluence answers with no teams.
func (h *Handler) ListDocSyncRemoteTeams(w http.ResponseWriter, r *http.Request) {
	userID, wsUUID, _, ok := h.docSyncSetup(w, r)
	if !ok {
		return
	}
	var req docSyncRemoteTeamsRequest
	r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	provider := strings.TrimSpace(req.Provider)
	adapter, ok := docSyncAdapterFor[provider]
	if !ok {
		writeError(w, http.StatusBadRequest, "provider must be "+docSyncProviderNames)
		return
	}
	connection, err := normalizeDocSyncConnection(req.Connection)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	baseURL, err := normalizeDocSyncBaseURL(provider, req.BaseURL)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	// A relay source must name a station that can serve the provider; a direct
	// source needs no station at all.
	var server db.WorkspaceMcpServer
	if connection == kbsync.ConnectionRelay {
		server, ok = h.docSyncMcpServer(w, r, wsUUID, req.MCPServerID, adapter)
		if !ok {
			return
		}
	}
	token, err := normalizeDocSyncToken(req.Token)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	caller, ok := h.docSyncReadCaller(w, r, wsUUID, userID, provider, connection, baseURL, req.AppID, token, server)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), docSyncPreviewTimeout)
	defer cancel()
	teams, err := kbsync.ListTeams(ctx, caller, kbsync.Provider(provider))
	if err != nil {
		docSyncDiscoveryError(w, err)
		return
	}
	response := make([]docSyncRemoteTeamResponse, 0, len(teams))
	for _, team := range teams {
		response = append(response, docSyncRemoteTeamResponse{ID: team.ID, Name: team.Name})
	}
	writeJSON(w, http.StatusOK, map[string]any{"teams": response})
}

// ListDocSyncRemoteSpaces POST /api/docs/sync/remote/spaces lists the remote
// spaces the caller's domain account can read.
func (h *Handler) ListDocSyncRemoteSpaces(w http.ResponseWriter, r *http.Request) {
	userID, wsUUID, _, ok := h.docSyncSetup(w, r)
	if !ok {
		return
	}
	var req docSyncRemoteSpacesRequest
	r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	provider := strings.TrimSpace(req.Provider)
	adapter, ok := docSyncAdapterFor[provider]
	if !ok {
		writeError(w, http.StatusBadRequest, "provider must be "+docSyncProviderNames)
		return
	}
	connection, err := normalizeDocSyncConnection(req.Connection)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	baseURL, err := normalizeDocSyncBaseURL(provider, req.BaseURL)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	// A relay source must name a station that can serve the provider; a direct
	// source needs no station at all.
	var server db.WorkspaceMcpServer
	if connection == kbsync.ConnectionRelay {
		server, ok = h.docSyncMcpServer(w, r, wsUUID, req.MCPServerID, adapter)
		if !ok {
			return
		}
	}
	token, err := normalizeDocSyncToken(req.Token)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	caller, ok := h.docSyncReadCaller(w, r, wsUUID, userID, provider, connection, baseURL, req.AppID, token, server)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), docSyncPreviewTimeout)
	defer cancel()
	account, spaces, err := kbsync.ListSpaces(ctx, caller, kbsync.Provider(provider), req.Team)
	if err != nil {
		docSyncDiscoveryError(w, err)
		return
	}
	response := make([]docSyncRemoteSpaceResponse, 0, len(spaces))
	for _, space := range spaces {
		response = append(response, docSyncRemoteSpaceResponse{ID: space.ID, Name: space.Name, RootID: space.RootID})
	}
	writeJSON(w, http.StatusOK, map[string]any{"account": account, "spaces": response})
}

// ListDocSyncRemoteTree POST /api/docs/sync/remote/tree returns the page tree
// of one remote space so the picker can offer the pages a source mirrors.
func (h *Handler) ListDocSyncRemoteTree(w http.ResponseWriter, r *http.Request) {
	userID, wsUUID, workspaceID, ok := h.docSyncSetup(w, r)
	if !ok {
		return
	}
	var req docSyncRemoteTreeRequest
	r.Body = http.MaxBytesReader(w, r.Body, 16<<10)
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	provider := strings.TrimSpace(req.Provider)
	adapter, ok := docSyncAdapterFor[provider]
	if !ok {
		writeError(w, http.StatusBadRequest, "provider must be "+docSyncProviderNames)
		return
	}
	connection, err := normalizeDocSyncConnection(req.Connection)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	baseURL, err := normalizeDocSyncBaseURL(provider, req.BaseURL)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	space := strings.TrimSpace(req.SpaceID)
	root := strings.TrimSpace(req.RootID)
	// A hosted document the application was added to has no space around it:
	// the picker resolved one document and asks for its single-node tree.
	if space == "" && root == "" {
		writeError(w, http.StatusBadRequest, "space_id is required")
		return
	}
	if len([]rune(space)) > docSyncRemoteIDMaxLen || len([]rune(root)) > docSyncRemoteIDMaxLen {
		writeError(w, http.StatusBadRequest, "remote space and root id must be at most 200 characters")
		return
	}
	var server db.WorkspaceMcpServer
	if connection == kbsync.ConnectionRelay {
		server, ok = h.docSyncMcpServer(w, r, wsUUID, req.MCPServerID, adapter)
		if !ok {
			return
		}
	}
	token, err := normalizeDocSyncToken(req.Token)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	caller, ok := h.docSyncReadCaller(w, r, wsUUID, userID, provider, connection, baseURL, req.AppID, token, server)
	if !ok {
		return
	}
	source := kbsync.Source{
		WorkspaceID:  workspaceID,
		Connection:   connection,
		RelayID:      uuidToString(server.RelayID),
		MCPServerID:  uuidToString(server.ID),
		BaseURL:      baseURL,
		Provider:     kbsync.Provider(provider),
		RemoteSpace:  space,
		RemoteRootID: root,
		Team:         strings.TrimSpace(req.Team),
	}
	remote, err := kbsync.NewRemote(source, caller)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), docSyncPreviewTimeout)
	defer cancel()
	nodes, err := remote.Tree(ctx)
	if err != nil {
		docSyncDiscoveryError(w, err)
		return
	}
	hasChildren := make(map[string]bool, len(nodes))
	for _, node := range nodes {
		if node.ParentID != "" {
			hasChildren[node.ParentID] = true
		}
	}
	response := make([]docSyncRemoteNodeResponse, 0, len(nodes))
	for _, node := range nodes {
		if node.ID == "" || node.ID == root {
			continue
		}
		response = append(response, docSyncRemoteNodeResponse{
			ID:          node.ID,
			ParentID:    node.ParentID,
			Title:       node.Title,
			HasChildren: hasChildren[node.ID],
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"nodes": response})
}

type UpdateDocSyncSourceRequest struct {
	Name            *string   `json:"name"`
	RemoteSpace     *string   `json:"remote_space"`
	RemoteSpaceName *string   `json:"remote_space_name"`
	RemoteRootID    *string   `json:"remote_root_id"`
	RemoteSelection *[]string `json:"remote_selection"`
	TargetFolderID  *string   `json:"target_folder_id"`
	Enabled         *bool     `json:"enabled"`
}

// UpdateDocSyncSource PATCH /api/docs/sync/sources/{id}
func (h *Handler) UpdateDocSyncSource(w http.ResponseWriter, r *http.Request) {
	userID, wsUUID, workspaceID, ok := h.docWorkspace(w, r)
	if !ok {
		return
	}
	row, ok := h.docSyncSource(w, r)
	if !ok {
		return
	}
	if !h.canManageDocSyncSource(w, r, userID, workspaceID, row) {
		return
	}
	var req UpdateDocSyncSourceRequest
	r.Body = http.MaxBytesReader(w, r.Body, 64<<10)
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	name := row.Name
	if req.Name != nil {
		name = strings.TrimSpace(*req.Name)
		if name == "" || len([]rune(name)) > docSyncSourceNameMaxLen {
			writeError(w, http.StatusBadRequest, "name must be between 1 and 120 characters")
			return
		}
	}
	space := row.RemoteSpace
	if req.RemoteSpace != nil {
		space = strings.TrimSpace(*req.RemoteSpace)
	}
	spaceName := row.RemoteSpaceName
	if req.RemoteSpaceName != nil {
		spaceName = strings.TrimSpace(*req.RemoteSpaceName)
	}
	root := row.RemoteRootID
	if req.RemoteRootID != nil {
		root = strings.TrimSpace(*req.RemoteRootID)
	}
	if len([]rune(space)) > docSyncRemoteIDMaxLen || len([]rune(root)) > docSyncRemoteIDMaxLen ||
		len([]rune(spaceName)) > docSyncRemoteIDMaxLen {
		writeError(w, http.StatusBadRequest, "remote space, name and root id must be at most 200 characters")
		return
	}
	selection := row.RemoteSelection
	if req.RemoteSelection != nil {
		normalized, err := normalizeDocSyncSelection(*req.RemoteSelection)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		selection = normalized
	}
	targetFolder := row.TargetFolderID
	if req.TargetFolderID != nil {
		if strings.TrimSpace(*req.TargetFolderID) == "" {
			targetFolder = nil
		} else {
			folderUUID, ok := parseUUIDOrBadRequest(w, *req.TargetFolderID, "target_folder_id")
			if !ok {
				return
			}
			if _, err := h.Queries.GetDocFolder(r.Context(), db.GetDocFolderParams{ID: folderUUID, WorkspaceID: wsUUID}); err != nil {
				writeError(w, http.StatusBadRequest, "target_folder_id does not name a folder in this workspace")
				return
			}
			value := uuidToString(folderUUID)
			targetFolder = &value
		}
	}
	enabled := row.Enabled
	if req.Enabled != nil {
		enabled = *req.Enabled
	}
	var updatedAt time.Time
	if err := h.DB.QueryRow(r.Context(), `UPDATE doc_sync_source SET
name = $3, remote_space = $4, remote_space_name = $5, remote_root_id = $6, remote_selection = $7,
target_folder_id = $8::uuid, enabled = $9, updated_at = now()
WHERE id = $1 AND workspace_id = $2 RETURNING updated_at`,
		parseUUID(row.ID), wsUUID, name, space, spaceName, root, selection, targetFolder, enabled).Scan(&updatedAt); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to update sync source")
		return
	}
	row.Name, row.RemoteSpace, row.RemoteSpaceName, row.RemoteRootID, row.RemoteSelection = name, space, spaceName, root, selection
	row.TargetFolderID, row.Enabled, row.UpdatedAt = targetFolder, enabled, updatedAt
	writeJSON(w, http.StatusOK, docSyncSourceToResponse(row, nil))
}

// DeleteDocSyncSource DELETE /api/docs/sync/sources/{id}. The local docs the
// source created stay: removing a mirror is not a request to delete its
// contents.
func (h *Handler) DeleteDocSyncSource(w http.ResponseWriter, r *http.Request) {
	userID, wsUUID, workspaceID, ok := h.docWorkspace(w, r)
	if !ok {
		return
	}
	row, ok := h.docSyncSource(w, r)
	if !ok {
		return
	}
	if !h.canManageDocSyncSource(w, r, userID, workspaceID, row) {
		return
	}
	ctx := r.Context()
	for _, statement := range []string{
		`DELETE FROM doc_sync_link WHERE source_id = $1 AND workspace_id = $2`,
		`DELETE FROM doc_sync_run WHERE source_id = $1 AND workspace_id = $2`,
		`DELETE FROM doc_sync_source WHERE id = $1 AND workspace_id = $2`,
	} {
		if _, err := h.DB.Exec(ctx, statement, parseUUID(row.ID), wsUUID); err != nil {
			writeError(w, http.StatusInternalServerError, "failed to delete sync source")
			return
		}
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) canManageDocSyncSource(w http.ResponseWriter, r *http.Request, userID, workspaceID string, row docSyncSourceRow) bool {
	if row.CreatedByType == "member" && row.CreatedByID == userID {
		return true
	}
	member, err := h.getWorkspaceMember(r.Context(), userID, workspaceID)
	if err != nil || !roleAllowed(member.Role, "owner", "admin") {
		writeError(w, http.StatusForbidden, "only the source creator or a workspace owner or admin can change it")
		return false
	}
	return true
}

// docSyncSourceFromRow builds the sync source a stored row describes. The
// source's own token is opened here, so a run and a re-read of its page tree
// authenticate with exactly what the source was verified with.
func (h *Handler) docSyncSourceFromRow(row docSyncSourceRow) (kbsync.Source, error) {
	source := kbsync.Source{
		ID:             row.ID,
		WorkspaceID:    row.WorkspaceID,
		Connection:     row.Connection,
		BaseURL:        row.BaseURL,
		AppID:          row.AppID,
		RelayID:        row.RelayID,
		MCPServerID:    row.MCPServerID,
		Name:           row.Name,
		Provider:       kbsync.Provider(row.Provider),
		RemoteSpace:    row.RemoteSpace,
		RemoteRootID:   row.RemoteRootID,
		Selection:      row.RemoteSelection,
		TargetFolderID: row.TargetFolderID,
		OwnerType:      row.CreatedByType,
		OwnerID:        row.CreatedByID,
	}
	if row.PATSealed != "" {
		token, err := h.openVCSSecret(row.PATSealed)
		if err != nil {
			return kbsync.Source{}, errors.New("the stored personal access token is unreadable")
		}
		source.Token = token
		source.Team = row.PATTeam
	}
	return source, nil
}

// ListDocSyncSourceTree POST /api/docs/sync/sources/{id}/remote/tree returns
// the page tree of a source's remote space, read with the credentials the
// source already stores. Editing a source's page range must not ask for a
// write-only token again, so the stored connection is the one used.
func (h *Handler) ListDocSyncSourceTree(w http.ResponseWriter, r *http.Request) {
	userID, _, workspaceID, ok := h.docWorkspace(w, r)
	if !ok {
		return
	}
	row, ok := h.docSyncSource(w, r)
	if !ok {
		return
	}
	if !h.canManageDocSyncSource(w, r, userID, workspaceID, row) {
		return
	}
	source, err := h.docSyncSourceFromRow(row)
	if err != nil {
		slog.Error("load stored doc sync source", "source_id", row.ID, "error", err)
		writeError(w, http.StatusInternalServerError, "failed to load sync source")
		return
	}
	if source.RemoteSpace == "" && source.RemoteRootID == "" {
		writeError(w, http.StatusBadRequest, "this source has no remote space to read")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), docSyncPreviewTimeout)
	defer cancel()
	remote, err := h.docSyncRemote(ctx, source)
	if err != nil {
		docSyncDiscoveryError(w, err)
		return
	}
	nodes, err := remote.Tree(ctx)
	if err != nil {
		docSyncDiscoveryError(w, err)
		return
	}
	hasChildren := make(map[string]bool, len(nodes))
	for _, node := range nodes {
		if node.ParentID != "" {
			hasChildren[node.ParentID] = true
		}
	}
	response := make([]docSyncRemoteNodeResponse, 0, len(nodes))
	for _, node := range nodes {
		if node.ID == "" || node.ID == source.RemoteRootID {
			continue
		}
		response = append(response, docSyncRemoteNodeResponse{
			ID:          node.ID,
			ParentID:    node.ParentID,
			Title:       node.Title,
			HasChildren: hasChildren[node.ID],
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{"nodes": response})
}

// RunDocSync POST /api/docs/sync/sources/{id}/run starts one run and returns
// its record. The run continues in the background; clients poll the source.
func (h *Handler) RunDocSync(w http.ResponseWriter, r *http.Request) {
	userID, wsUUID, workspaceID, ok := h.docWorkspace(w, r)
	if !ok {
		return
	}
	row, ok := h.docSyncSource(w, r)
	if !ok {
		return
	}
	if !h.canManageDocSyncSource(w, r, userID, workspaceID, row) {
		return
	}
	if !row.Enabled {
		writeError(w, http.StatusConflict, "sync source is disabled")
		return
	}
	ctx := r.Context()
	// A run interrupted by a restart leaves a "running" row behind; age it out
	// instead of blocking the source forever.
	if _, err := h.DB.Exec(ctx, `UPDATE doc_sync_run SET status = 'failed', error = '同步被中断', finished_at = now()
WHERE workspace_id = $1 AND source_id = $2 AND status = 'running' AND started_at < now() - $3::interval`,
		wsUUID, parseUUID(row.ID), docSyncStaleRunAfter.String()); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to start sync")
		return
	}
	var running int
	if err := h.DB.QueryRow(ctx, `SELECT count(*) FROM doc_sync_run WHERE workspace_id = $1 AND source_id = $2 AND status = 'running'`,
		wsUUID, parseUUID(row.ID)).Scan(&running); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to start sync")
		return
	}
	if running > 0 {
		writeError(w, http.StatusConflict, "this sync source is already running")
		return
	}
	source, err := h.docSyncSourceFromRow(row)
	if err != nil {
		slog.Error("load stored doc sync source", "source_id", row.ID, "error", err)
		writeError(w, http.StatusInternalServerError, "failed to load sync source")
		return
	}
	if !h.docSyncAccountReady(w, r, source) {
		return
	}
	run, err := scanDocSyncRun(h.DB.QueryRow(ctx, `INSERT INTO doc_sync_run (workspace_id, source_id, status)
VALUES ($1::uuid, $2::uuid, 'running')
RETURNING `+docSyncRunColumns, wsUUID, parseUUID(row.ID)))
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to start sync")
		return
	}
	if _, err := h.DB.Exec(ctx, `UPDATE doc_sync_source SET last_status = 'running', last_error = '', last_run_at = now() WHERE id = $1 AND workspace_id = $2`,
		parseUUID(row.ID), wsUUID); err != nil {
		slog.Warn("doc sync: mark source running", "error", err)
	}
	go h.executeDocSync(source, uuidToString(run.ID))
	writeJSON(w, http.StatusAccepted, docSyncRunToResponse(run))
}

// docSyncAccountReady validates that the source owner still has a bound
// domain account before a run starts.
func (h *Handler) docSyncAccountReady(w http.ResponseWriter, r *http.Request, source kbsync.Source) bool {
	// A source with its own personal access token needs no domain account.
	if source.Token != "" {
		return true
	}
	if h.PoissonAccounts == nil {
		writeError(w, http.StatusServiceUnavailable, "domain accounts are not configured")
		return false
	}
	if _, _, err := h.PoissonAccounts.Get(r.Context(), source.OwnerID); err != nil {
		if errors.Is(err, poissonaccount.ErrNotConfigured) {
			writeErrorCode(w, http.StatusForbidden, "personal_account_required", "bind your domain account before syncing")
			return false
		}
		writeError(w, http.StatusServiceUnavailable, "domain accounts are unavailable")
		return false
	}
	return true
}

// ListDocSyncRuns GET /api/docs/sync/sources/{id}/runs
func (h *Handler) ListDocSyncRuns(w http.ResponseWriter, r *http.Request) {
	_, wsUUID, _, ok := h.docWorkspace(w, r)
	if !ok {
		return
	}
	row, ok := h.docSyncSource(w, r)
	if !ok {
		return
	}
	limit := 20
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		if parsed, err := strconv.Atoi(raw); err == nil && parsed > 0 && parsed <= 100 {
			limit = parsed
		}
	}
	rows, err := h.DB.Query(r.Context(), `SELECT `+docSyncRunColumns+`
FROM doc_sync_run WHERE workspace_id = $1 AND source_id = $2 ORDER BY started_at DESC LIMIT $3`,
		wsUUID, parseUUID(row.ID), limit)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list sync runs")
		return
	}
	defer rows.Close()
	runs := make([]DocSyncRunResponse, 0, limit)
	for rows.Next() {
		run, err := scanDocSyncRun(rows)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to list sync runs")
			return
		}
		runs = append(runs, docSyncRunToResponse(run))
	}
	writeJSON(w, http.StatusOK, map[string]any{"runs": runs})
}

// executeDocSync runs one source to completion and records the outcome.
func (h *Handler) executeDocSync(source kbsync.Source, runID string) {
	ctx, cancel := context.WithTimeout(context.Background(), docSyncRunTimeout)
	defer cancel()
	status, result, runErr := "succeeded", kbsync.Result{}, error(nil)
	remote, err := h.docSyncRemote(ctx, source)
	if err != nil {
		status, runErr = "failed", err
	} else {
		engine := kbsync.Engine{
			Store: kbsync.NewStore(h.DB, h.TxStarter, source),
			Sink:  docSyncAssetSink{h: h, workspaceID: source.WorkspaceID, ownerID: source.OwnerID},
		}
		result, runErr = engine.Run(ctx, source, remote)
		if runErr != nil {
			status = "failed"
		} else if result.Failed() {
			status = "partial"
		}
	}
	errorText := ""
	if runErr != nil {
		errorText = runErr.Error()
	} else if len(result.Warnings) > 0 {
		errorText = strings.Join(result.Warnings, "；")
	}
	if _, err := h.DB.Exec(ctx, `UPDATE doc_sync_run SET status = $2, docs_created = $3, docs_updated = $4, docs_deleted = $5,
folders_created = $6, folders_deleted = $7, assets_skipped = $8, error = $9, finished_at = now()
WHERE id = $1`, parseUUID(runID), status, result.DocsCreated, result.DocsUpdated, result.DocsDeleted,
		result.FoldersCreated, result.FoldersDeleted, result.AssetsSkipped, truncateDocSyncText(errorText, 4000)); err != nil {
		slog.Error("doc sync: record run", "run_id", runID, "error", err)
	}
	if _, err := h.DB.Exec(ctx, `UPDATE doc_sync_source SET last_status = $2, last_error = $3, last_run_at = now(), updated_at = now()
WHERE id = $1`, parseUUID(source.ID), status, truncateDocSyncText(errorText, 4000)); err != nil {
		slog.Error("doc sync: record source status", "source_id", source.ID, "error", err)
	}
}

// docSyncRemote builds the provider client for a source.
func (h *Handler) docSyncRemote(ctx context.Context, source kbsync.Source) (kbsync.Remote, error) {
	// A source with its own personal access token never falls back to a domain
	// account: the token is the connection it was verified with.
	username, secret, pat := "", "", source.Token
	// A source from before the connection check, or one created through the
	// API without these fields, cannot read ONES at all: say which field is
	// missing instead of letting the station answer with a bare 502.
	if problem := docSyncConnectionProblem(string(source.Provider), pat, source.Team, source.AppID); problem != "" {
		return nil, fmt.Errorf("%s（请移除这个来源后重新添加）", problem)
	}
	if pat == "" {
		if h.PoissonAccounts == nil {
			return nil, errors.New("域账号功能未配置")
		}
		bound, boundSecret, err := h.PoissonAccounts.Get(ctx, source.OwnerID)
		if err != nil {
			return nil, errors.New("创建者的域账号不可用")
		}
		username, secret = bound, boundSecret
	}
	// A direct source reaches the platform from here; only a relay source needs
	// the station its configuration names.
	if source.Connection == kbsync.ConnectionDirect {
		client, err := kbsync.NewDirectClient(source.Provider, source.BaseURL, externalwiki.Credential{
			PAT:      source.Token,
			AppID:    source.AppID,
			Username: username,
			Secret:   secret,
		})
		if err != nil {
			return nil, err
		}
		return kbsync.NewRemote(source, client)
	}
	id, err := uuid.Parse(source.MCPServerID)
	if err != nil {
		return nil, errors.New("同步来源的 MCP 服务器无效")
	}
	wsUUID, err := uuid.Parse(source.WorkspaceID)
	if err != nil {
		return nil, errors.New("同步来源的工作区无效")
	}
	server, err := h.Queries.GetWorkspaceMcpServer(ctx, db.GetWorkspaceMcpServerParams{
		ID:          pgtype.UUID{Bytes: id, Valid: true},
		WorkspaceID: pgtype.UUID{Bytes: wsUUID, Valid: true},
	})
	if err != nil {
		return nil, errors.New("同步来源的 MCP 服务器已不存在")
	}
	config, err := h.storedWorkspaceMcpConfig(server)
	if err != nil {
		return nil, errors.New("同步来源的 MCP 服务器配置不可读")
	}
	request, err := relayMCPRequest(config, uuidToString(server.ID), true)
	if err != nil {
		return nil, errors.New("同步来源的 MCP 服务器配置无效")
	}
	if !server.RelayID.Valid || uuidToString(server.RelayID) != source.RelayID {
		return nil, errors.New("同步来源的中转站配置已变化")
	}
	client := &docSyncClient{h: h, source: source, adapter: request.Adapter, username: username, secret: secret, pat: pat}
	return kbsync.NewRemote(source, client)
}

// docSyncClient performs the native sync reads on the source's relay station.
// The station owns the upstream protocol; this side only names the read.
type docSyncClient struct {
	h        *Handler
	source   kbsync.Source
	adapter  string
	username string
	secret   string
	// pat is a personal access token standing in for username/secret; the
	// station authenticates the upstream wiki with it directly.
	pat string
}

func (c *docSyncClient) Read(ctx context.Context, provider kbsync.Provider, action string, arguments map[string]any) (json.RawMessage, error) {
	if arguments == nil {
		arguments = map[string]any{}
	}
	body, err := json.Marshal(arguments)
	if err != nil {
		return nil, err
	}
	request := relay.Request{
		ResourceID:    c.source.MCPServerID,
		Kind:          relay.KBSyncKind,
		Operation:     action,
		Provider:      string(provider),
		Adapter:       c.adapter,
		Auth:          relay.Auth{Mode: "personal", Username: c.username, Secret: c.secret, PAT: c.pat},
		ContentLength: int64(len(body)),
	}
	res, err := c.h.RelaySessions.Dispatch(ctx, c.source.WorkspaceID, c.source.RelayID, request, io.NopCloser(bytes.NewReader(body)))
	if err != nil {
		return nil, fmt.Errorf("中转站调用失败：%w", err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, 16<<20))
	if err != nil {
		return nil, errors.New("中转站返回了无法读取的响应")
	}
	// A station explains a refused read in the body. Show that instead of the
	// bare status, so "no personal access token" is not read as "the knowledge
	// base is temporarily unavailable".
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		if message := docSyncStationError(data); message != "" {
			return nil, errors.New(message)
		}
	}
	switch {
	case res.StatusCode == http.StatusForbidden, res.StatusCode == http.StatusBadRequest:
		// A station that predates native sync has no such operation; after an
		// upgrade the same read succeeds.
		return nil, fmt.Errorf("%w: 中转站需要升级到支持同步的版本（站端拒绝 %s 读取）", kbsync.ErrCapability, action)
	case res.StatusCode == http.StatusUnauthorized:
		return nil, errors.New("外部知识库拒绝了这组凭据，请检查个人访问令牌或域账号")
	case res.StatusCode == http.StatusTooManyRequests:
		return nil, errors.New("外部知识库限流了这次读取（HTTP 429），请稍后重试")
	case res.StatusCode == http.StatusGatewayTimeout:
		return nil, errors.New("外部知识库响应超时（HTTP 504），请稍后重试")
	case res.StatusCode >= 500:
		return nil, fmt.Errorf("外部知识库暂时不可用（HTTP %d），请稍后重试", res.StatusCode)
	case res.StatusCode < 200 || res.StatusCode >= 300:
		return nil, fmt.Errorf("中转站读取外部知识库失败（HTTP %d）", res.StatusCode)
	}
	if message := docSyncStationError(data); message != "" {
		return nil, errors.New(message)
	}
	return json.RawMessage(data), nil
}

// docSyncStationError reads the explanation a station attaches to a failed
// native sync read. An empty reply has none, and the caller falls back to the
// status-based message.
func docSyncStationError(data []byte) string {
	var probe struct {
		Error string `json:"error"`
	}
	if json.Unmarshal(data, &probe) != nil {
		return ""
	}
	return strings.TrimSpace(probe.Error)
}

// docSyncAssetSink stores a remote attachment as a workspace attachment and
// returns the URL the synced body should link to.
type docSyncAssetSink struct {
	h           *Handler
	workspaceID string
	ownerID     string
}

func (s docSyncAssetSink) SaveAsset(ctx context.Context, data kbsync.AssetData) (string, error) {
	if s.h.Storage == nil {
		return "", errors.New("文件存储未配置")
	}
	if len(data.Bytes) == 0 || len(data.Bytes) > docSyncAssetMaxBytes {
		return "", errors.New("附件大小超出限制")
	}
	id, err := uuid.NewV7()
	if err != nil {
		return "", err
	}
	filename := strings.TrimSpace(data.Filename)
	if filename == "" {
		filename = id.String()
	}
	contentType := strings.TrimSpace(data.ContentType)
	if contentType == "" {
		contentType = http.DetectContentType(data.Bytes)
	}
	key := "workspaces/" + s.workspaceID + "/" + id.String() + path.Ext(filename)
	url, err := s.h.Storage.Upload(ctx, key, data.Bytes, contentType, filename)
	if err != nil {
		return "", err
	}
	row, err := s.h.Queries.CreateAttachment(ctx, db.CreateAttachmentParams{
		ID:           pgtype.UUID{Bytes: id, Valid: true},
		WorkspaceID:  parseUUID(s.workspaceID),
		UploaderType: "member",
		UploaderID:   parseUUID(s.ownerID),
		Filename:     truncateDocSyncText(filename, 255),
		Url:          url,
		ContentType:  contentType,
		SizeBytes:    int64(len(data.Bytes)),
	})
	if err != nil {
		return "", err
	}
	attachment := db.Attachment{ID: row.ID, WorkspaceID: row.WorkspaceID, Url: row.Url}
	return s.h.buildMarkdownURL(attachment, uuidToString(row.ID)), nil
}

func truncateDocSyncText(text string, limit int) string {
	text = strings.TrimSpace(text)
	if len([]rune(text)) <= limit {
		return text
	}
	return string([]rune(text)[:limit])
}
