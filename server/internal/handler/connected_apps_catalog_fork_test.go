package handler

import (
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/multica-ai/multica/server/internal/integrations/composio"
)

// The apps Multica serves itself stay in the catalog when the app backend
// does not answer, and the response says the rest is missing.
func TestAppCatalogWithoutTheBackend(t *testing.T) {
	sites := func(t *testing.T) *appsFixture { return newSiteAppsFixture(t, nil) }
	plain := func(t *testing.T) *appsFixture { return newAppsFixture(t) }
	backend := func(err error) *composio.Service {
		svc, serr := composio.NewService(&appsFakeSDK{composioFakeSDK: composioFakeSDK{listAuthErr: err}}, testHandler.Queries, composio.Config{
			StateSecret: []byte("apps-test-secret"), CallbackBaseURL: "https://multica.ai", FrontendBaseURL: "https://multica.ai",
		})
		if serr != nil {
			t.Fatal(serr)
		}
		return svc
	}
	down := errors.New("backend down")
	for _, tc := range []struct {
		name            string
		fixture         func(*testing.T) *appsFixture
		err             error
		status          int
		partial, native bool
	}{
		{"up", sites, nil, http.StatusOK, false, true},
		{"down with site apps", sites, down, http.StatusOK, true, true},
		{"down with nothing else to list", plain, down, http.StatusBadGateway, false, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := tc.fixture(t)
			f.h.Composio = backend(tc.err)
			w := httptest.NewRecorder()
			f.h.ListAppCatalog(w, appsReqAs(t, testUserID, http.MethodGet, "/api/apps/catalog", nil))
			var got struct {
				Partial bool              `json:"partial"`
				Apps    []AppCatalogEntry `json:"apps"`
			}
			if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil || w.Code != tc.status || got.Partial != tc.partial {
				t.Fatalf("catalog: %d partial=%v %s", w.Code, got.Partial, w.Body.String())
			}
			native := false
			for _, app := range got.Apps {
				native = native || app.Slug == "sonarqube"
			}
			if native != tc.native {
				t.Errorf("site app listed = %v, want %v", native, tc.native)
			}
		})
	}
}
