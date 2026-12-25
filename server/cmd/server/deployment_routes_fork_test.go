package main

import (
	"net/http"
	"sort"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/multica-ai/multica/server/internal/analytics"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/realtime"
)

// deployment.go closes routes by family. This file checks those families
// against the real route table, so a route upstream adds in a shape the deny
// list does not name (a new messaging channel, a new billing path) fails here
// at merge time instead of being served.

// openProviders are the providers this deployment serves where the route
// shape names one: /api/webhooks/{p}/..., and a provider segment in front of
// binding/install/installations/logins/groups, directly under /api or under a
// parameter (/api/{p}/binding, /api/workspaces/{id}/{p}/installations). Anything
// else in those positions must be closed by routeIsClosed. Messaging
// channels are allow-listed: Feishu (lark) is the only one offered.
var openProviders = map[string]string{
	"lark":       "Feishu, the one messaging channel this deployment offers",
	"github":     "GitHub App installations and webhooks for repositories, not a messaging channel",
	"vcs":        "webhooks of the workspace's own code hosting connections",
	"autopilots": "autopilot webhook triggers",
}

// providerTails are the segments that follow a provider name in the
// install/binding route shapes.
var providerTails = map[string]bool{
	"binding": true, "bindings": true, "install": true, "installations": true, "logins": true, "groups": true,
}

// closedFamilyWords are words of the hosted product's billing, sales and
// promotion surfaces. A pattern with a segment containing one of them (split
// on "-") must be closed or listed in openFamilyRoutes.
var closedFamilyWords = map[string]bool{
	"billing": true, "stripe": true, "subscription": true, "subscriptions": true,
	"sales": true, "pricing": true, "cloud": true, "waitlist": true, "star": true, "starred": true,
}

// openFamilyRoutes are patterns that carry one of those words and are served
// on purpose. Each must still exist in the router.
var openFamilyRoutes = map[string]string{
	"/api/projects/{id}/subscription":   "a member's notification subscription to a project",
	"/api/me/onboarding/cloud-waitlist": "records interest only; the web entry is hidden by the hostedRuntimes switch",
	"/api/site/star":                    "marketing footer counter; the marketing site is removed, nothing calls it",
	"/api/site/star/turns":              "marketing footer counter; the marketing site is removed, nothing calls it",
}

func walkRealRoutePatterns(t *testing.T) []string {
	t.Helper()
	router := NewRouter(nil, realtime.NewHub(), events.New(), analytics.NoopClient{}, nil)
	seen := map[string]bool{}
	err := chi.Walk(router, func(_, pattern string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		seen[strings.TrimSuffix(pattern, "/")] = true
		return nil
	})
	if err != nil {
		t.Fatalf("walk router: %v", err)
	}
	patterns := make([]string, 0, len(seen))
	for p := range seen {
		patterns = append(patterns, p)
	}
	sort.Strings(patterns)
	return patterns
}

func isRouteParam(segment string) bool { return strings.HasPrefix(segment, "{") }

// routeProviders returns the provider names a pattern's shape carries.
func routeProviders(pattern string) []string {
	segments := strings.Split(strings.Trim(pattern, "/"), "/")
	var out []string
	for i, segment := range segments {
		if segment == "" || isRouteParam(segment) || segment == "api" {
			continue
		}
		if i > 0 && segments[i-1] == "webhooks" {
			out = append(out, segment)
			continue
		}
		underAPIOrParam := i == 1 || (i > 1 && isRouteParam(segments[i-1]))
		if underAPIOrParam && i+1 < len(segments) && providerTails[segments[i+1]] {
			out = append(out, segment)
		}
	}
	return out
}

func carriesClosedFamilyWord(pattern string) bool {
	for _, segment := range strings.Split(pattern, "/") {
		if isRouteParam(segment) {
			continue
		}
		for _, word := range strings.Split(segment, "-") {
			if closedFamilyWords[word] {
				return true
			}
		}
	}
	return false
}

func TestDeploymentClosesEveryRouteOfTheClosedFamilies(t *testing.T) {
	patterns := walkRealRoutePatterns(t)
	served := map[string]bool{}
	for _, p := range patterns {
		served[p] = true
	}

	var open []string
	for _, pattern := range patterns {
		if routeIsClosed(pattern) {
			continue
		}
		for _, provider := range routeProviders(pattern) {
			if _, ok := openProviders[provider]; !ok {
				open = append(open, pattern+" (provider "+provider+")")
			}
		}
		if carriesClosedFamilyWord(pattern) {
			if _, ok := openFamilyRoutes[pattern]; !ok {
				open = append(open, pattern+" (billing, sales or promotion)")
			}
		}
	}
	if len(open) > 0 {
		t.Errorf("routes of a closed family are served; close them in deployment.go or list them here with a reason:\n  %s",
			strings.Join(open, "\n  "))
	}

	for pattern := range openFamilyRoutes {
		if !served[pattern] {
			t.Errorf("openFamilyRoutes lists %s, which the router no longer serves; remove it", pattern)
		}
	}
}

// A closed prefix or segment that matches no route means upstream renamed
// or removed it: the renamed route may now be served.
func TestDeploymentClosedRouteListsMatchTheRouter(t *testing.T) {
	patterns := walkRealRoutePatterns(t)
	for _, prefix := range closedRoutePrefixes {
		found := false
		for _, p := range patterns {
			if p == prefix || strings.HasPrefix(p, prefix+"/") {
				found = true
				break
			}
		}
		if !found {
			t.Errorf("closedRoutePrefixes has %s, which matches no route; find what upstream renamed it to", prefix)
		}
	}
	for _, segment := range closedRouteSegments {
		found := false
		for _, p := range patterns {
			for _, s := range strings.Split(p, "/") {
				if s == segment {
					found = true
				}
			}
		}
		if !found {
			t.Errorf("closedRouteSegments has %s, which matches no route; find what upstream renamed it to", segment)
		}
	}
}

func TestRouteFamilyClassification(t *testing.T) {
	for _, tc := range []struct {
		pattern   string
		providers []string
		word      bool
	}{
		{"/api/workspaces/{id}/discord/installations", []string{"discord"}, false},
		{"/api/discord/binding/redeem", []string{"discord"}, false},
		{"/api/agents/{id}/discord/groups", []string{"discord"}, false},
		{"/api/apps/lark/auth/begin", nil, false},
		{"/api/issues/table/groups", nil, false},
		{"/api/daemon/runtimes/{runtimeId}/checkout/{requestId}/*", nil, false},
		{"/api/webhooks/paddle", []string{"paddle"}, false},
		{"/api/squad-templates/{key}/install", nil, false},
		{"/api/workspaces/{id}/plugins/packages", nil, false},
		{"/api/billing/invoices", nil, true},
		{"/api/issues/{id}/environments/start", nil, false},
		{"/api/issues/subscribed", nil, false},
	} {
		got := routeProviders(tc.pattern)
		if strings.Join(got, ",") != strings.Join(tc.providers, ",") {
			t.Errorf("routeProviders(%s) = %v, want %v", tc.pattern, got, tc.providers)
		}
		if carriesClosedFamilyWord(tc.pattern) != tc.word {
			t.Errorf("carriesClosedFamilyWord(%s) = %v, want %v", tc.pattern, !tc.word, tc.word)
		}
	}
}
