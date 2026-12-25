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
image, environment, triggered_by, superseded_by, is_express, express_downgraded, queued_at,
batch_head_sha, batch_commit_count, batch_commits, failure_reason, created_at`

const (
	buildDeploymentStatusBuilding   = "building"
	buildDeploymentStatusSucceeded  = "succeeded"
	buildDeploymentStatusFailed     = "failed"
	buildDeploymentStatusQueued     = "queued"
	buildDeploymentStatusSuperseded = "superseded"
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
	// buildDeploymentStaleAfter is how long a build may stay 'building' or
	// 'queued' before the list reports it as failed. The deploy script reports
	// finish from an EXIT trap, which never runs after SIGKILL or a host
	// reboot, and nothing else moves a row out of either state. A 'building'
	// row this old no longer counts as a running build for a new deploy either.
	buildDeploymentStaleAfter = 2 * time.Hour
	// buildDeploymentExpressThrottle: one express ride (an express commit that
	// actually skipped the merge window) per commit author per window. A later
	// express from the same author is queued as a normal build instead.
	buildDeploymentExpressThrottle = 30 * time.Minute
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
	SupersededBy  *string `json:"superseded_by"`
	IsExpress     bool    `json:"is_express"`
	// ExpressDowngraded: the commit asked for express but the author had
	// already used the express lane inside the throttle window, so the build
	// queues like any other.
	ExpressDowngraded bool    `json:"express_downgraded"`
	QueuedAt          *string `json:"queued_at"`
	BatchHeadSHA      string  `json:"batch_head_sha"`
	BatchCommitCount  int     `json:"batch_commit_count"`
	// FailureReason classifies a failed build, e.g. build_stalled when the
	// deploy watchdog killed it for producing no output.
	FailureReason *string `json:"failure_reason"`
	// BatchCommits lists what the bus carried past the previous build, when
	// the deploy reported it.
	BatchCommits json.RawMessage `json:"batch_commits"`
	CreatedAt    string          `json:"created_at"`
}

type buildDeploymentRow struct {
	ID                pgtype.UUID
	WorkspaceID       pgtype.UUID
	RepositoryID      pgtype.UUID
	Version           string
	YearOffset        int32
	Month             int32
	Seq               int32
	CommitSHA         string
	CommitSubject     string
	CommitAuthor      string
	Branch            string
	Status            string
	StartedAt         pgtype.Timestamptz
	FinishedAt        pgtype.Timestamptz
	DeployedAt        pgtype.Timestamptz
	Image             string
	Environment       string
	TriggeredBy       string
	SupersededBy      pgtype.UUID
	IsExpress         bool
	ExpressDowngraded bool
	QueuedAt          pgtype.Timestamptz
	BatchHeadSHA      string
	BatchCommitCount  int32
	BatchCommits      []byte
	FailureReason     pgtype.Text
	CreatedAt         pgtype.Timestamptz
}

func scanBuildDeployment(scanner interface{ Scan(...any) error }) (buildDeploymentRow, error) {
	var row buildDeploymentRow
	err := scanner.Scan(
		&row.ID, &row.WorkspaceID, &row.RepositoryID, &row.Version, &row.YearOffset, &row.Month, &row.Seq,
		&row.CommitSHA, &row.CommitSubject, &row.CommitAuthor, &row.Branch, &row.Status, &row.StartedAt, &row.FinishedAt, &row.DeployedAt,
		&row.Image, &row.Environment, &row.TriggeredBy, &row.SupersededBy, &row.IsExpress, &row.ExpressDowngraded, &row.QueuedAt,
		&row.BatchHeadSHA, &row.BatchCommitCount, &row.BatchCommits, &row.FailureReason, &row.CreatedAt,
	)
	return row, err
}

func buildDeploymentToResponse(row buildDeploymentRow) BuildDeploymentResponse {
	return BuildDeploymentResponse{
		ID:                uuidToString(row.ID),
		WorkspaceID:       uuidToString(row.WorkspaceID),
		RepositoryID:      uuidToPtr(row.RepositoryID),
		Version:           row.Version,
		YearOffset:        int(row.YearOffset),
		Month:             int(row.Month),
		Seq:               int(row.Seq),
		CommitSHA:         row.CommitSHA,
		CommitSubject:     row.CommitSubject,
		CommitAuthor:      row.CommitAuthor,
		Branch:            row.Branch,
		Status:            row.Status,
		StartedAt:         timestampToString(row.StartedAt),
		FinishedAt:        timestampToPtr(row.FinishedAt),
		DeployedAt:        timestampToPtr(row.DeployedAt),
		Image:             row.Image,
		Environment:       row.Environment,
		TriggeredBy:       row.TriggeredBy,
		SupersededBy:      uuidToPtr(row.SupersededBy),
		IsExpress:         row.IsExpress,
		ExpressDowngraded: row.ExpressDowngraded,
		QueuedAt:          timestampToPtr(row.QueuedAt),
		BatchHeadSHA:      row.BatchHeadSHA,
		BatchCommitCount:  int(row.BatchCommitCount),
		BatchCommits:      row.BatchCommits,
		FailureReason:     textToPtr(row.FailureReason),
		CreatedAt:         timestampToString(row.CreatedAt),
	}
}

// RegisterBuildDeploymentReportRoutes mounts the token-gated write endpoints
// on the root router, outside the user-session auth groups: the build script
// has no user login and authenticates with MULTICA_BUILD_REPORT_TOKEN.
func (h *Handler) RegisterBuildDeploymentReportRoutes(r chi.Router) {
	r.Post("/api/workspaces/{workspaceId}/build-deployments", h.CreateBuildDeployment)
	r.Post("/api/workspaces/{workspaceId}/build-deployments/queue", h.QueueBuildDeployment)
	r.Get("/api/workspaces/{workspaceId}/build-deployments/latest", h.LatestBuildDeployment)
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
	current, err := h.currentBuild(r.Context(), wsUUID, repoUUID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load the current build")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"build_deployments": items, "duration_stats": stats, "current_build": current,
	})
}

// currentBuild returns the build that is live, or nil when none ever
// succeeded: the newest succeeded one, preferring one that reported a deploy
// time. It is read apart from the list, because enough queued, merged or
// failed records can push it past the listed rows.
func (h *Handler) currentBuild(ctx context.Context, ws, repo pgtype.UUID) (*BuildDeploymentResponse, error) {
	row, err := scanBuildDeployment(h.DB.QueryRow(ctx, `SELECT `+buildDeploymentColumns+`
