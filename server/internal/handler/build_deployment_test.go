package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/multica-ai/multica/server/internal/deployment"
	"github.com/multica-ai/multica/server/internal/repoactivity"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestCreateBuildDeploymentAllocatesVersions(t *testing.T) {
	ws := dbfx.Workspace(t, "Build versions", "build-versions-"+uuid.NewString())
	dbfx.Cleanup(t, "DELETE FROM build_deployments WHERE workspace_id = $1", ws)
	token := uuid.NewString()
	t.Setenv(buildReportTokenEnv, token)
	start := func(body map[string]string) *http.Request {
		req := newRequest(http.MethodPost, "/api/workspaces/"+ws+"/build-deployments", body)
		req.Header.Set("Authorization", "Bearer "+token)
		return withURLParam(req, "workspaceId", ws)
	}

	now := time.Now().UTC()
	yearOffset := now.Year() - deployment.FirstVersionYear
	month := int(now.Month())
	version := func(seq int) string { return deployment.FormatVersion(yearOffset, month, seq) }

	// Three builds in one month without a version get .1, .2 and .3.
	for seq := 1; seq <= 3; seq++ {
		var got BuildDeploymentResponse
		testutil.Call(t, testHandler.CreateBuildDeployment, start(map[string]string{})).
			Want(http.StatusCreated).JSON(&got)
		if got.Version != version(seq) || got.Seq != seq {
			t.Fatalf("build %d got version %q seq %d, want %q", seq, got.Version, got.Seq, version(seq))
		}
	}

	// A taken explicit version points at the first free seq, not seq+1.
	var conflict map[string]string
	testutil.Call(t, testHandler.CreateBuildDeployment, start(map[string]string{"version": version(1)})).
		Want(http.StatusConflict).JSON(&conflict)
	if conflict["error"] != "version_taken" || conflict["next_version"] != version(4) {
		t.Fatalf("conflict body = %v, want version_taken with next_version %s", conflict, version(4))
	}

	// The suggested version is accepted.
	testutil.Call(t, testHandler.CreateBuildDeployment, start(map[string]string{"version": version(4)})).
		Want(http.StatusCreated)
}

func TestCreateBuildDeploymentChecksRepository(t *testing.T) {
	ws := dbfx.Workspace(t, "Build repos", "build-repos-"+uuid.NewString())
	dbfx.Cleanup(t, "DELETE FROM build_deployments WHERE workspace_id = $1", ws)
	dbfx.Exec(t, `UPDATE workspace SET repos = $1 WHERE id = $2`,
		`[{"url":"https://github.com/acme/app"}]`, ws)
	token := uuid.NewString()
	t.Setenv(buildReportTokenEnv, token)
	start := func(repositoryID string) *http.Request {
		req := newRequest(http.MethodPost, "/api/workspaces/"+ws+"/build-deployments",
			map[string]string{"repository_id": repositoryID})
		req.Header.Set("Authorization", "Bearer "+token)
		return withURLParam(req, "workspaceId", ws)
	}

	// The id the repository endpoints return for this workspace's repository.
	configured := repoactivity.Key(ws + "\x00https://github.com/acme/app")
	var got BuildDeploymentResponse
	testutil.Call(t, testHandler.CreateBuildDeployment, start(configured)).Want(http.StatusCreated).JSON(&got)
	if got.RepositoryID == nil || strings.ReplaceAll(*got.RepositoryID, "-", "") != configured {
		t.Fatalf("repository_id = %v, want %s", got.RepositoryID, configured)
	}

	// Another workspace's repository, or an unknown id, is rejected.
	other := dbfx.Workspace(t, "Build repos other", "build-repos-other-"+uuid.NewString())
	foreign := repoactivity.Key(other + "\x00https://github.com/acme/app")
	for _, id := range []string{foreign, uuid.NewString()} {
		testutil.Call(t, testHandler.CreateBuildDeployment, start(id)).Want(http.StatusBadRequest)
	}
}

func TestListBuildDeploymentsExpiresStaleBuilds(t *testing.T) {
	ws := dbfx.Workspace(t, "Build stale", "build-stale-"+uuid.NewString())
	dbfx.Cleanup(t, "DELETE FROM build_deployments WHERE workspace_id = $1", ws)
	insert := func(seq int, startedAgo string) {
		dbfx.Exec(t, `INSERT INTO build_deployments
    (workspace_id, version, year_offset, month, seq, status, started_at, created_at, updated_at)
VALUES ($1, $2, 0, 1, $3, 'building', now() - $4::interval, now(), now())`,
			ws, deployment.FormatVersion(0, 1, seq), seq, startedAgo)
	}
	// A deploy killed before its finish report, and one still running.
	insert(1, "3 hours")
	insert(2, "5 minutes")

	req := withURLParam(newRequest(http.MethodGet, "/api/workspaces/"+ws+"/build-deployments", nil), "workspaceId", ws)
	var got struct {
		BuildDeployments []BuildDeploymentResponse `json:"build_deployments"`
	}
	testutil.Call(t, testHandler.ListBuildDeployments, req).Want(http.StatusOK).JSON(&got)
	status := map[int]string{}
	for _, row := range got.BuildDeployments {
		status[row.Seq] = row.Status
	}
	if status[1] != buildDeploymentStatusFailed || status[2] != buildDeploymentStatusBuilding {
		t.Fatalf("statuses = %v, want seq 1 failed and seq 2 building", status)
	}
}

