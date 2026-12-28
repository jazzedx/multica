package handler

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/custom/knowledgebase"
	"github.com/multica-ai/multica/server/internal/custom/workbench"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/dbid"
)

// createWorkbenchNoCapRuntimeAgent seeds an online runtime whose metadata does
// NOT advertise workbench-assistant-v1 (the production 0.17.x state) plus an
// invokable workspace agent bound to it.
func createWorkbenchNoCapRuntimeAgent(t *testing.T, workspaceID, ownerID, runtimeName, agentName string) (runtimeID, agentID string) {
	t.Helper()
	runtimeID = dbfx.Runtime(t, runtimeName, testutil.Cols{
		"workspace_id": workspaceID,
		"owner_id":     ownerID,
		"metadata":     testutil.Raw(`'{"version":"0.17.4"}'::jsonb`),
		"status":       "online",
		"last_seen_at": testutil.Raw("now()"),
	})
	agentID = dbfx.Agent(t, agentName, runtimeID, testutil.Cols{
		"workspace_id":    workspaceID,
		"owner_id":        ownerID,
		"visibility":      "workspace",
		"permission_mode": "public_to",
		"instructions":    "",
		"custom_env":      testutil.Raw(`'{}'::jsonb`),
		"custom_args":     testutil.Raw(`'[]'::jsonb`),
		"mcp_config":      []byte("[]"),
	})
	dbfx.Exec(t, `INSERT INTO agent_invocation_target (agent_id, target_type, target_id) VALUES ($1, 'workspace', $2) ON CONFLICT DO NOTHING`, agentID, workspaceID)
	return runtimeID, agentID
}

func cleanupWorkbenchCarrierTask(t *testing.T, taskID string) {
	t.Helper()
	t.Cleanup(func() {
		ctx := context.Background()
		var sessionID string
		_ = testPool.QueryRow(ctx, `SELECT COALESCE(chat_session_id::text, '') FROM agent_task_queue WHERE id = $1`, taskID).Scan(&sessionID)
		testPool.Exec(ctx, `DELETE FROM agent_task_queue WHERE id = $1`, taskID)
		if sessionID != "" {
			testPool.Exec(ctx, `DELETE FROM chat_session WHERE id = $1`, sessionID)
		}
	})
}

