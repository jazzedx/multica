package handler

import (
	"context"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/deployment"
)

// Build deployment records. The pipeline board reads them as a workspace
// member; the deploy script reports build start and finish with a shared
// report token instead of a user session.

const buildDeploymentColumns = `id, workspace_id, repository_id, version, year_offset, month, seq,
commit_sha, commit_subject, commit_author, branch, status, started_at, finished_at, deployed_at,
image, environment, triggered_by, created_at`

const (
	buildDeploymentStatusBuilding  = "building"
	buildDeploymentStatusSucceeded = "succeeded"
	buildDeploymentStatusFailed    = "failed"
)

const (
	buildReportTokenEnv = "MULTICA_BUILD_REPORT_TOKEN"
	// buildReportWorkspacesEnv optionally limits the shared token to a
	// comma-separated list of workspace ids. Unset keeps every workspace open.
	buildReportWorkspacesEnv     = "MULTICA_BUILD_REPORT_WORKSPACE_IDS"
	buildDeploymentsDefaultLimit = 20
	buildDeploymentsMaxLimit     = 100
	// buildDeploymentAllocateAttempts bounds the retries of a server-allocated
	// version that lost a race on the (workspace, month, seq) unique index.
	buildDeploymentAllocateAttempts = 5
	// buildDeploymentStaleAfter is how long a build may stay 'building'
	// before the list reports it as failed. The deploy script reports finish
	// from an EXIT trap, which never runs after SIGKILL or a host reboot, and
	// nothing else moves a row out of 'building'.
	buildDeploymentStaleAfter = 2 * time.Hour
)

type BuildDeploymentResponse struct {
	ID            string  `json:"id"`
	WorkspaceID   string  `json:"workspace_id"`
	RepositoryID  *string `json:"repository_id"`
	Version       string  `json:"version"`
	YearOffset    int     `json:"year_offset"`
	Month         int     `json:"month"`
	Seq           int     `json:"seq"`
	CommitSHA     string  `json:"commit_sha"`
	CommitSubject string  `json:"commit_subject"`
	CommitAuthor  string  `json:"commit_author"`
	Branch        string  `json:"branch"`
	Status        string  `json:"status"`
	StartedAt     string  `json:"started_at"`
	FinishedAt    *string `json:"finished_at"`
	DeployedAt    *string `json:"deployed_at"`
	Image         string  `json:"image"`
	Environment   string  `json:"environment"`
	TriggeredBy   string  `json:"triggered_by"`
	CreatedAt     string  `json:"created_at"`
}

type buildDeploymentRow struct {
	ID            pgtype.UUID
	WorkspaceID   pgtype.UUID
	RepositoryID  pgtype.UUID
	Version       string
	YearOffset    int32
	Month         int32
	Seq           int32
	CommitSHA     string
	CommitSubject string
	CommitAuthor  string
	Branch        string
	Status        string
	StartedAt     pgtype.Timestamptz
	FinishedAt    pgtype.Timestamptz
	DeployedAt    pgtype.Timestamptz
	Image         string
	Environment   string
	TriggeredBy   string
	CreatedAt     pgtype.Timestamptz
}

func scanBuildDeployment(scanner interface{ Scan(...any) error }) (buildDeploymentRow, error) {
	var row buildDeploymentRow
	err := scanner.Scan(
		&row.ID, &row.WorkspaceID, &row.RepositoryID, &row.Version, &row.YearOffset, &row.Month, &row.Seq,
		&row.CommitSHA, &row.CommitSubject, &row.CommitAuthor, &row.Branch, &row.Status, &row.StartedAt, &row.FinishedAt, &row.DeployedAt,
		&row.Image, &row.Environment, &row.TriggeredBy, &row.CreatedAt,
	)
	return row, err
}

func buildDeploymentToResponse(row buildDeploymentRow) BuildDeploymentResponse {
	return BuildDeploymentResponse{
		ID:            uuidToString(row.ID),
		WorkspaceID:   uuidToString(row.WorkspaceID),
		RepositoryID:  uuidToPtr(row.RepositoryID),
		Version:       row.Version,
		YearOffset:    int(row.YearOffset),
		Month:         int(row.Month),
		Seq:           int(row.Seq),
		CommitSHA:     row.CommitSHA,
		CommitSubject: row.CommitSubject,
		CommitAuthor:  row.CommitAuthor,
		Branch:        row.Branch,
		Status:        row.Status,
		StartedAt:     timestampToString(row.StartedAt),
		FinishedAt:    timestampToPtr(row.FinishedAt),
		DeployedAt:    timestampToPtr(row.DeployedAt),
		Image:         row.Image,
		Environment:   row.Environment,
		TriggeredBy:   row.TriggeredBy,
		CreatedAt:     timestampToString(row.CreatedAt),
	}
}