func TestListBuildDeploymentsSummarizesDurations(t *testing.T) {
	ws := dbfx.Workspace(t, "Build durations", "build-durations-"+uuid.NewString())
	dbfx.Cleanup(t, "DELETE FROM build_deployments WHERE workspace_id = $1", ws)
	insert := func(seq int, status, elapsed string) {
		dbfx.Exec(t, `INSERT INTO build_deployments
    (workspace_id, version, year_offset, month, seq, status, started_at, finished_at, created_at, updated_at)
VALUES ($1, $2, 0, 1, $3, $4, now() - interval '1 hour',
        now() - interval '1 hour' + $5::interval, now(), now())`,
			ws, deployment.FormatVersion(0, 1, seq), seq, status, elapsed)
	}
	// Real builds: 3 minutes, 10 minutes, 40 minutes. The median must win over
	// the mean (18 minutes), which the 40-minute build drags up.
	insert(1, buildDeploymentStatusSucceeded, "3 minutes")
	insert(2, buildDeploymentStatusSucceeded, "10 minutes")
	insert(3, buildDeploymentStatusSucceeded, "40 minutes")
	// A failed build has no meaningful duration.
	insert(4, buildDeploymentStatusFailed, "90 minutes")
	// A backfilled record whose finish predates its start: negative elapsed is
	// not a measurement and must never reach the figures.
	dbfx.Exec(t, `INSERT INTO build_deployments
    (workspace_id, version, year_offset, month, seq, status, started_at, finished_at, created_at, updated_at)
VALUES ($1, $2, 0, 1, 5, 'succeeded', now() - interval '1 hour',
        now() - interval '46 hours', now(), now())`,
		ws, deployment.FormatVersion(0, 1, 5))

	req := withURLParam(newRequest(http.MethodGet, "/api/workspaces/"+ws+"/build-deployments?limit=1", nil), "workspaceId", ws)
	var got struct {
		BuildDeployments []BuildDeploymentResponse `json:"build_deployments"`
		DurationStats    buildDurationStats        `json:"duration_stats"`
	}
	testutil.Call(t, testHandler.ListBuildDeployments, req).Want(http.StatusOK).JSON(&got)
	// The summary covers every row, not the one row the page lists.
	if len(got.BuildDeployments) != 1 {
		t.Fatalf("listed %d rows, want the 1 the limit asks for", len(got.BuildDeployments))
	}
	stats := got.DurationStats
	if stats.Samples != 3 || stats.Median == nil || *stats.Median != 600 {
		t.Fatalf("stats = %+v, want 3 samples with a 600s median", stats)
	}
	if stats.Fastest == nil || *stats.Fastest != 180 || stats.FastestVersion != deployment.FormatVersion(0, 1, 1) {
		t.Fatalf("fastest = %+v, want 180s from the first build", stats)
	}
	if stats.Slowest == nil || *stats.Slowest != 2400 || stats.SlowestVersion != deployment.FormatVersion(0, 1, 3) {
		t.Fatalf("slowest = %+v, want 2400s from the third build", stats)
	}
}

func TestListBuildDeploymentsFiltersByRepository(t *testing.T) {
	ws := dbfx.Workspace(t, "Build filter", "build-filter-"+uuid.NewString())
	dbfx.Cleanup(t, "DELETE FROM build_deployments WHERE workspace_id = $1", ws)
	repoA := repoactivity.Key(ws + "\x00https://github.com/acme/a")
	repoB := repoactivity.Key(ws + "\x00https://github.com/acme/b")
	insert := func(seq int, repo any) {
		dbfx.Exec(t, `INSERT INTO build_deployments
    (workspace_id, repository_id, version, year_offset, month, seq, status, started_at, created_at, updated_at)
VALUES ($1, $2::uuid, $3, 0, 1, $4, 'succeeded', now(), now(), now())`,
			ws, repo, deployment.FormatVersion(0, 1, seq), seq)
	}
	insert(1, repoA)
	insert(2, repoB)
	insert(3, nil)

	list := func(query string) []int {
		req := withURLParam(newRequest(http.MethodGet, "/api/workspaces/"+ws+"/build-deployments"+query, nil), "workspaceId", ws)
		var got struct {
			BuildDeployments []BuildDeploymentResponse `json:"build_deployments"`
		}
		testutil.Call(t, testHandler.ListBuildDeployments, req).Want(http.StatusOK).JSON(&got)
		seqs := []int{}
		for _, row := range got.BuildDeployments {
			seqs = append(seqs, row.Seq)
		}
		sort.Ints(seqs)
		return seqs
	}
	if got := list(""); len(got) != 3 {
		t.Fatalf("unfiltered list = %v, want all three builds", got)
	}
	if got := list("?repository_id=" + repoB); len(got) != 1 || got[0] != 2 {
		t.Fatalf("repository B list = %v, want [2]", got)
	}
	req := withURLParam(newRequest(http.MethodGet, "/api/workspaces/"+ws+"/build-deployments?repository_id=nope", nil), "workspaceId", ws)
	testutil.Call(t, testHandler.ListBuildDeployments, req).Want(http.StatusBadRequest)
}