FROM build_deployments
WHERE workspace_id = $1 AND ($2::uuid IS NULL OR repository_id = $2) AND status = 'succeeded'
ORDER BY (deployed_at IS NULL), started_at DESC, id DESC
LIMIT 1`, ws, repo))
	if isNotFound(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	resp := buildDeploymentToResponse(row)
	return &resp, nil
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
	// Express builds are real builds and count in the figures; the board notes
	// how many of the samples came through the express lane.
	ExpressCount int `json:"express_count"`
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
	(SELECT count(*) FROM build_deployments
	 WHERE workspace_id = $1 AND ($2::uuid IS NULL OR repository_id = $2)
	   AND status = 'succeeded' AND is_express),
	(SELECT version FROM d ORDER BY secs ASC, started_at DESC LIMIT 1),
	(SELECT version FROM d ORDER BY secs DESC, started_at DESC LIMIT 1)
FROM d`, ws, repo).Scan(&stats.Samples, &median, &fastest, &slowest, &stats.ExpressCount, &fastestVersion, &slowestVersion)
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

// expireStaleBuild reports a build that has been 'building' — or a queued one
// whose deploy died before it ever reached the lock — for longer than
// buildDeploymentStaleAfter as failed. The stored row is left alone, so a
// late finish report still records the real outcome.
func expireStaleBuild(row buildDeploymentRow, now time.Time) buildDeploymentRow {
	if row.Status != buildDeploymentStatusBuilding && row.Status != buildDeploymentStatusQueued {
		return row
	}
	ref := row.StartedAt
	if row.Status == buildDeploymentStatusQueued {
		ref = row.QueuedAt
		if !ref.Valid {
			ref = row.CreatedAt
		}
	}
	if ref.Valid && now.Sub(ref.Time) > buildDeploymentStaleAfter {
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
	// QueuedID moves a build queued by the queue endpoint into 'building'
	// instead of inserting a new row: the deploy script queues before it waits
	// for the release lock, so the board shows the wait, and the same record
	// carries the build once it starts.
	QueuedID  string `json:"queued_id"`
	IsExpress bool   `json:"is_express"`
	// ExpressDowngraded records that the express request was throttled; the
	// row keeps is_express so the board can show why it queued normally.
	ExpressDowngraded bool `json:"express_downgraded"`
	// The vertex-dev HEAD the bus actually builds, and how many commits it
	// carries past the previous build.
	BatchHeadSHA     string `json:"batch_head_sha"`
	BatchCommitCount int    `json:"batch_commit_count"`
	// BatchCommits lists those commits as {sha, author, subject} objects for
	// the board's hover; empty keeps the older count-only display.
	BatchCommits json.RawMessage `json:"batch_commits"`
}

// insertBuildDeployment writes a new record in one of the two opening states:
// 'building' for a report that skipped the queue (older scripts), 'queued'
// for one that registered before waiting for the release lock.
func (h *Handler) insertBuildDeployment(ctx context.Context, wsUUID, repoUUID pgtype.UUID,
	versionText string, version deployment.Version, req *createBuildDeploymentRequest, status string,
) (buildDeploymentRow, error) {
	// Serialize the insert with LockWorkspaceForDelete. A delayed report must
	// not recreate a build after the workspace has been removed.
	return scanBuildDeployment(h.DB.QueryRow(ctx, `WITH live AS (
    SELECT id FROM workspace WHERE id = $1 FOR KEY SHARE
)
INSERT INTO build_deployments
    (workspace_id, repository_id, version, year_offset, month, seq,
     commit_sha, commit_subject, commit_author, branch, status, image, environment, triggered_by,
     is_express, express_downgraded, queued_at, started_at, created_at, updated_at)
SELECT live.id, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, now(), now(), now(), now()
FROM live
RETURNING `+buildDeploymentColumns,
		wsUUID, repoUUID, versionText, version.YearOffset, version.Month, version.Seq,
		req.CommitSHA, req.CommitSubject, req.CommitAuthor, req.Branch, status, req.Image, req.Environment,
		req.TriggeredBy, req.IsExpress, req.ExpressDowngraded))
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

	// A queued build starts: the same record the board has shown as queued
	// since the deploy script registered moves to 'building'.
	if strings.TrimSpace(req.QueuedID) != "" {
		h.startQueuedBuildDeployment(w, r, wsUUID, &req)
		return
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

		row, err := h.insertBuildDeployment(r.Context(), wsUUID, repoUUID, versionText, version, &req,
			buildDeploymentStatusBuilding)
		if err == nil {
			writeJSON(w, http.StatusCreated, buildDeploymentToResponse(row))
			return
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
}

// parseBatchCommits validates the hover list the deploy reports: a JSON array
// of {sha, author, subject} objects, or nothing at all.
func parseBatchCommits(raw json.RawMessage) (json.RawMessage, string) {
	if len(raw) == 0 {
		return nil, ""
	}
	var commits []struct {
		SHA     string `json:"sha"`
		Author  string `json:"author"`
		Subject string `json:"subject"`
	}
	if err := json.Unmarshal(raw, &commits); err != nil {
		return nil, "batch_commits"
	}
	if len(commits) > buildBatchCommitsMax {
		return nil, "batch_commits"
	}
	for _, commit := range commits {
		if commit.SHA == "" {
			return nil, "batch_commits"
		}
	}
	return raw, ""
}

const buildBatchCommitsMax = 200

// startQueuedBuildDeployment moves a build from 'queued' to 'building' when
// its deploy reaches the front of the line. A row already 'building' answers
// 200 so a retried report stays idempotent; any other state is a conflict.
func (h *Handler) startQueuedBuildDeployment(w http.ResponseWriter, r *http.Request,
	wsUUID pgtype.UUID, req *createBuildDeploymentRequest,
) {
	idUUID, err := parseUUIDStrict(strings.TrimSpace(req.QueuedID))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid queued id")
		return
	}
	if req.BatchCommitCount < 0 {
		writeError(w, http.StatusBadRequest, "invalid batch_commit_count")
		return
	}
	batchCommits, badField := parseBatchCommits(req.BatchCommits)
	if badField != "" {
		writeError(w, http.StatusBadRequest, "invalid "+badField)
		return
	}
	row, err := scanBuildDeployment(h.DB.QueryRow(r.Context(), `UPDATE build_deployments SET
    status = $3,
    started_at = now(),
    batch_head_sha = $4,
    batch_commit_count = $5,
    batch_commits = $7::jsonb,
    image = CASE WHEN $6::text <> '' THEN $6::text ELSE image END,
    updated_at = now()
WHERE id = $1 AND workspace_id = $2 AND status = 'queued'
RETURNING `+buildDeploymentColumns, idUUID, wsUUID, buildDeploymentStatusBuilding,
		strings.TrimSpace(req.BatchHeadSHA), req.BatchCommitCount, strings.TrimSpace(req.Image),
		batchCommits))
	if err == nil {
		writeJSON(w, http.StatusOK, buildDeploymentToResponse(row))
		return
	}
	if !isNotFound(err) {
		writeError(w, http.StatusInternalServerError, "failed to start build deployment")
		return
	}
	// The row exists but is no longer queued: a start report that arrives
	// twice is answered with the row it already moved.
	var status string
	if selErr := h.DB.QueryRow(r.Context(),
		`SELECT status FROM build_deployments WHERE id = $1 AND workspace_id = $2`,
		idUUID, wsUUID).Scan(&status); selErr == nil && status == buildDeploymentStatusBuilding {
		row, selErr = scanBuildDeployment(h.DB.QueryRow(r.Context(), `SELECT `+buildDeploymentColumns+`
FROM build_deployments WHERE id = $1 AND workspace_id = $2`, idUUID, wsUUID))
		if selErr == nil {
			writeJSON(w, http.StatusOK, buildDeploymentToResponse(row))
			return
		}
	}
	writeJSON(w, http.StatusConflict, map[string]string{
		"error":  "build_deployment_not_queued",
		"status": status,
	})
}

type queueBuildDeploymentResponse struct {
	ID      string `json:"id"`
	Version string `json:"version"`
	// Deduplicated: the same commit already has a building or succeeded
	// record, so the caller does not queue again.
	Deduplicated      bool `json:"deduplicated"`
	ExpressDowngraded bool `json:"express_downgraded"`
	// The newest build that started, for the deploy script's supersede check:
	// if that build's head contains the caller's commit, a later bus already
	// carried it and the caller reports superseded instead of building.
	LatestID        string `json:"latest_id,omitempty"`
	LatestHeadSHA   string `json:"latest_head_sha,omitempty"`
	LatestCommitSHA string `json:"latest_commit_sha,omitempty"`
	LatestStatus    string `json:"latest_status,omitempty"`
	LatestVersion   string `json:"latest_version,omitempty"`
}

// QueueBuildDeployment handles POST /api/workspaces/{workspaceId}/build-deployments/queue.
func (h *Handler) QueueBuildDeployment(w http.ResponseWriter, r *http.Request) {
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

	respond := func(row buildDeploymentRow, deduplicated, expressDowngraded bool) {
		resp := queueBuildDeploymentResponse{
			ID:                uuidToString(row.ID),
			Version:           row.Version,
			Deduplicated:      deduplicated,
			ExpressDowngraded: expressDowngraded,
		}
		if latest, found, err := h.latestStartedBuild(r.Context(), wsUUID, repoUUID); err == nil && found {
			resp.LatestID = uuidToString(latest.ID)
			resp.LatestHeadSHA = latest.BatchHeadSHA
			resp.LatestCommitSHA = latest.CommitSHA
			resp.LatestStatus = latest.Status
			resp.LatestVersion = latest.Version
		}
		writeJSON(w, http.StatusOK, resp)
	}

	// Same-SHA dedup: a commit that is building or already live does not
	// queue again; the caller reports against the existing record instead. A
	// build that died without reporting must not block its commit for good.
	if strings.TrimSpace(req.CommitSHA) != "" {
		row, err := scanBuildDeployment(h.DB.QueryRow(r.Context(), `SELECT `+buildDeploymentColumns+`
FROM build_deployments
WHERE workspace_id = $1 AND commit_sha = $2 AND ($3::uuid IS NULL OR repository_id = $3)
  AND (status = 'succeeded' OR status = 'building' AND started_at > now() - $4::interval)
ORDER BY started_at DESC, id DESC
LIMIT 1`, wsUUID, req.CommitSHA, repoUUID, buildDeploymentStaleAfter.String()))
		if err == nil {
			respond(row, true, false)
			return
		}
		if !isNotFound(err) {
			writeError(w, http.StatusInternalServerError, "failed to check for an existing build")
			return
		}
	}

	// Express throttle: an express commit that already skipped the window for
	// this author inside the throttle window rides as a normal build instead.
	expressDowngraded := false
	if req.IsExpress {
		var recent int
		if err := h.DB.QueryRow(r.Context(), `SELECT count(*) FROM build_deployments
WHERE workspace_id = $1 AND commit_author = $2 AND is_express AND NOT express_downgraded
  AND created_at > now() - $3::interval`,
			wsUUID, req.CommitAuthor, buildDeploymentExpressThrottle.String()).Scan(&recent); err == nil && recent > 0 {
			expressDowngraded = true
		}
	}
	req.ExpressDowngraded = expressDowngraded

	// The queued row allocates its version now: every report consumes a
	// number, and the board shows the version it will ship under while it
	// waits.
	var row buildDeploymentRow
	for attempt := 1; ; attempt++ {
		now := time.Now().UTC()
		yearOffset := now.Year() - deployment.FirstVersionYear
		month := int(now.Month())
		nextSeq, err := h.nextBuildDeploymentSeq(r.Context(), wsUUID, yearOffset, month)
		if err != nil {
			writeError(w, http.StatusInternalServerError, "failed to allocate version")
			return
		}
		version := deployment.Version{YearOffset: yearOffset, Month: month, Seq: nextSeq}
		row, err = h.insertBuildDeployment(r.Context(), wsUUID, repoUUID, version.String(), version, &req,
			buildDeploymentStatusQueued)
		if err == nil {
			respond(row, false, expressDowngraded)
			return
		}
		if isNotFound(err) {
			writeError(w, http.StatusNotFound, "workspace not found")
			return
		}
		if !isUniqueViolation(err) || attempt >= buildDeploymentAllocateAttempts {
			writeError(w, http.StatusInternalServerError, "failed to queue build deployment")
			return
		}
	}
}

// latestStartedBuild returns the newest build that started (building or
// succeeded). Failed builds never carry anything, and neither does one that has
// been building past buildDeploymentStaleAfter: a commit not in the latest
// usable bus's head still needs a build.
func (h *Handler) latestStartedBuild(ctx context.Context, ws, repo pgtype.UUID) (buildDeploymentRow, bool, error) {
	row, err := scanBuildDeployment(h.DB.QueryRow(ctx, `SELECT `+buildDeploymentColumns+`
FROM build_deployments
WHERE workspace_id = $1 AND ($2::uuid IS NULL OR repository_id = $2)
  AND (status = 'succeeded' OR status = 'building' AND started_at > now() - $3::interval)
ORDER BY started_at DESC, id DESC
LIMIT 1`, ws, repo, buildDeploymentStaleAfter.String()))
	if isNotFound(err) {
		return row, false, nil
	}
	if err != nil {
		return row, false, err
	}
	return row, true, nil
}

// LatestBuildDeployment handles GET /api/workspaces/{workspaceId}/build-deployments/latest.
func (h *Handler) LatestBuildDeployment(w http.ResponseWriter, r *http.Request) {
	if !h.requireBuildReportToken(w, r) {
		return
	}
	wsUUID, ok := parseUUIDOrBadRequest(w, workspaceIDFromRequest(r), "workspace id")
	if !ok || !buildReportWorkspaceAllowed(w, wsUUID) {
		return
	}
	var repoUUID pgtype.UUID
	if raw := strings.TrimSpace(r.URL.Query().Get("repository_id")); raw != "" {
		parsed, err := parseUUIDStrict(raw)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid repository id")
			return
		}
		repoUUID = parsed
	}
	row, found, err := h.latestStartedBuild(r.Context(), wsUUID, repoUUID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to load the latest build")
		return
	}
	if !found {
		writeJSON(w, http.StatusOK, map[string]any{"build_deployment": nil})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"build_deployment": buildDeploymentToResponse(row)})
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
	// SupersededBy names the later build that carried this one's commit live;
	// only accepted with the superseded status.
	SupersededBy *string `json:"superseded_by"`
	// FailureReason classifies a failed build, e.g. build_stalled; only
	// accepted with the failed status.
	FailureReason *string `json:"failure_reason"`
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
	if req.Status != buildDeploymentStatusSucceeded && req.Status != buildDeploymentStatusFailed &&
		req.Status != buildDeploymentStatusSuperseded {
		writeError(w, http.StatusBadRequest, "status must be succeeded, failed or superseded")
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
	// A superseded build points at the later bus that carried its commit live.
	var supersededBy pgtype.UUID
	if req.SupersededBy != nil && strings.TrimSpace(*req.SupersededBy) != "" {
		raw := strings.TrimSpace(*req.SupersededBy)
		if req.Status != buildDeploymentStatusSuperseded {
			writeError(w, http.StatusBadRequest, "superseded_by requires the superseded status")
			return
		}
		parsed, err := parseUUIDStrict(raw)
		if err != nil {
			writeError(w, http.StatusBadRequest, "invalid superseded_by")
			return
		}
		var one int
		if selErr := h.DB.QueryRow(r.Context(),
			`SELECT 1 FROM build_deployments WHERE id = $1 AND workspace_id = $2`, parsed, wsUUID).Scan(&one); selErr != nil {
			writeError(w, http.StatusBadRequest, "unknown superseded_by build")
			return
		}
		supersededBy = parsed
	}
	// A failure reason only describes a failed build.
	var failureReason pgtype.Text
	if req.FailureReason != nil && strings.TrimSpace(*req.FailureReason) != "" {
		if req.Status != buildDeploymentStatusFailed {
			writeError(w, http.StatusBadRequest, "failure_reason requires the failed status")
			return
		}
		failureReason = pgtype.Text{String: strings.TrimSpace(*req.FailureReason), Valid: true}
	}
	// A superseded or failed report arrives for a build still queued (another
	// bus carried it, or its deploy stopped before the build) or one that had
	// already started; only a running build can succeed.
	allowedStatuses := []string{buildDeploymentStatusBuilding}
	if req.Status != buildDeploymentStatusSucceeded {
		allowedStatuses = append(allowedStatuses, buildDeploymentStatusQueued)
	}

	row, err := scanBuildDeployment(h.DB.QueryRow(r.Context(), `UPDATE build_deployments SET
    status = $3,
    finished_at = COALESCE($4::timestamptz, now()),
    deployed_at = COALESCE($5::timestamptz, deployed_at),
    image = CASE WHEN $6::text IS NOT NULL THEN $6::text ELSE image END,
    superseded_by = COALESCE($7::uuid, superseded_by),
    failure_reason = CASE WHEN $9::text IS NOT NULL THEN $9::text ELSE failure_reason END,
    updated_at = now()
WHERE id = $1 AND workspace_id = $2 AND status = ANY($8::text[])
RETURNING `+buildDeploymentColumns, idUUID, wsUUID, req.Status, finishedAt, deployedAt, req.Image,
		supersededBy, allowedStatuses, failureReason))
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
