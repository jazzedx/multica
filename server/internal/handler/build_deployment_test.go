package handler

import (
	"net/http"
	"sort"
	"strings"
	"testing"
	"time"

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