// The live build is reported on its own, however many newer records that never
// went live push it out of the listed rows.
func TestListBuildDeploymentsReportsCurrentBuild(t *testing.T) {
	ws := dbfx.Workspace(t, "Build current", "build-current-"+uuid.NewString())
	dbfx.Cleanup(t, "DELETE FROM build_deployments WHERE workspace_id = $1", ws)
	repo, otherRepo := uuid.NewString(), uuid.NewString()
	insert := func(seq int, status, repository string, deployed bool) {
		dbfx.Exec(t, `INSERT INTO build_deployments
    (workspace_id, repository_id, version, year_offset, month, seq, status, started_at, deployed_at, created_at, updated_at)
VALUES ($1, $2, $3, 0, 1, $4, $5, now() - interval '1 day' + make_interval(mins => $4),
        CASE WHEN $6 THEN now() END, now(), now())`,
			ws, repository, deployment.FormatVersion(0, 1, seq), seq, status, deployed)
	}
	type listing struct {
		BuildDeployments []BuildDeploymentResponse `json:"build_deployments"`
		CurrentBuild     *BuildDeploymentResponse  `json:"current_build"`
	}
	list := func(query string) listing {
		t.Helper()
		req := withURLParam(newRequest(http.MethodGet, "/api/workspaces/"+ws+"/build-deployments"+query, nil), "workspaceId", ws)
		var got listing
		testutil.Call(t, testHandler.ListBuildDeployments, req).Want(http.StatusOK).JSON(&got)
		return got
	}
	if got := list(""); got.CurrentBuild != nil {
		t.Fatalf("current with no builds = %+v, want null", got.CurrentBuild)
	}

	insert(1, buildDeploymentStatusSucceeded, otherRepo, true)
	insert(2, buildDeploymentStatusSucceeded, repo, true)
	insert(3, buildDeploymentStatusSucceeded, repo, false)
	for seq := 4; seq < 4+buildDeploymentsDefaultLimit; seq++ {
		insert(seq, buildDeploymentStatusSuperseded, repo, false)
	}
	got := list("")
	if len(got.BuildDeployments) != buildDeploymentsDefaultLimit {
		t.Fatalf("listed %d rows, want %d", len(got.BuildDeployments), buildDeploymentsDefaultLimit)
	}
	if got.CurrentBuild == nil || got.CurrentBuild.Seq != 2 {
		t.Fatalf("current = %+v, want the deployed build 2", got.CurrentBuild)
	}
	if got = list("?repository_id=" + otherRepo); got.CurrentBuild == nil || got.CurrentBuild.Seq != 1 {
		t.Fatalf("current of the other repository = %+v, want build 1", got.CurrentBuild)
	}
}