// RegisterBuildDeploymentReportRoutes mounts the token-gated write endpoints
// on the root router, outside the user-session auth groups: the build script
// has no user login and authenticates with MULTICA_BUILD_REPORT_TOKEN.
func (h *Handler) RegisterBuildDeploymentReportRoutes(r chi.Router) {
	r.Post("/api/workspaces/{workspaceId}/build-deployments", h.CreateBuildDeployment)
	r.Post("/api/workspaces/{workspaceId}/build-deployments/{id}/finish", h.FinishBuildDeployment)
}

// requireBuildReportToken enforces the shared report token. An unset env var
// disables the report endpoints (503); a missing or wrong token is 401.
func (h *Handler) requireBuildReportToken(w http.ResponseWriter, r *http.Request) bool {
	token := strings.TrimSpace(os.Getenv(buildReportTokenEnv))
	if token == "" {
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "build_report_disabled"})
		return false
	}
	presented := ""
	if raw := strings.TrimSpace(r.Header.Get("Authorization")); raw != "" {
		if scheme, value, ok := strings.Cut(raw, " "); ok && strings.EqualFold(scheme, "bearer") {
			presented = strings.TrimSpace(value)
		}
	}
	if presented == "" {
		presented = strings.TrimSpace(r.Header.Get("X-Build-Token"))
	}
	if presented == "" || subtle.ConstantTimeCompare([]byte(presented), []byte(token)) != 1 {
		writeError(w, http.StatusUnauthorized, "unauthorized")
		return false
	}
	return true
}

// buildReportWorkspaceAllowed applies MULTICA_BUILD_REPORT_WORKSPACE_IDS. The
// report token is one instance-wide secret; the allow-list keeps a token
// leaked from one team's CI from writing builds into every other workspace.
// An entry that is not a UUID matches nothing.
func buildReportWorkspaceAllowed(w http.ResponseWriter, wsUUID pgtype.UUID) bool {
	raw := strings.TrimSpace(os.Getenv(buildReportWorkspacesEnv))
	if raw == "" {
		return true
	}
	for _, entry := range strings.Split(raw, ",") {
		allowed, err := parseUUIDStrict(strings.TrimSpace(entry))
		if err == nil && allowed == wsUUID {
			return true
		}
	}
	writeError(w, http.StatusForbidden, "workspace not allowed for build reports")
	return false
}

// buildRepositoryConfigured reports whether repoUUID names one of the
// workspace's configured repositories. A repository's id is the 32-hex key the
// repository endpoints return, which repository_id carries as a UUID.
func (h *Handler) buildRepositoryConfigured(ctx context.Context, wsUUID, repoUUID pgtype.UUID) (bool, error) {
	ws, err := h.Queries.GetWorkspace(ctx, wsUUID)
	if err != nil {
		return false, err
	}
	conns, err := h.Queries.ListVCSConnectionsByWorkspace(ctx, wsUUID)
	if err != nil {
		return false, err
	}
	insts, err := h.Queries.ListGitHubInstallationsByWorkspace(ctx, wsUUID)
	if err != nil {
		return false, err
	}
	sources, err := repositorySources(ws, conns, insts, false)
	if err != nil {
		return false, err
	}
	key := hex.EncodeToString(repoUUID.Bytes[:])
	for _, source := range sources {
		if source.ID == key {
			return true, nil
		}
	}
	return false, nil
}

func workspaceIDFromRequest(r *http.Request) string {
	if id := chi.URLParam(r, "workspaceId"); id != "" {
		return id
	}
	return chi.URLParam(r, "id")
}

