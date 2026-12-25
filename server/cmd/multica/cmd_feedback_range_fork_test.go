package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/spf13/cobra"
)

func feedbackRangeTestZone(t *testing.T, name string) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation(name)
	if err != nil {
		t.Skipf("no time zone data for %s: %v", name, err)
	}
	return loc
}

func TestFeedbackCreatedRangeUsesLocalDays(t *testing.T) {
	for _, tc := range []struct {
		zone, from, to   string
		wantFrom, wantTo string
	}{
		{"UTC", "2026-12-14", "2026-12-20", "2026-12-14T00:00:00Z", "2026-12-21T00:00:00Z"},
		{"Asia/Shanghai", "2026-12-14", "2026-12-20", "2026-12-13T16:00:00Z", "2026-12-20T16:00:00Z"},
		{"Asia/Shanghai", "2026-12-31", "2026-12-31", "2026-12-30T16:00:00Z", "2026-12-31T16:00:00Z"},
		// The clocks changed during the day, which lasted 23 hours.
		{"America/New_York", "2026-03-08", "2026-03-08", "2026-03-08T05:00:00Z", "2026-03-09T04:00:00Z"},
		// Midnight was skipped: the day began at 01:00.
		{"America/Sao_Paulo", "2018-11-04", "2018-11-03", "2018-11-04T03:00:00Z", "2018-11-04T03:00:00Z"},
		{"UTC", "", "", "", ""},
	} {
		cmd := &cobra.Command{Use: "list"}
		addFeedbackRangeFlags(cmd)
		_ = cmd.Flags().Set("created-from", tc.from)
		_ = cmd.Flags().Set("created-to", tc.to)
		params := url.Values{}
		if err := feedbackAddRangeParams(cmd, params, feedbackRangeTestZone(t, tc.zone)); err != nil {
			t.Fatal(err)
		}
		if got := params.Get("created_from"); got != tc.wantFrom {
			t.Errorf("%s from %s = %s, want %s", tc.zone, tc.from, got, tc.wantFrom)
		}
		if got := params.Get("created_to"); got != tc.wantTo {
			t.Errorf("%s to %s = %s, want %s", tc.zone, tc.to, got, tc.wantTo)
		}
	}
}

func TestFeedbackListAndSearchSendRangeAndSource(t *testing.T) {
	const source = "11111111-2222-3333-4444-555555555555"
	var queries []url.Values
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		queries = append(queries, q)
		size := 20
		if q.Get("page_size") == "50" {
			size = 50
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"items": []any{}, "total": 0, "page": 1, "page_size": size})
	}))
	defer srv.Close()
	setCLITestServerEnv(t, srv.URL)

	list := func(flags map[string]string) error {
		cmd := newFeedbackListTestCmd()
		for k, v := range flags {
			_ = cmd.Flags().Set(k, v)
		}
		_, err := captureStdout(t, func() error { return runFeedbackList(cmd, nil) })
		return err
	}
	flags := map[string]string{"created-from": "2026-12-14", "created-to": "2026-12-20", "source": source}
	if err := list(flags); err != nil {
		t.Fatal(err)
	}
	search := newFeedbackSearchTestCmd()
	for k, v := range flags {
		_ = search.Flags().Set(k, v)
	}
	if _, err := captureStdout(t, func() error { return runFeedbackSearch(search, []string{"crash"}) }); err != nil {
		t.Fatal(err)
	}
	if len(queries) != 2 {
		t.Fatalf("got %d requests, want 2", len(queries))
	}
	for i, q := range queries {
		from, errFrom := time.Parse(time.RFC3339, q.Get("created_from"))
		to, errTo := time.Parse(time.RFC3339, q.Get("created_to"))
		if errFrom != nil || errTo != nil {
			t.Fatalf("request %d sends %q to %q, want instants", i, q.Get("created_from"), q.Get("created_to"))
		}
		if got := from.In(time.Local).Format(time.DateOnly); got != "2026-12-14" {
			t.Errorf("request %d starts on %s", i, got)
		}
		if got := to.In(time.Local).Format(time.DateOnly); got != "2026-12-21" {
			t.Errorf("request %d ends before %s, want the day after the last one", i, got)
		}
		if q.Get("source_workspace_id") != source {
			t.Errorf("request %d source = %q", i, q.Get("source_workspace_id"))
		}
	}

	// A value the server would silently ignore is refused here.
	for flag, value := range map[string]string{"created-from": "2026-02-31", "created-to": "yesterday", "source": "my-team"} {
		if err := list(map[string]string{flag: value}); err == nil || !strings.Contains(err.Error(), "--"+flag) {
			t.Errorf("--%s %s: err = %v, want a usage error", flag, value, err)
		}
	}
	if len(queries) != 2 {
		t.Errorf("refused commands reached the server")
	}
}