func TestQueueBuildDeploymentDeduplicatesAndThrottlesExpress(t *testing.T) {
	ws := dbfx.Workspace(t, "Build queue", "build-queue-"+uuid.NewString())
	dbfx.Cleanup(t, "DELETE FROM build_deployments WHERE workspace_id = $1", ws)
	token := uuid.NewString()
	t.Setenv(buildReportTokenEnv, token)
	queue := func(body map[string]any) *http.Request {
		req := newRequest(http.MethodPost, "/api/workspaces/"+ws+"/build-deployments/queue", body)
		req.Header.Set("Authorization", "Bearer "+token)
		return withURLParam(req, "workspaceId", ws)
	}

	// A fresh commit queues: the record exists with status queued and a
	// version allocated up front, so the board can show the wait.
	var first queueBuildDeploymentResponse
	testutil.Call(t, testHandler.QueueBuildDeployment, queue(map[string]any{
		"commit_sha": "cafe01", "commit_author": "Ada",
	})).Want(http.StatusOK).JSON(&first)
	if first.Deduplicated || first.ID == "" || first.Version == "" {
		t.Fatalf("queue response = %+v, want a fresh record with a version", first)
	}
	var status string
	dbfx.QueryRow(t, `SELECT status FROM build_deployments WHERE id = $1`, first.ID).Scan(&status)
	if status != buildDeploymentStatusQueued {
		t.Fatalf("queued row status = %q, want queued", status)
	}

	// The same commit with only a queued record queues again: dedup covers
	// builds that started or finished, and the second record supersedes at
	// its turn.
	var second queueBuildDeploymentResponse
	testutil.Call(t, testHandler.QueueBuildDeployment, queue(map[string]any{
		"commit_sha": "cafe01", "commit_author": "Ada",
	})).Want(http.StatusOK).JSON(&second)
	if second.Deduplicated || second.ID == first.ID {
		t.Fatalf("queued duplicate = %+v, want a second record", second)
	}

	// Once the build succeeded, the same commit is deduplicated to the
	// existing record and no new row appears.
	dbfx.Exec(t, `UPDATE build_deployments SET status = 'succeeded', finished_at = now(),
deployed_at = now() WHERE id = $1`, first.ID)
	var dup queueBuildDeploymentResponse
	testutil.Call(t, testHandler.QueueBuildDeployment, queue(map[string]any{
		"commit_sha": "cafe01", "commit_author": "Ada",
	})).Want(http.StatusOK).JSON(&dup)
	if !dup.Deduplicated || dup.ID != first.ID {
		t.Fatalf("dedup response = %+v, want the existing record %s", dup, first.ID)
	}
	if count := dbfx.Count(t, `SELECT count(*) FROM build_deployments WHERE workspace_id = $1`, ws); count != 2 {
		t.Fatalf("row count = %d, want 2 after the dedup", count)
	}

	// Express rides are throttled per commit author: the first passes, the
	// second inside the window is downgraded to a normal queued build, and a
	// different author is not affected.
	var express1, express2, otherAuthor queueBuildDeploymentResponse
	testutil.Call(t, testHandler.QueueBuildDeployment, queue(map[string]any{
		"commit_sha": "cafe02", "commit_author": "Ada", "is_express": true,
	})).Want(http.StatusOK).JSON(&express1)
	if express1.ExpressDowngraded {
		t.Fatalf("first express = %+v, want a full ride", express1)
	}
	testutil.Call(t, testHandler.QueueBuildDeployment, queue(map[string]any{
		"commit_sha": "cafe03", "commit_author": "Ada", "is_express": true,
	})).Want(http.StatusOK).JSON(&express2)
	if !express2.ExpressDowngraded {
		t.Fatalf("second express = %+v, want it downgraded", express2)
	}
	var downgraded, stillExpress bool
	dbfx.QueryRow(t, `SELECT is_express, express_downgraded FROM build_deployments WHERE id = $1`,
		express2.ID).Scan(&stillExpress, &downgraded)
	if !stillExpress || !downgraded {
		t.Fatalf("downgraded row = (%t, %t), want express flagged and downgraded", stillExpress, downgraded)
	}
	testutil.Call(t, testHandler.QueueBuildDeployment, queue(map[string]any{
		"commit_sha": "cafe04", "commit_author": "Grace", "is_express": true,
	})).Want(http.StatusOK).JSON(&otherAuthor)
	if otherAuthor.ExpressDowngraded {
		t.Fatalf("another author's express = %+v, want a full ride", otherAuthor)
	}
}

func TestStartQueuedBuildDeployment(t *testing.T) {
	ws := dbfx.Workspace(t, "Build start", "build-start-"+uuid.NewString())
	dbfx.Cleanup(t, "DELETE FROM build_deployments WHERE workspace_id = $1", ws)
	token := uuid.NewString()
	t.Setenv(buildReportTokenEnv, token)
	start := func(queuedID string) *http.Request {
		req := newRequest(http.MethodPost, "/api/workspaces/"+ws+"/build-deployments", map[string]any{
			"queued_id":          queuedID,
			"batch_head_sha":     "batchhead1",
			"batch_commit_count": 3,
			"image":              "ghcr.io/acme/app:v0.12.9",
		})
		req.Header.Set("Authorization", "Bearer "+token)
		return withURLParam(req, "workspaceId", ws)
	}
	queue := func(body map[string]any) *http.Request {
		req := newRequest(http.MethodPost, "/api/workspaces/"+ws+"/build-deployments/queue", body)
		req.Header.Set("Authorization", "Bearer "+token)
		return withURLParam(req, "workspaceId", ws)
	}
	var queued queueBuildDeploymentResponse
	testutil.Call(t, testHandler.QueueBuildDeployment, queue(map[string]any{"commit_sha": "cafe01"})).
		Want(http.StatusOK).JSON(&queued)

	// The queued record moves to building with what the bus builds.
	var started BuildDeploymentResponse
	testutil.Call(t, testHandler.CreateBuildDeployment, start(queued.ID)).Want(http.StatusOK).JSON(&started)
	if started.ID != queued.ID || started.Status != buildDeploymentStatusBuilding ||
		started.BatchHeadSHA != "batchhead1" || started.BatchCommitCount != 3 {
		t.Fatalf("started = %+v, want the queued record building the batch", started)
	}
	var image string
	dbfx.QueryRow(t, `SELECT image FROM build_deployments WHERE id = $1`, queued.ID).Scan(&image)
	if image != "ghcr.io/acme/app:v0.12.9" {
		t.Fatalf("image = %q, want the start report to fill it in", image)
	}

	// A retried start of the same record answers with the row it moved.
	var retried BuildDeploymentResponse
	testutil.Call(t, testHandler.CreateBuildDeployment, start(queued.ID)).Want(http.StatusOK).JSON(&retried)
	if retried.ID != queued.ID || retried.Status != buildDeploymentStatusBuilding {
		t.Fatalf("retried start = %+v, want the building record", retried)
	}

	// A record that never queued is not startable.
	testutil.Call(t, testHandler.CreateBuildDeployment, start(uuid.NewString())).Want(http.StatusConflict)
}