// ListBuildDeployments handles GET /api/workspaces/{workspaceId}/build-deployments.
func (h *Handler) ListBuildDeployments(w http.ResponseWriter, r *http.Request) {
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceIDFromRequest(r), "workspace id")
	if !ok {
		return
	}
	limit := buildDeploymentsDefaultLimit
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 {
			writeError(w, http.StatusBadRequest, "invalid limit")
			return
		}
		if n > buildDeploymentsMaxLimit {
			n = buildDeploymentsMaxLimit
		}
		limit = n
	}
	// repository_id narrows the list to builds reported for one repository,
	// matching the pipeline board's repository filter. Without it every build
	// of the workspace is listed.
	var repoUUID pgtype.UUID
	if raw := strings.TrimSpace(r.URL.Query().Get("repository_id")); raw != "" {
		parsed, err := parseUUIDStrict(raw)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid repository id")
			return
		}
		repoUUID = parsed
	}
	rows, err := h.DB.Query(r.Context(), `SELECT `+buildDeploymentColumns+`
FROM build_deployments
WHERE workspace_id = $1 AND ($3::uuid IS NULL OR repository_id = $3)
ORDER BY started_at DESC, id DESC
LIMIT $2`, wsUUID, limit, repoUUID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list build deployments")
		return
	}
	defer rows.Close()
	items := make([]BuildDeploymentResponse, 0, limit)
	for rows.Next() {
		row, err := scanBuildDeployment(rows)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to list build deployments")
			return
		}
		items = append(items, buildDeploymentToResponse(expireStaleBuild(row, time.Now())))
	}
	if err := rows.Err(); err != nil {
		writeError(w, http.StatusInternalServerError, "failed to list build deployments")
		return
	}
	stats, err := h.buildDurationStats(r.Context(), wsUUID, repoUUID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to summarize build durations")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"build_deployments": items, "duration_stats": stats})
}

// Build duration summary for the pipeline board: the typical (median), fastest
// and slowest successful build. Computed over every matching row, not the
// listed page. Only real successful builds count: a failed build has no
// meaningful duration, and a backfilled record whose finish predates its start
// (negative elapsed) is not a measurement and would drag any average negative.
type buildDurationStats struct {
	Samples int `json:"samples"`
	// Seconds; null when there is no usable sample.
	Median  *int `json:"median_seconds"`
	Fastest *int `json:"fastest_seconds"`
	Slowest *int `json:"slowest_seconds"`
	// Version of the fastest and slowest build, for a link back to the row.
	FastestVersion string `json:"fastest_version,omitempty"`
	SlowestVersion string `json:"slowest_version,omitempty"`
}

func (h *Handler) buildDurationStats(ctx context.Context, ws, repo pgtype.UUID) (buildDurationStats, error) {
	var stats buildDurationStats
	var median, fastest, slowest *int
	// The version subselects are NULL for a workspace without a usable build,
	// so they scan through pointers and not into the response's strings.
	var fastestVersion, slowestVersion *string
	err := h.DB.QueryRow(ctx, `WITH d AS (
	SELECT version, started_at, extract(epoch FROM (finished_at - started_at))::bigint AS secs
	FROM build_deployments
	WHERE workspace_id = $1 AND ($2::uuid IS NULL OR repository_id = $2)
	  AND status = 'succeeded' AND finished_at IS NOT NULL
	  AND finished_at > started_at
)
SELECT count(*),
	(SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY secs)::bigint FROM d),
	(SELECT min(secs) FROM d),
	(SELECT max(secs) FROM d),
	(SELECT version FROM d ORDER BY secs ASC, started_at DESC LIMIT 1),
	(SELECT version FROM d ORDER BY secs DESC, started_at DESC LIMIT 1)
FROM d`, ws, repo).Scan(&stats.Samples, &median, &fastest, &slowest, &fastestVersion, &slowestVersion)
	if err != nil {
		return stats, err
	}
	stats.Median, stats.Fastest, stats.Slowest = median, fastest, slowest
	if fastestVersion != nil {
		stats.FastestVersion = *fastestVersion
	}
	if slowestVersion != nil {
		stats.SlowestVersion = *slowestVersion
	}
	return stats, nil
}

// expireStaleBuild reports a build that has been 'building' for longer than
// buildDeploymentStaleAfter as failed. The stored row is left alone, so a
// late finish report still records the real outcome.
func expireStaleBuild(row buildDeploymentRow, now time.Time) buildDeploymentRow {
	if row.Status == buildDeploymentStatusBuilding && row.StartedAt.Valid &&
		now.Sub(row.StartedAt.Time) > buildDeploymentStaleAfter {
		row.Status = buildDeploymentStatusFailed
	}
	return row
}

