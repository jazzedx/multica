package handler

import (
	"context"
	"io"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/repoactivity"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

func activityReply(status int, body string) *http.Response {
	res := &http.Response{StatusCode: status, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}
	if status == http.StatusOK {
		res.Header.Set("Content-Type", "application/json")
	}
	return res
}

// A board that asks for its open-pull section beside the window must still load
// when only that companion read is refused: a code host (or a relay station
// older than the section itself) answers 403 to the open listing while serving
// the window, and blanking the whole board there would hide data it already
// fetched.
func TestRepositoryActivityOpenSectionDegradesToPartial(t *testing.T) {
	ctx := context.Background()
	var sawWindow, sawOpen bool
	client := repoactivity.Client{Provider: "gitlab"}
	client.ReadProject = func(_ context.Context, path string) (*http.Response, error) {
		switch {
		case strings.HasPrefix(path, "/merge_requests") && strings.Contains(path, "state=opened"):
			sawOpen = true
			return activityReply(http.StatusForbidden, `{"message":"403 Forbidden"}`), nil
		case strings.HasPrefix(path, "/repository/commits"):
			return activityReply(http.StatusOK, `[]`), nil
		case strings.HasPrefix(path, "/merge_requests"):
			sawWindow = true
			return activityReply(http.StatusOK, `[]`), nil
		}
		return activityReply(http.StatusNotFound, `{}`), nil
	}
	until := time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC)
	a := activityQuery{since: until.Add(-7 * 24 * time.Hour), until: until, page: 1, size: 20, includeOpen: true}

	h := &Handler{}
	view, err := h.activityView(ctx, parseUUID("00000000-0000-4000-a000-000000000000"), db.Member{}, "repo-id", client, a)
	if err != nil {
		t.Fatalf("window load failed when only the open section was refused: %v", err)
	}
	if !sawWindow || !sawOpen {
		t.Fatalf("expected both reads, window=%v open=%v", sawWindow, sawOpen)
	}
	if partial, _ := view["partial"].(bool); !partial {
		t.Fatal("a refused open section must report the window as partial")
	}
	if _, ok := view["open_merges"]; ok {
		t.Fatal("a refused open section must not report rows it never read")
	}
}

// A board's first load after a restart has an empty cache, so the window read
// and the open-pull read are still in flight together when the refusal lands.
// The companion read owns no context of the window: cancelling the window there
// would turn a section-level refusal into a blank board on exactly the load
// every viewer sees first (VTX-110).
func TestRepositoryActivityOpenSectionRefusalKeepsTheWindowInFlight(t *testing.T) {
	openRefused := make(chan struct{})
	var refuseOnce sync.Once
	client := repoactivity.Client{Provider: "gitlab"}
	client.ReadProject = func(ctx context.Context, path string) (*http.Response, error) {
		switch {
		case strings.HasPrefix(path, "/merge_requests") && strings.Contains(path, "state=opened"):
			refuseOnce.Do(func() { close(openRefused) })
			return activityReply(http.StatusForbidden, `{"message":"403 Forbidden"}`), nil
		case strings.HasPrefix(path, "/repository/commits"):
			// Stay in flight until the open listing has been refused, so the
			// refusal always arrives while the window is still being read.
			select {
			case <-openRefused:
			case <-time.After(10 * time.Second):
			}
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			return activityReply(http.StatusOK, `[]`), nil
		case strings.HasPrefix(path, "/merge_requests"):
			return activityReply(http.StatusOK, `[]`), nil
		}
		return activityReply(http.StatusNotFound, `{}`), nil
	}
	until := time.Date(2026, 12, 16, 0, 0, 0, 0, time.UTC)
	a := activityQuery{since: until.Add(-7 * 24 * time.Hour), until: until, page: 1, size: 20, includeOpen: true}

	h := &Handler{}
	view, err := h.activityView(context.Background(), parseUUID("00000000-0000-4000-a000-000000000000"), db.Member{}, "repo-id", client, a)
	if err != nil {
		t.Fatalf("a refused open section cancelled the in-flight window: %v", err)
	}
	if partial, _ := view["partial"].(bool); !partial {
		t.Fatal("a refused open section must report the window as partial")
	}
	if got := len(view["commits"].([]repoactivity.Commit)); got != 0 {
		t.Fatalf("expected the window's own commits, got %d", got)
	}
}