func TestFinishBuildDeploymentSuperseded(t *testing.T) {
	ws := dbfx.Workspace(t, "Build supersede", "build-supersede-"+uuid.NewString())
	dbfx.Cleanup(t, "DELETE FROM build_deployments WHERE workspace_id = $1", ws)
	token := uuid.NewString()
	t.Setenv(buildReportTokenEnv, token)
	finish := func(id string, body map[string]any) *http.Request {
		req := newRequest(http.MethodPost, "/api/workspaces/"+ws+"/build-deployments/"+id+"/finish", body)
		req.Header.Set("Authorization", "Bearer "+token)
		rctx := chi.NewRouteContext()
		rctx.URLParams.Add("workspaceId", ws)
		rctx.URLParams.Add("id", id)
		return req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))
	}
	queue := func(body map[string]any) *http.Request {
		req := newRequest(http.MethodPost, "/api/workspaces/"+ws+"/build-deployments/queue", body)
		req.Header.Set("Authorization", "Bearer "+token)
		return withURLParam(req, "workspaceId", ws)
	}
	var carried, superseded queueBuildDeploymentResponse
	testutil.Call(t, testHandler.QueueBuildDeployment, queue(map[string]any{"commit_sha": "cafe01"})).
		Want(http.StatusOK).JSON(&carried)
	testutil.Call(t, testHandler.QueueBuildDeployment, queue(map[string]any{"commit_sha": "cafe02"})).
		Want(http.StatusOK).JSON(&superseded)

	// A queued build whose commit a later bus carried is marked superseded,
	// pointing at the build that carried it.
	var done BuildDeploymentResponse
	testutil.Call(t, testHandler.FinishBuildDeployment, finish(superseded.ID, map[string]any{
		"status":        buildDeploymentStatusSuperseded,
		"superseded_by": carried.ID,
	})).Want(http.StatusOK).JSON(&done)
	if done.Status != buildDeploymentStatusSuperseded || done.SupersededBy == nil || *done.SupersededBy != carried.ID {
		t.Fatalf("superseded = %+v, want superseded_by %s", done, carried.ID)
	}

	// A succeeded/failed finish never carries superseded_by...
	testutil.Call(t, testHandler.FinishBuildDeployment, finish(carried.ID, map[string]any{
		"status":        buildDeploymentStatusSucceeded,
		"superseded_by": superseded.ID,
	})).Want(http.StatusBadRequest)
	// ...and superseded_by must name a build of the same workspace.
	testutil.Call(t, testHandler.FinishBuildDeployment, finish(carried.ID, map[string]any{
		"status":        buildDeploymentStatusSuperseded,
		"superseded_by": uuid.NewString(),
	})).Want(http.StatusBadRequest)

	// A deploy that stops while it waits settles its queued record as failed;
	// a build that never started cannot succeed.
	var stopped queueBuildDeploymentResponse
	testutil.Call(t, testHandler.QueueBuildDeployment, queue(map[string]any{"commit_sha": "cafe03"})).
		Want(http.StatusOK).JSON(&stopped)
	testutil.Call(t, testHandler.FinishBuildDeployment, finish(stopped.ID, map[string]any{
		"status": buildDeploymentStatusSucceeded,
	})).Want(http.StatusConflict)
	testutil.Call(t, testHandler.FinishBuildDeployment, finish(stopped.ID, map[string]any{
		"status": buildDeploymentStatusFailed,
	})).Want(http.StatusOK).JSON(&done)
	if done.Status != buildDeploymentStatusFailed || done.FinishedAt == nil {
		t.Fatalf("stopped = %+v, want it failed with a finish time", done)
	}

	// The carrying bus starts and then finishes normally.
	startReq := newRequest(http.MethodPost, "/api/workspaces/"+ws+"/build-deployments",
		map[string]any{"queued_id": carried.ID})
	startReq.Header.Set("Authorization", "Bearer "+token)
	testutil.Call(t, testHandler.CreateBuildDeployment, withURLParam(startReq, "workspaceId", ws)).
		Want(http.StatusOK)
	testutil.Call(t, testHandler.FinishBuildDeployment, finish(carried.ID, map[string]any{
		"status": buildDeploymentStatusSucceeded,
	})).Want(http.StatusOK)
}