type createBuildDeploymentRequest struct {
	Version       string  `json:"version"`
	RepositoryID  *string `json:"repository_id"`
	CommitSHA     string  `json:"commit_sha"`
	CommitSubject string  `json:"commit_subject"`
	CommitAuthor  string  `json:"commit_author"`
	Branch        string  `json:"branch"`
	Image         string  `json:"image"`
	Environment   string  `json:"environment"`
	TriggeredBy   string  `json:"triggered_by"`
}

// CreateBuildDeployment handles POST /api/workspaces/{workspaceId}/build-deployments.
func (h *Handler) CreateBuildDeployment(w http.ResponseWriter, r *http.Request) {
	if !h.requireBuildReportToken(w, r) {
		return
	}
	wsUUID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "workspaceId"), "workspace id")
	if !ok || !buildReportWorkspaceAllowed(w, wsUUID) {
		return
	}
	var req createBuildDeploymentRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	var repoUUID pgtype.UUID
	if req.RepositoryID != nil && strings.TrimSpace(*req.RepositoryID) != "" {
		parsed, err := parseUUIDStrict(strings.TrimSpace(*req.RepositoryID))
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid repository id")
			return
		}
		repoUUID = parsed
	}

	var version deployment.Version
	versionText := strings.TrimSpace(req.Version)
	explicitVersion := versionText != ""
	if explicitVersion {
		parsed, err := deployment.ParseVersion(versionText)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid version")
			return
		}
		version = parsed
	}
	if repoUUID.Valid {
		configured, err := h.buildRepositoryConfigured(r.Context(), wsUUID, repoUUID)
		if err != nil {
			if isNotFound(err) {
				writeError(w, http.StatusNotFound, "workspace not found")
			} else {
				writeError(w, http.StatusInternalServerError, "failed to load workspace repositories")
			}
			return
		}
		if !configured {
			writeError(w, http.StatusBadRequest, "repository is not configured in this workspace")
			return
		}
	}

	// A server-allocated version can collide with a concurrent report that
	// read the same MAX(seq); retry the allocation a few times before giving
	// up. An explicit version is attempted once.
	var row buildDeploymentRow
	for attempt := 1; ; attempt++ {
		if !explicitVersion {
			now := time.Now().UTC()
			yearOffset := now.Year() - deployment.FirstVersionYear
			month := int(now.Month())
			nextSeq, err := h.nextBuildDeploymentSeq(r.Context(), wsUUID, yearOffset, month)
			if err != nil {
				writeError(w, http.StatusInternalServerError, "failed to allocate version")
				return
			}
			version = deployment.Version{YearOffset: yearOffset, Month: month, Seq: nextSeq}
			versionText = version.String()
		}

		// Serialize the insert with LockWorkspaceForDelete. A delayed report must
		// not recreate a build after the workspace has been removed.
		var err error
		row, err = scanBuildDeployment(h.DB.QueryRow(r.Context(), `WITH live AS (
    SELECT id FROM workspace WHERE id = $1 FOR KEY SHARE
)
INSERT INTO build_deployments
    (workspace_id, repository_id, version, year_offset, month, seq,
     commit_sha, commit_subject, commit_author, branch, status, image, environment, triggered_by,
     started_at, created_at, updated_at)
SELECT live.id, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'building', $11, $12, $13, now(), now(), now()
FROM live
RETURNING `+buildDeploymentColumns,
			wsUUID, repoUUID, versionText, version.YearOffset, version.Month, version.Seq,
			req.CommitSHA, req.CommitSubject, req.CommitAuthor, req.Branch, req.Image, req.Environment, req.TriggeredBy))
		if err == nil {
			break
		}
		if isNotFound(err) {
			writeError(w, http.StatusNotFound, "workspace not found")
			return
		}
		if !isUniqueViolation(err) {
			writeError(w, http.StatusInternalServerError, "failed to create build deployment")
			return
		}
		if !explicitVersion && attempt < buildDeploymentAllocateAttempts {
			continue
		}
		// Point the client at the first free seq of the month, not the
		// requested seq+1, so a retry with next_version converges.
		nextSeq, seqErr := h.nextBuildDeploymentSeq(r.Context(), wsUUID, version.YearOffset, version.Month)
		if seqErr != nil {
			writeError(w, http.StatusInternalServerError, "failed to allocate version")
			return
		}
		writeJSON(w, http.StatusConflict, map[string]string{
			"error":        "version_taken",
			"next_version": deployment.FormatVersion(version.YearOffset, version.Month, nextSeq),
		})
		return
	}
	writeJSON(w, http.StatusCreated, buildDeploymentToResponse(row))
}

