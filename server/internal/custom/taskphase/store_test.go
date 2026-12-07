package taskphase

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
)

// decodeReport must accept a run that measured nothing: an empty report is how a
// daemon says "I collected nothing", and rejecting it would turn that into a
// client error the daemon cannot recover from.
func TestDecodeReportAcceptsAnEmptyReport(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "/api/daemon/tasks/t/phases", strings.NewReader(`{}`))
	report, err := DecodeReport(req)
	if err != nil {
		t.Fatalf("DecodeReport() error = %v, want an empty report to be valid", err)
	}
	if len(report.Marks) != 0 || len(report.Timings) != 0 || len(report.Usage) != 0 {
		t.Fatalf("report = %+v, want every slice empty", report)
	}
}

func TestDecodeReportRejectsAMalformedBody(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "/api/daemon/tasks/t/phases", strings.NewReader(`not json`))
	if _, err := DecodeReport(req); err == nil {
		t.Fatal("DecodeReport() error = nil, want a malformed body to fail")
	}
}

// A run with no phase rows must produce no entry at all, so the caller can
// leave the response fields absent and the client reads "not reported" instead
// of an empty breakdown.
func TestLoadOfNothingIsNothing(t *testing.T) {
	// A nil Queries is safe here because Load returns before touching it.
	loaded, err := Store{}.Load(context.Background(), nil)
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if loaded != nil {
		t.Fatalf("loaded = %+v, want nil for a response with no runs", loaded)
	}
}

// The provider a usage row carries is canonicalized on write, and a blank one is
// stamped from the task's runtime so a generic model id still prices. These are
// the two rules the read side's pricing depends on.
func TestNormalizeProviderCanonicalizesCaseAndWhitespace(t *testing.T) {
	cases := map[string]string{
		"Anthropic":  "anthropic",
		"  OpenAI  ": "openai",
		"":           "",
		"   ":        "",
	}
	for input, want := range cases {
		if got := normalizeProvider(input); got != want {
			t.Fatalf("normalizeProvider(%q) = %q, want %q", input, got, want)
		}
	}
}

// "Unpriced" must stay distinct from "free": a provider that reported no price
// leaves the column NULL rather than writing a zero the client would read as a
// real cost.
func TestAuthoritativeCostTicksKeepsUnpricedDistinctFromFree(t *testing.T) {
	if ticks := authoritativeCostTicks(0); ticks.Valid {
		t.Fatalf("cost = %+v, want NULL when the provider reported no price", ticks)
	}
	if ticks := authoritativeCostTicks(-5); ticks.Valid {
		t.Fatalf("cost = %+v, want NULL for a non-positive report", ticks)
	}
	if ticks := authoritativeCostTicks(1234500000); !ticks.Valid || ticks.Int64 != 1234500000 {
		t.Fatalf("cost = %+v, want the reported 1234500000", ticks)
	}
}

// The two grains a timing row can carry must stay distinguishable on the read
// side: an activity row partitions the run's time, a mark row is a one-shot
// lifecycle boundary, and collapsing them would make phase_elapsed_ms mean two
// different things in one response.
func TestTimingGrainsAreDistinctConstants(t *testing.T) {
	if KindMark == KindActivity {
		t.Fatalf("KindMark and KindActivity are both %q; the grains must stay distinguishable", KindMark)
	}
}

// A nil runtime provider must resolve to nothing rather than panic, so a caller
// that does not wire one still stores the row with whatever provider the daemon
// reported.
func TestResolveProviderToleratesANilRuntimeProvider(t *testing.T) {
	if got := resolveProvider(context.Background(), "", pgtype.UUID{}, nil); got != "" {
		t.Fatalf("provider = %q, want a nil runtime provider to resolve to nothing", got)
	}
	// A provider the daemon did report wins, and is never looked up.
	if got := resolveProvider(context.Background(), " Anthropic ", pgtype.UUID{}, nil); got != "anthropic" {
		t.Fatalf("provider = %q, want the reported provider canonicalized", got)
	}
}

// A blank provider falls back to the task's runtime so a generic model id still
// prices.
func TestResolveProviderFallsBackToTheRuntime(t *testing.T) {
	runtimeProvider := func(context.Context, pgtype.UUID) string { return " Codex " }
	if got := resolveProvider(context.Background(), "", pgtype.UUID{}, runtimeProvider); got != "codex" {
		t.Fatalf("provider = %q, want the runtime's provider canonicalized", got)
	}
}
