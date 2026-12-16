package handler

import (
	"net/http"
	"testing"

	"github.com/multica-ai/multica/server/internal/featureflags"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/pkg/featureflag"
)

func withExperienceFeedbackV1(t *testing.T) {
	t.Helper()
	flags := featureflag.NewStaticProvider()
	flags.Set(featureflags.ExperienceFeedbackV1, featureflag.Rule{Default: true})
	prev := testHandler.FeatureFlags
	testHandler.FeatureFlags = featureflag.NewService(flags)
	t.Cleanup(func() { testHandler.FeatureFlags = prev })
}

func TestExperienceFeedbackDisabledWithoutFlag(t *testing.T) {
	prev := testHandler.FeatureFlags
	testHandler.FeatureFlags = featureflag.NewService(featureflag.NewStaticProvider())
	t.Cleanup(func() { testHandler.FeatureFlags = prev })

	req := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback", nil), testUserID),
		"id", testWorkspaceID,
	)
	testutil.Call(t, testHandler.ListExperienceFeedback, req).Want(http.StatusNotFound)
}

func TestCreateAndListExperienceFeedback(t *testing.T) {
	withExperienceFeedbackV1(t)

	createReq := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback", map[string]any{
			"type_key":  "problem",
			"title":     "Keyboard shortcut misfire",
			"body":      "Details in thread",
			"scene_key": "boards.task",
		}), testUserID),
		"id", testWorkspaceID,
	)
	var created ExperienceFeedbackListItem
	testutil.Call(t, testHandler.CreateExperienceFeedbackItem, createReq).Want(http.StatusCreated).JSON(&created)
	if created.DisplayID == "" || created.Status != "pending" {
		t.Fatalf("create response = %+v, want pending with display_id", created)
	}

	listReq := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback", nil), testUserID),
		"id", testWorkspaceID,
	)
	var list struct {
		Items []ExperienceFeedbackListItem `json:"items"`
		Total int64                        `json:"total"`
	}
	testutil.Call(t, testHandler.ListExperienceFeedback, listReq).Want(http.StatusOK).JSON(&list)
	if list.Total < 1 {
		t.Fatalf("total = %d, want at least 1", list.Total)
	}
}

func TestExperienceFeedbackDetailAndTransition(t *testing.T) {
	withExperienceFeedbackV1(t)

	createReq := withURLParams(
		asUser(newRequest(http.MethodPost, "/api/workspaces/"+testWorkspaceID+"/experience-feedback", map[string]any{
			"type_key":  "problem",
			"title":     "Detail flow",
			"body":      "body",
			"scene_key": "boards.task",
		}), testUserID),
		"id", testWorkspaceID,
	)
	var created ExperienceFeedbackListItem
	testutil.Call(t, testHandler.CreateExperienceFeedbackItem, createReq).Want(http.StatusCreated).JSON(&created)

	detailReq := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/"+created.DisplayID, nil), testUserID),
		"id", testWorkspaceID, "ref", created.DisplayID,
	)
	var detail ExperienceFeedbackDetailResponse
	testutil.Call(t, testHandler.GetExperienceFeedbackDetail, detailReq).Want(http.StatusOK).JSON(&detail)
	if detail.Body == "" || len(detail.Events) == 0 {
		t.Fatalf("detail = %+v", detail)
	}
}

func TestExperienceFeedbackSummary(t *testing.T) {
	withExperienceFeedbackV1(t)

	req := withURLParams(
		asUser(newRequest(http.MethodGet, "/api/workspaces/"+testWorkspaceID+"/experience-feedback/summary", nil), testUserID),
		"id", testWorkspaceID,
	)
	var summary ExperienceFeedbackSummaryResponse
	testutil.Call(t, testHandler.GetExperienceFeedbackSummary, req).Want(http.StatusOK).JSON(&summary)
	if summary.All < 0 {
		t.Fatalf("summary.all = %d", summary.All)
	}
}