// nextBuildDeploymentSeq returns the first free seq of a workspace's month.
func (h *Handler) nextBuildDeploymentSeq(ctx context.Context, wsUUID pgtype.UUID, yearOffset, month int) (int, error) {
	var nextSeq int32
	err := h.DB.QueryRow(ctx, `SELECT COALESCE(MAX(seq), 0) + 1
FROM build_deployments
WHERE workspace_id = $1 AND year_offset = $2 AND month = $3`, wsUUID, yearOffset, month).Scan(&nextSeq)
	return int(nextSeq), err
}

type finishBuildDeploymentRequest struct {
	Status     string  `json:"status"`
	Image      *string `json:"image"`
	DeployedAt *string `json:"deployed_at"`
	FinishedAt *string `json:"finished_at"`
}

func parseOptionalTime(raw *string, field string) (pgtype.Timestamptz, string) {
	if raw == nil || strings.TrimSpace(*raw) == "" {
		return pgtype.Timestamptz{}, ""
	}
	t, err := time.Parse(time.RFC3339, strings.TrimSpace(*raw))
	if err != nil {
		return pgtype.Timestamptz{}, field
	}
	return pgtype.Timestamptz{Time: t, Valid: true}, ""
}

// FinishBuildDeployment handles POST /api/workspaces/{workspaceId}/build-deployments/{id}/finish.
func (h *Handler) FinishBuildDeployment(w http.ResponseWriter, r *http.Request) {
	if !h.requireBuildReportToken(w, r) {
		return
	}
	wsUUID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "workspaceId"), "workspace id")
	if !ok || !buildReportWorkspaceAllowed(w, wsUUID) {
		return
	}
	idUUID, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "build deployment id")
	if !ok {
		return
	}
	var req finishBuildDeploymentRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	if req.Status != buildDeploymentStatusSucceeded && req.Status != buildDeploymentStatusFailed {
		writeError(w, http.StatusBadRequest, "status must be succeeded or failed")
		return
	}
	finishedAt, badField := parseOptionalTime(req.FinishedAt, "finished_at")
	if badField != "" {
		writeError(w, http.StatusBadRequest, "invalid "+badField)
		return
	}
	deployedAt, badField := parseOptionalTime(req.DeployedAt, "deployed_at")
	if badField != "" {
		writeError(w, http.StatusBadRequest, "invalid "+badField)
		return
	}

	row, err := scanBuildDeployment(h.DB.QueryRow(r.Context(), `UPDATE build_deployments SET
    status = $3,
    finished_at = COALESCE($4::timestamptz, now()),
    deployed_at = COALESCE($5::timestamptz, deployed_at),
    image = CASE WHEN $6::text IS NOT NULL THEN $6::text ELSE image END,
    updated_at = now()
WHERE id = $1 AND workspace_id = $2 AND status = 'building'
RETURNING `+buildDeploymentColumns, idUUID, wsUUID, req.Status, finishedAt, deployedAt, req.Image))
	if err != nil {
		if isNotFound(err) {
			var existing string
			if selErr := h.DB.QueryRow(r.Context(), `SELECT status FROM build_deployments WHERE id = $1 AND workspace_id = $2`,
				idUUID, wsUUID).Scan(&existing); selErr != nil {
				if isNotFound(selErr) {
					writeError(w, http.StatusNotFound, "build deployment not found")
				} else {
					writeError(w, http.StatusInternalServerError, "failed to load build deployment")
				}
				return
			}
			writeJSON(w, http.StatusConflict, map[string]any{
				"error":  "build_deployment_already_finished",
				"status": existing,
			})
			return
		}
		writeError(w, http.StatusInternalServerError, "failed to finish build deployment")
		return
	}
	writeJSON(w, http.StatusOK, buildDeploymentToResponse(row))
}
