package handler

import (
	"net/http"
	"testing"
	"time"

	"github.com/google/uuid"

	"github.com/multica-ai/multica/server/internal/deployment"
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