func TestWorkbenchRunnerResolvesAndEnqueuesChatTaskWithoutRuntimeCapability(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	ctx := context.Background()
	_, agentID := createWorkbenchNoCapRuntimeAgent(t, testWorkspaceID, testUserID, "WB no-cap runtime", "WB no-cap agent")
	projectID := createChatProjectTestProject(t, testWorkspaceID, "Workbench carrier project", "")

	actor := workbench.Actor{UserID: util.MustParseUUID(testUserID), WorkspaceID: util.MustParseUUID(testWorkspaceID)}
	runner := testHandler.workbenchRunner()
	ref, unavailable := runner.ResolveAssistant(ctx, actor, workbench.KindResearchQuestion, agentID)
	if unavailable != nil {
		t.Fatalf("ResolveAssistant returned %+v without workbench-assistant-v1 metadata; must not require the capability", unavailable)
	}
	if util.UUIDToString(ref.ID) != agentID {
		t.Fatalf("resolved agent = %s, want %s", util.UUIDToString(ref.ID), agentID)
	}

	taskID := dbid.NewV7()
	taskIDString := util.UUIDToString(taskID)
	receipt, err := runner.EnqueueWorkbenchChat(ctx, workbench.ChatTurnEnqueue{
		TaskID:      taskIDString,
		Agent:       ref,
		WorkspaceID: actor.WorkspaceID,
		RequesterID: actor.UserID,
		Priority:    2,
		Title:       "工作台助手 · research_question",
		Prompt:      "PROMPT-BODY",
		Context: workbench.TaskContext{
			Type:                   workbench.ChatTurnContextType,
			RequestID:              taskIDString,
			WorkspaceID:            testWorkspaceID,
			RequesterID:            testUserID,
			Step:                   workbench.StepProjectQuestion,
			ResponseMode:           workbench.ModeProjectQuestion,
			ProjectID:              projectID,
			AttachProjectResources: true,
		},
	})
	if err != nil {
		t.Fatalf("EnqueueWorkbenchChat: %v", err)
	}
	if receipt.TaskID != taskIDString || receipt.ChatSessionID == "" {
		t.Fatalf("receipt = %+v, want task id %s and a carrier session id", receipt, taskIDString)
	}
	cleanupWorkbenchCarrierTask(t, receipt.TaskID)

	var origin, title, sessionAgent, creator, runtimeID string
	if err := testPool.QueryRow(ctx, `
		SELECT origin, title, agent_id::text, creator_id::text, runtime_id::text
		FROM chat_session WHERE id = $1
	`, receipt.ChatSessionID).Scan(&origin, &title, &sessionAgent, &creator, &runtimeID); err != nil {
		t.Fatalf("load hidden session: %v", err)
	}
	if origin != "workbench" || title != "工作台助手 · research_question" {
		t.Fatalf("hidden session origin/title = %q/%q", origin, title)
	}
	if sessionAgent != agentID || creator != testUserID {
		t.Fatalf("hidden session agent/creator = %s/%s, want %s/%s", sessionAgent, creator, agentID, testUserID)
	}

	var storedSession, inputOwner string
	var rawContext []byte
	if err := testPool.QueryRow(ctx, `
		SELECT chat_session_id::text, COALESCE(chat_input_task_id::text, ''), context
		FROM agent_task_queue WHERE id = $1
	`, receipt.TaskID).Scan(&storedSession, &inputOwner, &rawContext); err != nil {
		t.Fatalf("load carrier task: %v", err)
	}
	if storedSession != receipt.ChatSessionID || inputOwner != receipt.TaskID {
		t.Fatalf("carrier task session/input owner = %s/%s", storedSession, inputOwner)
	}
	parsed, ok := workbench.ParseTaskContext(rawContext)
	if !ok {
		t.Fatalf("carrier task context is not a workbench context: %s", rawContext)
	}
	if parsed.Type != workbench.ChatTurnContextType || parsed.CarrierChatSessionID != receipt.ChatSessionID {
		t.Fatalf("carrier metadata = %+v, want carrier session %s", parsed, receipt.ChatSessionID)
	}
	if !parsed.AttachProjectResources || parsed.ProjectID != projectID {
		t.Fatalf("project metadata = attach:%t project:%q, want %q", parsed.AttachProjectResources, parsed.ProjectID, projectID)
	}

	var role, content, messageTask string
	if err := testPool.QueryRow(ctx, `
		SELECT role, content, task_id::text FROM chat_message WHERE chat_session_id = $1
	`, receipt.ChatSessionID).Scan(&role, &content, &messageTask); err != nil {
		t.Fatalf("load carrier prompt message: %v", err)
	}
	if role != "user" || content != "PROMPT-BODY" || messageTask != receipt.TaskID {
		t.Fatalf("carrier prompt message = role:%q content:%q task:%q", role, content, messageTask)
	}
}

