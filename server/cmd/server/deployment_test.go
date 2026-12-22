package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"github.com/go-chi/chi/v5"
)

func TestDeploymentEnvDefaultsRespectTheOperator(t *testing.T) {
	t.Setenv("DO_NOT_TRACK", "")
	t.Setenv("ANALYTICS_DISABLED", "false")
	t.Setenv("ALLOW_PRIVATE_CLI_CALLBACK", "")

	applyDeploymentEnvDefaults()

	if got := os.Getenv("DO_NOT_TRACK"); got != "1" {
		t.Errorf("DO_NOT_TRACK = %q, want the default 1", got)
	}
	if got := os.Getenv("ANALYTICS_DISABLED"); got != "false" {
		t.Errorf("ANALYTICS_DISABLED = %q, want the operator's false", got)
	}
	if got := os.Getenv("ALLOW_PRIVATE_CLI_CALLBACK"); got != "true" {
		t.Errorf("ALLOW_PRIVATE_CLI_CALLBACK = %q, want the default true", got)
	}

	t.Setenv("ALLOW_PRIVATE_CLI_CALLBACK", "false")
	applyDeploymentEnvDefaults()
	if got := os.Getenv("ALLOW_PRIVATE_CLI_CALLBACK"); got != "false" {
		t.Errorf("ALLOW_PRIVATE_CLI_CALLBACK = %q, want the operator's false", got)
	}
}

func TestCloseDeploymentRoutes(t *testing.T) {
	ok := func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) }
	r := chi.NewRouter()
	r.Post("/api/contact-sales", ok)
	r.Post("/api/slack/binding/redeem", ok)
	r.Route("/api/cloud-billing", func(r chi.Router) {
		r.Get("/balance", ok)
	})
	r.Route("/api/workspaces/{id}", func(r chi.Router) {
		r.Get("/", ok)
		r.Group(func(r chi.Router) {
			r.Get("/lark/installations", ok)
			r.Get("/telegram/installations", ok)
			r.Put("/qoder", ok)
		})
	})
	r.Get("/api/skills/{name}", ok)
	r.Route("/api/apps", func(r chi.Router) {
		r.Get("/dingtalk/info", ok)
		r.Post("/dingtalk/auth/begin", ok)
		r.Get("/lark/domains", ok)
	})
	r.Route("/api/workspaces/{id}", func(r chi.Router) {
		r.Get("/dingtalk/installations", ok)
	})
	r.Post("/api/me/star-prompt/claim", ok)
	r.Post("/api/daemon/runtimes/{runtimeId}/github-star/{requestId}/complete", ok)
	handler := closeDeploymentRoutes(r)

	for _, tc := range []struct {
		method, path string
		want         int
	}{
		{http.MethodPost, "/api/contact-sales", http.StatusNotFound},
		{http.MethodPost, "/api/slack/binding/redeem", http.StatusNotFound},
		{http.MethodGet, "/api/cloud-billing/balance", http.StatusNotFound},
		{http.MethodGet, "/api/workspaces/w1/telegram/installations", http.StatusNotFound},
		{http.MethodPut, "/api/workspaces/w1/qoder", http.StatusNotFound},
		{http.MethodGet, "/api/workspaces/w1/lark/installations", http.StatusNoContent},
		{http.MethodPost, "/api/me/star-prompt/claim", http.StatusNotFound},
		{http.MethodPost, "/api/daemon/runtimes/r1/github-star/q1/complete", http.StatusNotFound},
		// A closed name as a parameter value is someone's own resource.
		{http.MethodGet, "/api/workspaces/slack/", http.StatusNoContent},
		{http.MethodGet, "/api/skills/telegram", http.StatusNoContent},
		// Native DingTalk Connected App routes stay open; the channel stays closed.
		{http.MethodGet, "/api/apps/dingtalk/info", http.StatusNoContent},
		{http.MethodPost, "/api/apps/dingtalk/auth/begin", http.StatusNoContent},
		{http.MethodGet, "/api/apps/lark/domains", http.StatusNoContent},
		{http.MethodGet, "/api/workspaces/w1/dingtalk/installations", http.StatusNotFound},
		// Not a route at all: the router's own 404.
		{http.MethodGet, "/api/nothing", http.StatusNotFound},
	} {
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, httptest.NewRequest(tc.method, tc.path, nil))
		if rec.Code != tc.want {
			t.Errorf("%s %s = %d, want %d", tc.method, tc.path, rec.Code, tc.want)
		}
	}
}