func TestStartBuildDeploymentBatchCommits(t *testing.T) {
	ws := dbfx.Workspace(t, "Build batch commits", "build-batch-commits-"+uuid.NewString())
	dbfx.Cleanup(t, "DELETE FROM build_deployments WHERE workspace_id = $1", ws)
	token := uuid.NewString()
	t.Setenv(buildReportTokenEnv, token)
	start := func(id string, body map[string]any) *http.Request {
		body["queued_id"] = id
		req := newRequest(http.MethodPost, "/api/workspaces/"+ws+"/build-deployments", body)
		req.Header.Set("Authorization", "Bearer "+token)
		return withURLParam(req, "workspaceId", ws)
	}
	queue := func(body map[string]any) *http.Request {
		req := newRequest(http.MethodPost, "/api/workspaces/"+ws+"/build-deployments/queue", body)
		req.Header.Set("Authorization", "Bearer "+token)
		return withURLParam(req, "workspaceId", ws)
	}

	var queued queueBuildDeploymentResponse
	testutil.Call(t, testHandler.QueueBuildDeployment, queue(map[string]any{"commit_sha": "cafe05"})).
		Want(http.StatusOK).JSON(&queued)

	// The start report stores the commit list the bus carries and returns it.
	commits := []map[string]string{
		{"sha": "aaabbb111", "author": "Ada", "subject": "fix one"},
		{"sha": "cccddd222", "author": "Lin", "subject": "fix two"},
	}
	var started BuildDeploymentResponse
	testutil.Call(t, testHandler.CreateBuildDeployment, start(queued.ID, map[string]any{
		"batch_head_sha":     "batchhead2",
		"batch_commit_count": 3,
		"batch_commits":      commits,
	})).Want(http.StatusOK).JSON(&started)
	var stored []byte
	dbfx.QueryRow(t, `SELECT batch_commits FROM build_deployments WHERE id = $1`, queued.ID).Scan(&stored)
	var parsed []map[string]string
	if err := json.Unmarshal(stored, &parsed); err != nil {
		t.Fatalf("stored batch_commits = %s: %v", stored, err)
	}
	if len(parsed) != 2 || parsed[0]["sha"] != "aaabbb111" {
		t.Fatalf("stored batch_commits = %s, want the reported list", stored)
	}
	if started.BatchCommits == nil {
		t.Fatalf("response = %+v, want batch_commits", started)
	}

	// A commit list that is not an array of {sha, author, subject} is refused.
	var second queueBuildDeploymentResponse
	testutil.Call(t, testHandler.QueueBuildDeployment, queue(map[string]any{"commit_sha": "cafe06"})).
		Want(http.StatusOK).JSON(&second)
	testutil.Call(t, testHandler.CreateBuildDeployment, start(second.ID, map[string]any{
		"batch_commits": "not-an-array",
	})).Want(http.StatusBadRequest)
	testutil.Call(t, testHandler.CreateBuildDeployment, start(second.ID, map[string]any{
		"batch_commits": []map[string]string{{"author": "no sha"}},
	})).Want(http.StatusBadRequest)
}

func TestFinishBuildDeploymentFailureReason(t *testing.T) {
	ws := dbfx.Workspace(t, "Build failure reason", "build-fail-reason-"+uuid.NewString())
	dbfx.Cleanup(t, "DELETE FROM build_deployments WHERE workspace_id = $1", ws)
	token := uuid.NewString()
	t.Setenv(buildReportTokenEnv, token)
	start := func(id string) *http.Request {
		req := newRequest(http.MethodPost, "/api/workspaces/"+ws+"/build-deployments",
			map[string]any{"queued_id": id})
		req.Header.Set("Authorization", "Bearer "+token)
		return withURLParam(req, "workspaceId", ws)
	}
	finish := func(id string, body map[string]any) *http.Request {
		req := newRequest(http.MethodPost, "/api/workspaces/"+ws+"/build-deployments/"+id+"/finish", body)
		req.Header.Set("Authorization", "Bearer "+token)
		rctx := chi.NewRouteContext()
		rctx.URLParams.Add("workspaceId", ws)
		rctx.URLParams.Add("id", id)
		return req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, rctx))
	}
	queue := func(body map[string]any) *http.Request {
		req := newRequest(http.MethodPost, "/api/workspaces/"+ws+"/build-deployments/queue", body)
		req.Header.Set("Authorization", "Bearer "+token)
		return withURLParam(req, "workspaceId", ws)
	}
	var queued queueBuildDeploymentResponse
	testutil.Call(t, testHandler.QueueBuildDeployment, queue(map[string]any{"commit_sha": "cafe03"})).
		Want(http.StatusOK).JSON(&queued)
	testutil.Call(t, testHandler.CreateBuildDeployment, start(queued.ID)).Want(http.StatusOK)

	// A stalled build is failed with the watchdog's reason attached.
	var done BuildDeploymentResponse
	testutil.Call(t, testHandler.FinishBuildDeployment, finish(queued.ID, map[string]any{
		"status":         buildDeploymentStatusFailed,
		"failure_reason": "build_stalled",
	})).Want(http.StatusOK).JSON(&done)
	if done.Status != buildDeploymentStatusFailed || done.FailureReason == nil ||
		*done.FailureReason != "build_stalled" {
		t.Fatalf("failed = %+v, want failure_reason build_stalled", done)
	}

	// A failure reason only describes a failed build: a fresh record finishing
	// as succeeded with one attached is rejected.
	var second queueBuildDeploymentResponse
	testutil.Call(t, testHandler.QueueBuildDeployment, queue(map[string]any{"commit_sha": "cafe04"})).
		Want(http.StatusOK).JSON(&second)
	testutil.Call(t, testHandler.CreateBuildDeployment, start(second.ID)).Want(http.StatusOK)
	testutil.Call(t, testHandler.FinishBuildDeployment, finish(second.ID, map[string]any{
		"status":         buildDeploymentStatusSucceeded,
		"failure_reason": "build_stalled",
	})).Want(http.StatusBadRequest)
}