func TestWorkbenchAssistantEndpointEnqueuesWithoutRuntimeCapability(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	ctx := context.Background()
	_, agentID := createWorkbenchNoCapRuntimeAgent(t, testWorkspaceID, testUserID, "WB assistant HTTP runtime", "WB assistant HTTP agent")
	projectID := createChatProjectTestProject(t, testWorkspaceID, "Workbench assistant HTTP project", "")

	req := newRequest(http.MethodPost, "/api/workbench/assistant", map[string]any{
		"projectId": projectID,
		"message":   "退款时限是多久？",
		"agentId":   agentID,
	})
	rec := httptest.NewRecorder()
	testHandler.WorkbenchAssistantReply(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("WorkbenchAssistantReply status = %d: %s", rec.Code, rec.Body.String())
	}
	var reply struct {
		Available bool   `json:"available"`
		Pending   bool   `json:"pending"`
		RequestID string `json:"requestId"`
		Reason    string `json:"reason"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&reply); err != nil {
		t.Fatal(err)
	}
	if !reply.Pending || reply.RequestID == "" {
		t.Fatalf("assistant reply = %+v, want pending with requestId (reason=%q)", reply, reply.Reason)
	}
	cleanupWorkbenchCarrierTask(t, reply.RequestID)

	var carrierSession string
	var rawContext []byte
	if err := testPool.QueryRow(ctx, `
		SELECT COALESCE(chat_session_id::text, ''), context FROM agent_task_queue WHERE id = $1
	`, reply.RequestID).Scan(&carrierSession, &rawContext); err != nil {
		t.Fatalf("load enqueued assistant task: %v", err)
	}
	if carrierSession == "" {
		t.Fatal("workbench assistant request was not enqueued as a chat task")
	}
	if parsed, ok := workbench.ParseTaskContext(rawContext); !ok || parsed.Type != workbench.ChatTurnContextType {
		t.Fatalf("enqueued task context = %s, want workbench_chat_turn", rawContext)
	}
}

func TestWorkbenchKnowledgeDraftsEndpointEnqueuesWithoutRuntimeCapability(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	ctx := context.Background()
	suffix := fmt.Sprint(time.Now().UnixNano())
	userID := dbfx.User(t, "WB drafts owner", "wb-drafts-"+suffix+"@example.test")
	workspaceID := dbfx.Workspace(t, "WB drafts ws", "wb-drafts-"+suffix)
	dbfx.Member(t, workspaceID, userID, "owner")
	_, agentID := createWorkbenchNoCapRuntimeAgent(t, workspaceID, userID, "WB drafts runtime", "WB drafts agent")
	projectID := createChatProjectTestProject(t, workspaceID, "WB drafts project", "")
	project, err := testHandler.Queries.GetProjectInWorkspace(ctx, db.GetProjectInWorkspaceParams{
		ID:          util.MustParseUUID(projectID),
		WorkspaceID: util.MustParseUUID(workspaceID),
	})
	if err != nil {
		t.Fatalf("load drafts project: %v", err)
	}

	ensured, err := knowledgebase.Ensure(ctx, testHandler.Queries, knowledgebase.EnsureInput{
		WorkspaceID: util.MustParseUUID(workspaceID),
		ProjectID:   util.MustParseUUID(projectID),
		ProjectName: project.Title,
		AuthorType:  "member",
		AuthorID:    util.MustParseUUID(userID),
	})
	if err != nil {
		t.Fatalf("ensure knowledge base: %v", err)
	}
	tree := ensured.Catalog.Tree
	folderIDs := []string{}
	for _, id := range []string{tree.RootFolder.ID, tree.ProjectFolder.ID, tree.Folders.Materials.ID, tree.Folders.Knowledge.ID, tree.Folders.Stages.ID, tree.Folders.Archive.ID} {
		if id != "" {
			folderIDs = append(folderIDs, id)
		}
	}
	t.Cleanup(func() {
		cleanupCtx := context.Background()
		if len(folderIDs) > 0 {
			testPool.Exec(cleanupCtx, `DELETE FROM doc_version WHERE doc_id IN (SELECT id FROM doc WHERE folder_id = ANY($1::uuid[]))`, folderIDs)
			testPool.Exec(cleanupCtx, `DELETE FROM doc_revision WHERE doc_id IN (SELECT id FROM doc WHERE folder_id = ANY($1::uuid[]))`, folderIDs)
			testPool.Exec(cleanupCtx, `DELETE FROM doc WHERE folder_id = ANY($1::uuid[])`, folderIDs)
		}
		for i := len(folderIDs) - 1; i >= 0; i-- {
			testPool.Exec(cleanupCtx, `DELETE FROM doc_folder WHERE id = $1`, folderIDs[i])
		}
	})

	title, content, err := knowledgebase.BuildMaterialDoc(knowledgebase.MaterialInput{
		MaterialID:     "MAT-001",
		Title:          "客户访谈",
		MaterialType:   "访谈记录",
		Source:         "客户",
		CollectedAt:    "2026-12-28",
		SearchableText: "客户希望按条件导出订单列表。",
	})
	if err != nil {
		t.Fatalf("build material doc: %v", err)
	}
	if _, err := testHandler.Queries.CreateDoc(ctx, db.CreateDocParams{
		WorkspaceID: util.MustParseUUID(workspaceID),
		FolderID:    util.MustParseUUID(tree.Folders.Materials.ID),
		Title:       title,
		Content:     content,
		Visibility:  "workspace",
		OwnerID:     util.MustParseUUID(userID),
		AuthorType:  "member",
		AuthorID:    util.MustParseUUID(userID),
	}); err != nil {
		t.Fatalf("create material doc: %v", err)
	}

	req := newRequest(http.MethodPost, "/api/workbench/knowledge-drafts", map[string]any{
		"projectId":   projectID,
		"materialIds": []string{"MAT-001"},
		"agentId":     agentID,
	})
	req.Header.Set("X-User-ID", userID)
	req.Header.Set("X-Workspace-ID", workspaceID)
	rec := httptest.NewRecorder()
	testHandler.WorkbenchKnowledgeDrafts(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("WorkbenchKnowledgeDrafts status = %d: %s", rec.Code, rec.Body.String())
	}
	var reply struct {
		Available bool   `json:"available"`
		Pending   bool   `json:"pending"`
		RequestID string `json:"requestId"`
		Reason    string `json:"reason"`
	}
	if err := json.NewDecoder(rec.Body).Decode(&reply); err != nil {
		t.Fatal(err)
	}
	if !reply.Pending || reply.RequestID == "" {
		t.Fatalf("drafts reply = %+v, want pending with requestId (reason=%q)", reply, reply.Reason)
	}
	cleanupWorkbenchCarrierTask(t, reply.RequestID)

	var carrierSession string
	if err := testPool.QueryRow(ctx, `SELECT COALESCE(chat_session_id::text, '') FROM agent_task_queue WHERE id = $1`, reply.RequestID).Scan(&carrierSession); err != nil {
		t.Fatalf("load enqueued drafts task: %v", err)
	}
	if carrierSession == "" {
		t.Fatal("knowledge-drafts request was not enqueued as a chat task")
	}
}

func TestClaimTaskByRuntime_WorkbenchCarrierMountsProjectResources(t *testing.T) {
	if testHandler == nil || testPool == nil {
		t.Skip("database not available")
	}
	ctx := context.Background()
	projectID := createChatProjectTestProject(t, testWorkspaceID, "Workbench carrier project resources", "")
	const repoURL = "https://github.com/example/workbench-carrier-repo"
	if _, err := testPool.Exec(ctx, `
		INSERT INTO project_resource (
			project_id, workspace_id, resource_type, resource_ref, label, position
		) VALUES ($1, $2, 'github_repo', $3::jsonb, 'Workbench repository', 0)
	`, projectID, testWorkspaceID, `{"url":"`+repoURL+`"}`); err != nil {
		t.Fatalf("create project resource: %v", err)
	}
	runtimeID, agentID := createWorkbenchNoCapRuntimeAgent(t, testWorkspaceID, testUserID, "WB claim runtime", "WB claim agent")
	refreshClaimFixtureHeartbeat(t, runtimeID)

	agent, err := testHandler.Queries.GetAgent(ctx, util.MustParseUUID(agentID))
	if err != nil {
		t.Fatalf("load carrier agent: %v", err)
	}
	taskID := dbid.NewV7()
	taskIDString := util.UUIDToString(taskID)
	patch, err := json.Marshal(workbench.TaskContext{
		Type:                   workbench.ChatTurnContextType,
		RequestID:              taskIDString,
		WorkspaceID:            testWorkspaceID,
		RequesterID:            testUserID,
		Step:                   workbench.StepImportResources,
		ResponseMode:           workbench.ModeProjectImport,
		ProjectID:              projectID,
		AttachProjectResources: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	task, session, err := testHandler.TaskService.SendWorkbenchChatTurn(ctx, service.WorkbenchChatTurnParams{
		TaskID:          taskID,
		Agent:           agent,
		WorkspaceID:     util.MustParseUUID(testWorkspaceID),
		InitiatorUserID: util.MustParseUUID(testUserID),
		Title:           "工作台助手 · research_question",
		Prompt:          "PROMPT-BODY",
		ContextPatch:    patch,
	})
	if err != nil {
		t.Fatalf("SendWorkbenchChatTurn: %v", err)
	}
	t.Cleanup(func() {
		cleanupCtx := context.Background()
		testPool.Exec(cleanupCtx, `DELETE FROM agent_task_queue WHERE id = $1`, task.ID)
		testPool.Exec(cleanupCtx, `DELETE FROM chat_session WHERE id = $1`, session.ID)
	})

	w := httptest.NewRecorder()
	req := newOwnerDaemonRequest(http.MethodPost, "/api/daemon/runtimes/"+runtimeID+"/claim", nil)
	req = withURLParam(req, "runtimeId", runtimeID)
	testHandler.ClaimTaskByRuntime(w, req)
	if w.Code != http.StatusOK {
		t.Fatalf("ClaimTaskByRuntime: expected 200, got %d: %s", w.Code, w.Body.String())
	}
	var response struct {
		Task *struct {
			ID               string                `json:"id"`
			ProjectID        string                `json:"project_id"`
			ProjectResources []ProjectResourceData `json:"project_resources"`
			Repos            []RepoData            `json:"repos"`
		} `json:"task"`
	}
	if err := json.NewDecoder(w.Body).Decode(&response); err != nil {
		t.Fatalf("decode claim response: %v", err)
	}
	if response.Task == nil || response.Task.ID != taskIDString {
		t.Fatalf("claimed task = %+v, want %s", response.Task, taskIDString)
	}
	if response.Task.ProjectID != projectID {
		t.Fatalf("claimed project_id = %q, want %q", response.Task.ProjectID, projectID)
	}
	if len(response.Task.ProjectResources) != 1 || response.Task.ProjectResources[0].Label != "Workbench repository" {
		t.Fatalf("project_resources = %+v, want the mounted workbench repository", response.Task.ProjectResources)
	}
	if len(response.Task.Repos) != 1 || response.Task.Repos[0].URL != repoURL {
		t.Fatalf("repos = %+v, want %s", response.Task.Repos, repoURL)
	}
}
