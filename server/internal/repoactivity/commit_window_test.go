package repoactivity

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestReusableTailRequiresLinearAncestry(t *testing.T) {
	old := []Commit{{SHA: "a"}, {SHA: "b"}}
	for _, tc := range []struct {
		name  string
		fresh []Commit
		want  bool
	}{
		{"same tip", old, true},
		{"fast forward", []Commit{{SHA: "c", Parents: []string{"a"}}, {SHA: "a"}}, true},
		{"older work from merge", []Commit{{SHA: "c", Parents: []string{"a", "d"}}, {SHA: "a"}}, false},
		{"rewritten branch", []Commit{{SHA: "c", Parents: []string{"d"}}, {SHA: "a"}}, false},
		{"changed page", []Commit{{SHA: "a"}, {SHA: "x"}}, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, ok := reusableTail(tc.fresh, old); ok != tc.want {
				t.Fatalf("reuse=%v", ok)
			}
		})
	}
}

func TestRelayedCommitWindowsKeepPageBoundsAndDates(t *testing.T) {
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	end := start.Add(126 * time.Minute)
	client := Client{Provider: "gitlab", ReadProject: func(_ context.Context, path string) (*http.Response, error) {
		u, _ := url.Parse(path)
		q := u.Query()
		page, _ := strconv.Atoi(q.Get("page"))
		if page < 1 || page > 4 || q.Get("per_page") != "25" {
			t.Fatalf("unsupported relay page %v", q)
		}
		from, _ := time.Parse(time.RFC3339Nano, q.Get("since"))
		to, _ := time.Parse(time.RFC3339Nano, q.Get("until"))
		var rows []string
		for at := to.Add(-time.Duration((page-1)*25) * time.Minute); !at.Before(from) && len(rows) < 25; at = at.Add(-time.Minute) {
			rows = append(rows, fmt.Sprintf(`{"id":"%040x","committed_date":%q,"stats":{"additions":1,"deletions":0}}`, at.Unix(), at.Format(time.RFC3339Nano)))
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("[" + strings.Join(rows, ",") + "]"))}, nil
	}}
	first, next, err := client.commitPage(t.Context(), 1, start, end)
	if err != nil {
		t.Fatal(err)
	}
	rows, partial, err := client.commitWindow(t.Context(), start, end, first, next)
	if err != nil || partial || len(rows) != 126 {
		t.Fatalf("commits=%d partial=%v err=%v", len(rows), partial, err)
	}
	for _, v := range rows {
		if !inside(v.CommittedAt, start, end) {
			t.Fatalf("outside window: %s", v.CommittedAt)
		}
	}
}
