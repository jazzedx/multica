package daemon

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	wire "github.com/multica-ai/multica/server/pkg/relayprotocol"
)

// relayGitDeniedStageProbe stands in for the relay Git endpoint a failed
// checkout is replayed against, answering with the configured status and
// refusal stage. It returns the task repository URL the probe expects.
func relayGitDeniedStageProbe(t *testing.T, task, conn string, status *atomic.Int32, stage *atomic.Value) (string, *atomic.Int32) {
	t.Helper()
	hits := &atomic.Int32{}
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		want := "/api/relay/git/" + task + "/" + conn + "/team/repo.git/info/refs"
		if r.Method != http.MethodGet || r.URL.Path != want || r.URL.RawQuery != "service=git-upload-pack" {
			t.Errorf("unexpected probe %s %s?%s", r.Method, r.URL.Path, r.URL.RawQuery)
		}
		if r.Header.Get("Authorization") != "Bearer fixture-token" {
			t.Errorf("probe carried %q", r.Header.Get("Authorization"))
		}
		if value := stage.Load(); value != nil && value.(string) != "" {
			w.Header().Set(wire.GitDeniedStageHeader, value.(string))
		}
		w.WriteHeader(int(status.Load()))
	}))
	t.Cleanup(server.Close)
	previous := http.DefaultClient
	http.DefaultClient = server.Client()
	t.Cleanup(func() { http.DefaultClient = previous })
	return server.URL + "/api/relay/git/" + task + "/" + conn + "/team/repo.git", hits
}

func deniedStageDaemon(task, repo string) (*Daemon, string) {
	ws := uuid.NewString()
	d := &Daemon{workspaces: map[string]*workspaceState{ws: {relayGitTokens: map[string]map[string]string{task: {repo: "fixture-token"}}}}}
	return d, ws
}

func TestRelayGitDeniedStageReportsOnlyRecognisedRefusals(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int32
		stage  string
		want   string
	}{
		{"credential", http.StatusForbidden, wire.GitDeniedCredential, wire.GitDeniedCredential},
		{"task identity", http.StatusForbidden, wire.GitDeniedTaskIdentity, wire.GitDeniedTaskIdentity},
		{"project repository", http.StatusForbidden, wire.GitDeniedProjectRepo, wire.GitDeniedProjectRepo},
		{"upstream permission", http.StatusForbidden, wire.GitDeniedUpstreamPermission, wire.GitDeniedUpstreamPermission},
		{"relay forward", http.StatusForbidden, wire.GitDeniedRelayForward, wire.GitDeniedRelayForward},
		{"unknown stage", http.StatusForbidden, "something-else", ""},
		{"no stage", http.StatusForbidden, "", ""},
		{"not a refusal", http.StatusBadGateway, wire.GitDeniedRelayForward, ""},
		{"accepted", http.StatusOK, wire.GitDeniedCredential, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			task, conn := uuid.NewString(), uuid.NewString()
			status, stage := &atomic.Int32{}, &atomic.Value{}
			status.Store(tc.status)
			stage.Store(tc.stage)
			repo, hits := relayGitDeniedStageProbe(t, task, conn, status, stage)
			d, ws := deniedStageDaemon(task, repo)
			if got := d.relayGitDeniedStage(t.Context(), ws, task, repo); got != tc.want {
				t.Fatalf("stage = %q, want %q", got, tc.want)
			}
			if hits.Load() != 1 {
				t.Fatalf("probe made %d requests, want 1", hits.Load())
			}
		})
	}
}

func TestRelayGitDeniedStageSkipsNonRelayAndUnknownRepositories(t *testing.T) {
	task, conn := uuid.NewString(), uuid.NewString()
	status, stage := &atomic.Int32{}, &atomic.Value{}
	status.Store(http.StatusForbidden)
	stage.Store(wire.GitDeniedCredential)
	repo, hits := relayGitDeniedStageProbe(t, task, conn, status, stage)
	d, ws := deniedStageDaemon(task, repo)
	if got := d.relayGitDeniedStage(t.Context(), ws, task, "https://git.example.test/team/repo.git"); got != "" {
		t.Fatalf("plain repository reported %q", got)
	}
	foreign := "https://relay.example.test/api/relay/git/" + task + "/" + conn + "/team/repo.git"
	if got := d.relayGitDeniedStage(t.Context(), ws, task, foreign); got != "" {
		t.Fatalf("repository without a task token reported %q", got)
	}
	if hits.Load() != 0 {
		t.Fatalf("skipped checks made %d requests", hits.Load())
	}
}

func TestWriteRelayGitDeniedStageCopiesOnlyOnForbiddenCheckout(t *testing.T) {
	task := uuid.NewString()
	status, stage := &atomic.Int32{}, &atomic.Value{}
	status.Store(http.StatusForbidden)
	stage.Store(wire.GitDeniedProjectRepo)
	repo, hits := relayGitDeniedStageProbe(t, task, uuid.NewString(), status, stage)
	d, ws := deniedStageDaemon(task, repo)
	write := func(checkoutErr error) http.Header {
		t.Helper()
		w := httptest.NewRecorder()
		r := httptest.NewRequest(http.MethodPost, "http://127.0.0.1/repo/checkout", nil)
		d.writeRelayGitDeniedStage(w, r, ws, task, repo, checkoutErr)
		return w.Header()
	}
	if header := write(nil); header.Get(wire.GitDeniedStageHeader) != "" || hits.Load() != 0 {
		t.Fatal("a successful checkout probed the relay")
	}
	if header := write(errors.New("git fetch failed: authentication required")); header.Get(wire.GitDeniedStageHeader) != "" || hits.Load() != 0 {
		t.Fatal("a failure without a 403 probed the relay")
	}
	header := write(errors.New("git fetch failed: The requested URL returned error: 403"))
	if header.Get(wire.GitDeniedStageHeader) != wire.GitDeniedProjectRepo || hits.Load() != 1 {
		t.Fatalf("stage = %q after %d probes", header.Get(wire.GitDeniedStageHeader), hits.Load())
	}
	stage.Store("")
	header = write(errors.New("git fetch failed: The requested URL returned error: 403"))
	if header.Get(wire.GitDeniedStageHeader) != "" {
		t.Fatalf("unrecognised stage copied as %q", header.Get(wire.GitDeniedStageHeader))
	}
}
