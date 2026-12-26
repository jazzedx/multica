package daemon

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/daemon/execenv"
)

// issueGCMux serves both the batched workspace issue gc-check and the legacy
// single-issue gc-check with one fixed status for every issue.
func issueGCMux(wsID, status, category string, updatedAt time.Time) *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc(fmt.Sprintf("/api/daemon/workspaces/%s/issues/gc-check", wsID), func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			IssueIDs []string `json:"issue_ids"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		results := make([]map[string]any, 0, len(req.IssueIDs))
		for _, id := range req.IssueIDs {
			results = append(results, map[string]any{
				"id":         id,
				"found":      true,
				"status":     status,
				"category":   category,
				"updated_at": updatedAt,
			})
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{"issues": results})
	})
	mux.HandleFunc("/api/daemon/issues/", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"status":     status,
			"category":   category,
			"updated_at": updatedAt,
		})
	})
	return mux
}

func TestGCPreserveReusableArtifacts_OpenIssueKeepsDependencyCaches(t *testing.T) {
	t.Parallel()
	const (
		wsID    = "ws-preserve-issue"
		issueID = "77777777-7777-7777-7777-777777777771"
	)
	d := newGCTestDaemon(t, issueGCMux(wsID, "in_progress", "in_progress", time.Now()))
	d.cfg.GCPreserveReusableArtifacts = true
	taskDir := createTaskDir(t, d.cfg.WorkspacesRoot, wsID, "open-issue", &execenv.GCMeta{
		Kind:        execenv.GCKindIssue,
		IssueID:     issueID,
		WorkspaceID: wsID,
		CompletedAt: time.Now().Add(-24 * time.Hour),
	})
	writeFile(t, filepath.Join(taskDir, "workdir/repo/node_modules/dependency/index.js"), 32)
	writeFile(t, filepath.Join(taskDir, "workdir/repo/packages/app/.turbo/cache"), 32)
	writeFile(t, filepath.Join(taskDir, "workdir/repo/dist/bundle.js"), 32)
	writeFile(t, filepath.Join(taskDir, "workdir/repo/src/index.ts"), 32)
	writeFile(t, filepath.Join(taskDir, sandboxBinRel, "codex"), 4096)
	writeFile(t, filepath.Join(taskDir, "logs/run.log"), 32)

	action, _, _ := d.taskDirGCDecision(context.Background(), taskDir)
	if action != gcActionCleanManagedArtifacts {
		t.Fatalf("action = %v, want managed-cache cleanup only", action)
	}
	stats := &gcStats{byPattern: map[string]int{}}
	d.gcWorkspace(context.Background(), filepath.Dir(taskDir), stats)

	assertKept(t, taskDir,
		"workdir/repo/node_modules",
		"workdir/repo/packages/app/.turbo",
		"workdir/repo/dist",
		"workdir/repo/src/index.ts",
		"logs/run.log",
	)
	assertGone(t, taskDir, sandboxBinRel)
	if stats.artifactRemoved != 1 {
		t.Fatalf("artifact_removed = %d (patterns=%v), want only the managed cache", stats.artifactRemoved, stats.byPattern)
	}
}

func TestGCPreserveReusableArtifacts_OpenIssueWithoutManagedCacheSkipsRepeatWork(t *testing.T) {
	t.Parallel()
	const (
		wsID    = "ws-preserve-issue-skip"
		issueID = "77777777-7777-7777-7777-777777777772"
	)
	d := newGCTestDaemon(t, issueGCMux(wsID, "in_review", "in_progress", time.Now()))
	d.cfg.GCPreserveReusableArtifacts = true
	taskDir := createTaskDir(t, d.cfg.WorkspacesRoot, wsID, "open-issue", &execenv.GCMeta{
		Kind:        execenv.GCKindIssue,
		IssueID:     issueID,
		WorkspaceID: wsID,
		CompletedAt: time.Now().Add(-24 * time.Hour),
	})
	writeFile(t, filepath.Join(taskDir, "workdir/repo/node_modules/dependency/index.js"), 32)

	if action := d.shouldCleanTaskDir(context.Background(), taskDir); action != gcActionSkip {
		t.Fatalf("action = %v, want skip while only reusable caches exist", action)
	}
	d.gcWorkspace(context.Background(), filepath.Dir(taskDir), &gcStats{})
	assertKept(t, taskDir, "workdir/repo/node_modules")
}

func TestGCPreserveReusableArtifacts_ActiveChatKeepsDependencyCaches(t *testing.T) {
	t.Parallel()
	const chatID = "aaaaaaaa-0000-0000-0000-0000000000f1"
	d := newGCTestDaemon(t, chatGCMux(chatID, "active"))
	d.cfg.GCPreserveReusableArtifacts = true
	taskDir := createTaskDir(t, d.cfg.WorkspacesRoot, "ws", "idle-chat", &execenv.GCMeta{
		Kind:          execenv.GCKindChat,
		ChatSessionID: chatID,
		WorkspaceID:   "ws",
		CompletedAt:   time.Now().Add(-24 * time.Hour),
	})
	writeFile(t, filepath.Join(taskDir, chatCacheFile), 32)
	writeFile(t, filepath.Join(taskDir, "workdir/repo/dist/bundle.js"), 32)
	writeFile(t, filepath.Join(taskDir, sandboxBinRel, "codex"), 4096)

	stats := &gcStats{byPattern: map[string]int{}}
	d.gcWorkspace(context.Background(), filepath.Dir(taskDir), stats)

	assertKept(t, taskDir, chatCacheFile, "workdir/repo/dist")
	assertGone(t, taskDir, sandboxBinRel)
	if stats.artifactRemoved != 1 {
		t.Fatalf("artifact_removed = %d (patterns=%v), want only the managed cache", stats.artifactRemoved, stats.byPattern)
	}
}

func TestGCPreserveReusableArtifacts_DocDiscussionKeepsDependencyCaches(t *testing.T) {
	t.Parallel()
	d := newGCTestDaemon(t, http.NewServeMux())
	d.cfg.GCPreserveReusableArtifacts = true
	taskDir := createTaskDir(t, d.cfg.WorkspacesRoot, "ws", "doc-env", &execenv.GCMeta{
		Kind:        execenv.GCKindDoc,
		DocID:       "doc-1",
		WorkspaceID: "ws",
		CompletedAt: time.Now().Add(-24 * time.Hour),
	})
	writeFile(t, filepath.Join(taskDir, "workdir/repo/node_modules/dependency/index.js"), 32)

	d.gcWorkspace(context.Background(), filepath.Dir(taskDir), &gcStats{})
	assertKept(t, taskDir, "workdir/repo/node_modules")
}

func TestGCPreserveReusableArtifacts_OptOutRestoresScheduledArtifactCleanup(t *testing.T) {
	t.Parallel()
	const (
		wsID    = "ws-preserve-optout"
		issueID = "77777777-7777-7777-7777-777777777773"
	)
	d := newGCTestDaemon(t, issueGCMux(wsID, "in_progress", "in_progress", time.Now()))
	d.cfg.GCPreserveReusableArtifacts = false
	taskDir := createTaskDir(t, d.cfg.WorkspacesRoot, wsID, "open-issue", &execenv.GCMeta{
		Kind:        execenv.GCKindIssue,
		IssueID:     issueID,
		WorkspaceID: wsID,
		CompletedAt: time.Now().Add(-24 * time.Hour),
	})
	writeFile(t, filepath.Join(taskDir, "workdir/repo/node_modules/dependency/index.js"), 32)
	writeFile(t, filepath.Join(taskDir, "workdir/repo/src/index.ts"), 32)

	if action := d.shouldCleanTaskDir(context.Background(), taskDir); action != gcActionCleanArtifacts {
		t.Fatalf("action = %v, want upstream artifact cleanup when opt-out is set", action)
	}
	d.gcWorkspace(context.Background(), filepath.Dir(taskDir), &gcStats{})
	assertGone(t, taskDir, "workdir/repo/node_modules")
	assertKept(t, taskDir, "workdir/repo/src/index.ts")
}

func TestGCPreserveReusableArtifacts_TerminalIssueStillFullyCleaned(t *testing.T) {
	t.Parallel()
	const (
		wsID    = "ws-preserve-terminal"
		issueID = "77777777-7777-7777-7777-777777777774"
	)
	d := newGCTestDaemon(t, issueGCMux(wsID, "done", "done", time.Now().Add(-48*time.Hour)))
	d.cfg.GCTTL = 24 * time.Hour
	d.cfg.GCPreserveReusableArtifacts = true
	taskDir := createTaskDir(t, d.cfg.WorkspacesRoot, wsID, "done-issue", &execenv.GCMeta{
		Kind:        execenv.GCKindIssue,
		IssueID:     issueID,
		WorkspaceID: wsID,
		CompletedAt: time.Now().Add(-24 * time.Hour),
	})
	writeFile(t, filepath.Join(taskDir, "workdir/repo/node_modules/dependency/index.js"), 32)

	if action := d.shouldCleanTaskDir(context.Background(), taskDir); action != gcActionClean {
		t.Fatalf("action = %v, want full terminal cleanup regardless of artifact preservation", action)
	}
	d.gcWorkspace(context.Background(), filepath.Dir(taskDir), &gcStats{})
	if _, err := os.Stat(taskDir); !os.IsNotExist(err) {
		t.Fatalf("terminal task dir survived: %v", err)
	}
}

func TestLoadConfig_PreserveReusableArtifactsDefaultsOn(t *testing.T) {
	stageFakeAgent(t)
	redirectTestHome(t, t.TempDir())
	t.Setenv("SHELL", filepath.Join(t.TempDir(), "missing-shell"))
	t.Setenv("MULTICA_GC_PRESERVE_REUSABLE_ARTIFACTS", "")
	overrides := Overrides{ServerURL: "http://localhost:0", WorkspacesRoot: t.TempDir()}

	cfg, err := LoadConfig(overrides)
	if err != nil {
		t.Fatalf("LoadConfig default: %v", err)
	}
	if !cfg.GCPreserveReusableArtifacts {
		t.Fatal("GCPreserveReusableArtifacts should default to on")
	}

	t.Setenv("MULTICA_GC_PRESERVE_REUSABLE_ARTIFACTS", "0")
	cfg, err = LoadConfig(overrides)
	if err != nil {
		t.Fatalf("LoadConfig opt-out: %v", err)
	}
	if cfg.GCPreserveReusableArtifacts {
		t.Fatal("MULTICA_GC_PRESERVE_REUSABLE_ARTIFACTS=0 should restore scheduled artifact cleanup")
	}
}