func TestLatestBuildDeployment(t *testing.T) {
	ws := dbfx.Workspace(t, "Build latest", "build-latest-"+uuid.NewString())
	dbfx.Cleanup(t, "DELETE FROM build_deployments WHERE workspace_id = $1", ws)
	token := uuid.NewString()
	t.Setenv(buildReportTokenEnv, token)
	latest := func() *http.Request {
		req := newRequest(http.MethodGet, "/api/workspaces/"+ws+"/build-deployments/latest", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		return withURLParam(req, "workspaceId", ws)
	}
	var none struct {
		BuildDeployment *BuildDeploymentResponse `json:"build_deployment"`
	}
	testutil.Call(t, testHandler.LatestBuildDeployment, latest()).Want(http.StatusOK).JSON(&none)
	if none.BuildDeployment != nil {
		t.Fatalf("latest with no builds = %+v, want null", none.BuildDeployment)
	}

	insert := func(seq int, status string, batchHead string) {
		dbfx.Exec(t, `INSERT INTO build_deployments
    (workspace_id, version, year_offset, month, seq, status, batch_head_sha, started_at, created_at, updated_at)
VALUES ($1, $2, 0, 1, $3, $4, $5, now() - $6::interval, now(), now())`,
			ws, deployment.FormatVersion(0, 1, seq), seq, status, batchHead, "1 hour")
	}
	// A failed bus never carried anything; the newest usable build wins.
	insert(1, buildDeploymentStatusSucceeded, "head1")
	insert(2, buildDeploymentStatusFailed, "head2")
	insert(3, buildDeploymentStatusQueued, "head3")
	var got struct {
		BuildDeployment *BuildDeploymentResponse `json:"build_deployment"`
	}
	testutil.Call(t, testHandler.LatestBuildDeployment, latest()).Want(http.StatusOK).JSON(&got)
	if got.BuildDeployment == nil || got.BuildDeployment.Seq != 1 || got.BuildDeployment.BatchHeadSHA != "head1" {
		t.Fatalf("latest = %+v, want the succeeded build", got.BuildDeployment)
	}
}

// A deploy killed before its finish report leaves a 'building' row behind. It
// must neither block its own commit nor stand for a build that carries others.
func TestStaleBuildingRowDoesNotCountAsRunning(t *testing.T) {
	ws := dbfx.Workspace(t, "Build dead", "build-dead-"+uuid.NewString())
	dbfx.Cleanup(t, "DELETE FROM build_deployments WHERE workspace_id = $1", ws)
	token := uuid.NewString()
	t.Setenv(buildReportTokenEnv, token)
	insert := func(seq int, status, sha, startedAgo string) string {
		var id string
		dbfx.QueryRow(t, `INSERT INTO build_deployments
    (workspace_id, version, year_offset, month, seq, status, commit_sha, batch_head_sha, started_at, created_at, updated_at)
VALUES ($1, $2, 0, 1, $3, $4, $5, $5, now() - $6::interval, now(), now()) RETURNING id`,
			ws, deployment.FormatVersion(0, 1, seq), seq, status, sha, startedAgo).Scan(&id)
		return id
	}
	queue := func(sha string) queueBuildDeploymentResponse {
		t.Helper()
		req := newRequest(http.MethodPost, "/api/workspaces/"+ws+"/build-deployments/queue", map[string]any{"commit_sha": sha})
		req.Header.Set("Authorization", "Bearer "+token)
		var got queueBuildDeploymentResponse
		testutil.Call(t, testHandler.QueueBuildDeployment, withURLParam(req, "workspaceId", ws)).
			Want(http.StatusOK).JSON(&got)
		return got
	}
	latest := func() string {
		t.Helper()
		req := newRequest(http.MethodGet, "/api/workspaces/"+ws+"/build-deployments/latest", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		var got struct {
			BuildDeployment *BuildDeploymentResponse `json:"build_deployment"`
		}
		testutil.Call(t, testHandler.LatestBuildDeployment, withURLParam(req, "workspaceId", ws)).
			Want(http.StatusOK).JSON(&got)
		if got.BuildDeployment == nil {
			return ""
		}
		return got.BuildDeployment.ID
	}

	live := insert(1, buildDeploymentStatusSucceeded, "cafe01", "5 hours")
	insert(2, buildDeploymentStatusBuilding, "cafe02", "3 hours")
	got := queue("cafe02")
	if got.Deduplicated {
		t.Fatalf("queue = %+v, want the commit of a dead build queued again", got)
	}
	if got.LatestID != live || got.LatestStatus != buildDeploymentStatusSucceeded {
		t.Fatalf("latest at queue time = %s %s, want the succeeded build %s", got.LatestID, got.LatestStatus, live)
	}
	if id := latest(); id != live {
		t.Fatalf("latest = %s, want the succeeded build %s", id, live)
	}

	// A build inside the limit still counts, and says that it is not done.
	running := insert(3, buildDeploymentStatusBuilding, "cafe03", "5 minutes")
	got = queue("cafe03")
	if !got.Deduplicated || got.ID != running || got.LatestStatus != buildDeploymentStatusBuilding {
		t.Fatalf("queue = %+v, want it deduplicated to the running build %s", got, running)
	}
	if id := latest(); id != running {
		t.Fatalf("latest = %s, want the running build %s", id, running)
	}
	// A succeeded build has no age limit.
	if got = queue("cafe01"); !got.Deduplicated || got.ID != live {
		t.Fatalf("queue = %+v, want it deduplicated to the live build %s", got, live)
	}
}

func TestListBuildDeploymentsExpiresStaleQueued(t *testing.T) {
	ws := dbfx.Workspace(t, "Build stale queue", "build-stale-queue-"+uuid.NewString())
	dbfx.Cleanup(t, "DELETE FROM build_deployments WHERE workspace_id = $1", ws)
	insert := func(seq int, status, queuedAgo string) {
		dbfx.Exec(t, `INSERT INTO build_deployments
    (workspace_id, version, year_offset, month, seq, status, queued_at, started_at, created_at, updated_at)
VALUES ($1, $2, 0, 1, $3, $4, now() - $5::interval, now() - $5::interval, now(), now())`,
			ws, deployment.FormatVersion(0, 1, seq), seq, status, queuedAgo)
	}
	// A deploy killed while it waited for the lock, and one still waiting.
	insert(1, buildDeploymentStatusQueued, "3 hours")
	insert(2, buildDeploymentStatusQueued, "5 minutes")

	req := withURLParam(newRequest(http.MethodGet, "/api/workspaces/"+ws+"/build-deployments", nil), "workspaceId", ws)
	var got struct {
		BuildDeployments []BuildDeploymentResponse `json:"build_deployments"`
	}
	testutil.Call(t, testHandler.ListBuildDeployments, req).Want(http.StatusOK).JSON(&got)
	status := map[int]string{}
	for _, row := range got.BuildDeployments {
		status[row.Seq] = row.Status
	}
	if status[1] != buildDeploymentStatusFailed || status[2] != buildDeploymentStatusQueued {
		t.Fatalf("statuses = %v, want seq 1 failed and seq 2 queued", status)
	}
}

func TestBuildDurationStatsExcludeBusStatesAndCountExpress(t *testing.T) {
	ws := dbfx.Workspace(t, "Build bus stats", "build-bus-stats-"+uuid.NewString())
	dbfx.Cleanup(t, "DELETE FROM build_deployments WHERE workspace_id = $1", ws)
	insert := func(seq int, status string, elapsed string, express bool) {
		dbfx.Exec(t, `INSERT INTO build_deployments
    (workspace_id, version, year_offset, month, seq, status, started_at, finished_at,
     is_express, created_at, updated_at)
VALUES ($1, $2, 0, 1, $3, $4, now() - interval '1 hour',
        now() - interval '1 hour' + $5::interval, $6, now(), now())`,
			ws, deployment.FormatVersion(0, 1, seq), seq, status, elapsed, express)
	}
	insert(1, buildDeploymentStatusSucceeded, "3 minutes", true)
	insert(2, buildDeploymentStatusSucceeded, "10 minutes", false)
	// A queued and a superseded record are not builds and have no duration.
	insert(3, buildDeploymentStatusQueued, "90 minutes", false)
	insert(4, buildDeploymentStatusSuperseded, "90 minutes", false)

	req := withURLParam(newRequest(http.MethodGet, "/api/workspaces/"+ws+"/build-deployments", nil), "workspaceId", ws)
	var got struct {
		DurationStats buildDurationStats `json:"duration_stats"`
	}
	testutil.Call(t, testHandler.ListBuildDeployments, req).Want(http.StatusOK).JSON(&got)
	stats := got.DurationStats
	if stats.Samples != 2 || stats.Median == nil || *stats.Median != 390 {
		t.Fatalf("stats = %+v, want 2 samples with a 390s median", stats)
	}
	if stats.ExpressCount != 1 {
		t.Fatalf("express count = %d, want 1", stats.ExpressCount)
	}
}
