package workbench

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const (
	testWorkspaceID = "11111111-1111-1111-1111-111111111111"
	testUserID      = "22222222-2222-2222-2222-222222222222"
	testMemberID    = "33333333-3333-3333-3333-333333333333"
	testProjectID   = "44444444-4444-4444-4444-444444444444"
	testWorkflowID  = "55555555-5555-5555-5555-555555555555"
	testIssueID     = "66666666-6666-6666-6666-666666666666"
	testChildID     = "77777777-7777-7777-7777-777777777777"
	testOtherChild  = "77777777-7777-7777-7777-777777777778"
	testAgentID     = "88888888-8888-8888-8888-888888888888"
	testMemberAgent = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"
	testSquadID     = "99999999-9999-9999-9999-999999999999"
)

type fakeStore struct {
	member      *db.Member
	issue       *db.Issue
	project     *db.Project
	workflows   []db.IssueWorkflow
	statuses    []db.IssueStatus
	comments    []db.Comment
	attachments []db.Attachment
	children    []db.Issue
	handoffs    map[string][]db.ActivityLog
	agents      []db.Agent
	squads      []db.Squad
	squadRows   []db.ListSquadMemberPreviewRowsRow
	members     []db.ListMembersWithUserRow
	resources   []db.ProjectResource

	chatSessions map[string]db.ChatSession
	chatMessages []db.ChatMessage

	reads []string
}

func (s *fakeStore) GetChatSessionInWorkspace(_ context.Context, arg db.GetChatSessionInWorkspaceParams) (db.ChatSession, error) {
	s.read("GetChatSessionInWorkspace")
	for _, session := range s.chatSessions {
		if session.ID == arg.ID && session.WorkspaceID == arg.WorkspaceID {
			return session, nil
		}
	}
	return db.ChatSession{}, pgx.ErrNoRows
}

func (s *fakeStore) CreateChatMessage(_ context.Context, arg db.CreateChatMessageParams) (db.ChatMessage, error) {
	s.read("CreateChatMessage")
	row := db.ChatMessage{
		ID:            arg.ID,
		ChatSessionID: arg.ChatSessionID,
		Role:          arg.Role,
		Content:       arg.Content,
		TaskID:        arg.TaskID,
		FailureReason: arg.FailureReason,
		MessageKind:   arg.MessageKind.String,
	}
	s.chatMessages = append(s.chatMessages, row)
	return row, nil
}

func (s *fakeStore) GetChatMessageByTaskAssistant(_ context.Context, taskID pgtype.UUID) (db.ChatMessage, error) {
	s.read("GetChatMessageByTaskAssistant")
	for _, message := range s.chatMessages {
		if message.TaskID == taskID && message.Role == "assistant" {
			return message, nil
		}
	}
	return db.ChatMessage{}, pgx.ErrNoRows
}

func (s *fakeStore) TouchChatSession(_ context.Context, _ pgtype.UUID) error {
	s.read("TouchChatSession")
	return nil
}

func (s *fakeStore) read(name string) { s.reads = append(s.reads, name) }

func (s *fakeStore) GetMemberByUserAndWorkspace(_ context.Context, _ db.GetMemberByUserAndWorkspaceParams) (db.Member, error) {
	s.read("GetMemberByUserAndWorkspace")
	if s.member == nil {
		return db.Member{}, pgx.ErrNoRows
	}
	return *s.member, nil
}

func (s *fakeStore) GetIssueInWorkspace(_ context.Context, _ db.GetIssueInWorkspaceParams) (db.Issue, error) {
	s.read("GetIssueInWorkspace")
	if s.issue == nil {
		return db.Issue{}, pgx.ErrNoRows
	}
	return *s.issue, nil
}

func (s *fakeStore) GetProjectInWorkspace(_ context.Context, _ db.GetProjectInWorkspaceParams) (db.Project, error) {
	s.read("GetProjectInWorkspace")
	if s.project == nil {
		return db.Project{}, pgx.ErrNoRows
	}
	return *s.project, nil
}

func (s *fakeStore) ListIssueWorkflows(_ context.Context, _ pgtype.UUID) ([]db.IssueWorkflow, error) {
	s.read("ListIssueWorkflows")
	return s.workflows, nil
}

func (s *fakeStore) ListIssueStatusEntries(_ context.Context, _ db.ListIssueStatusEntriesParams) ([]db.IssueStatus, error) {
	s.read("ListIssueStatusEntries")
	return s.statuses, nil
}

func (s *fakeStore) ListCommentsForIssue(_ context.Context, _ db.ListCommentsForIssueParams) ([]db.Comment, error) {
	s.read("ListCommentsForIssue")
	return s.comments, nil
}

func (s *fakeStore) CreateComment(_ context.Context, arg db.CreateCommentParams) (db.CreateCommentRow, error) {
	s.read("CreateComment")
	comment := db.Comment{
		ID:           arg.ID,
		IssueID:      arg.IssueID,
		WorkspaceID:  arg.WorkspaceID,
		AuthorType:   arg.AuthorType,
		AuthorID:     arg.AuthorID,
		Content:      arg.Content,
		Type:         arg.Type,
		SourceTaskID: arg.SourceTaskID,
	}
	s.comments = append(s.comments, comment)
	return db.CreateCommentRow{
		ID:           arg.ID,
		IssueID:      arg.IssueID,
		WorkspaceID:  arg.WorkspaceID,
		AuthorType:   arg.AuthorType,
		AuthorID:     arg.AuthorID,
		Content:      arg.Content,
		Type:         arg.Type,
		SourceTaskID: arg.SourceTaskID,
	}, nil
}

func (s *fakeStore) ListAttachmentsByIssue(_ context.Context, _ db.ListAttachmentsByIssueParams) ([]db.Attachment, error) {
	s.read("ListAttachmentsByIssue")
	return s.attachments, nil
}

func (s *fakeStore) ListChildIssues(_ context.Context, _ pgtype.UUID) ([]db.Issue, error) {
	s.read("ListChildIssues")
	return s.children, nil
}

func (s *fakeStore) ListRecentSquadHandoffs(_ context.Context, arg db.ListRecentSquadHandoffsParams) ([]db.ActivityLog, error) {
	s.read("ListRecentSquadHandoffs")
	return s.handoffs[util.UUIDToString(arg.IssueID)], nil
}

func (s *fakeStore) ListAgents(_ context.Context, _ pgtype.UUID) ([]db.Agent, error) {
	s.read("ListAgents")
	return s.agents, nil
}

func (s *fakeStore) ListSquads(_ context.Context, _ pgtype.UUID) ([]db.Squad, error) {
	s.read("ListSquads")
	return s.squads, nil
}

func (s *fakeStore) ListSquadMemberPreviewRows(_ context.Context, _ pgtype.UUID) ([]db.ListSquadMemberPreviewRowsRow, error) {
	s.read("ListSquadMemberPreviewRows")
	return s.squadRows, nil
}

func (s *fakeStore) ListMembersWithUser(_ context.Context, _ pgtype.UUID) ([]db.ListMembersWithUserRow, error) {
	s.read("ListMembersWithUser")
	return s.members, nil
}

func (s *fakeStore) ListProjectResourcesInWorkspace(_ context.Context, _ db.ListProjectResourcesInWorkspaceParams) ([]db.ProjectResource, error) {
	s.read("ListProjectResourcesInWorkspace")
	return s.resources, nil
}

type fakeModel struct {
	enabled bool
	raw     string
	err     error
	// block waits for the caller's context deadline before returning, so tests
	// can exercise the endpoint's timeout path without a live agent run.
	block bool

	calls           int
	attachmentCalls int
	attachments     []ModelAttachment
	model           string
	systemPrompt    string
	userPrompt      string
	tasks           map[string]TaskState
}

func (m *fakeModel) Enabled() bool { return m.enabled }

func (m *fakeModel) GenerateJSON(ctx context.Context, model, systemPrompt, userPrompt string, _ float64, _ int64) (string, error) {
	m.calls++
	m.model, m.systemPrompt, m.userPrompt = model, systemPrompt, userPrompt
	if m.block {
		<-ctx.Done()
		return "", ctx.Err()
	}
	if m.err != nil {
		return "", m.err
	}
	return m.raw, nil
}

func (m *fakeModel) GenerateJSONWithAttachments(ctx context.Context, model, systemPrompt, userPrompt string, attachments []ModelAttachment, _ float64, _ int64) (string, error) {
	m.calls++
	m.attachmentCalls++
	m.model, m.systemPrompt, m.userPrompt = model, systemPrompt, userPrompt
	m.attachments = attachments
	if m.block {
		<-ctx.Done()
		return "", ctx.Err()
	}
	if m.err != nil {
		return "", m.err
	}
	return m.raw, nil
}

func (m *fakeModel) ResolveAssistant(_ context.Context, _ Actor, _ string, _ string) (AgentRef, *Unavailable) {
	if !m.enabled {
		return AgentRef{}, &Unavailable{Reason: ReasonAssistantUnconfigured}
	}
	return AgentRef{}, nil
}

func (m *fakeModel) EnqueueWorkbenchChat(ctx context.Context, req ChatTurnEnqueue) (ChatTurnReceipt, error) {
	m.calls++
	m.systemPrompt = req.Context.SystemPrompt
	m.userPrompt = req.Context.UserPrompt
	if m.block {
		<-ctx.Done()
		return ChatTurnReceipt{}, ctx.Err()
	}
	if m.err != nil {
		return ChatTurnReceipt{}, m.err
	}
	if m.tasks == nil {
		m.tasks = map[string]TaskState{}
	}
	result, _ := json.Marshal(map[string]string{"output": m.raw})
	tc := req.Context
	tc.CarrierChatSessionID = testCarrierChatSessionID
	raw, err := MarshalChatTurnContext(tc)
	if err != nil {
		return ChatTurnReceipt{}, err
	}
	m.tasks[req.TaskID] = TaskState{ID: req.TaskID, Status: "completed", Context: raw, Result: result}
	return ChatTurnReceipt{TaskID: req.TaskID, ChatSessionID: testCarrierChatSessionID}, nil
}

func (m *fakeModel) LoadTask(_ context.Context, taskID string) (TaskState, error) {
	if m.tasks != nil {
		if task, ok := m.tasks[taskID]; ok {
			return task, nil
		}
	}
	return TaskState{}, ErrTaskNotFound
}

func (m *fakeModel) CancelTask(_ context.Context, _ Actor, taskID string) error {
	if m.tasks != nil {
		if task, ok := m.tasks[taskID]; ok && task.Status != "completed" && task.Status != "failed" {
			task.Status = "cancelled"
			m.tasks[taskID] = task
		}
	}
	return nil
}

func mustUUID(t *testing.T, value string) pgtype.UUID {
	t.Helper()
	parsed, err := util.ParseUUID(value)
	if err != nil {
		t.Fatalf("parse uuid %q: %v", value, err)
	}
	return parsed
}

// workbenchStore is one requirement on a four-column flow: 客户调研 (a person),
// 材料确认 (the human gate before the squad takes over), PRD 草案 and 交互草案
// (the squad). It carries a material filename, an artifact, two dispatched
// sub-issues, a squad handoff and workbench-chat comments.
func workbenchStore(t *testing.T) *fakeStore {
	t.Helper()
	workspace := mustUUID(t, testWorkspaceID)
	user := mustUUID(t, testUserID)
	memberRow := mustUUID(t, testMemberID)
	project := mustUUID(t, testProjectID)
	workflow := mustUUID(t, testWorkflowID)
	issue := mustUUID(t, testIssueID)
	child := mustUUID(t, testChildID)
	otherChild := mustUUID(t, testOtherChild)
	agent := mustUUID(t, testAgentID)
	memberAgent := mustUUID(t, testMemberAgent)
	squad := mustUUID(t, testSquadID)

	steps := `[
		{"status_key":"research","handler":{"type":"member","id":"` + testUserID + `"},"instructions":"完成客户访谈并整理纪要"},
		{"status_key":"materials","handler":{"type":"member","id":"` + testUserID + `"},"instructions":"人工确认调研材料可信"},
		{"status_key":"prd","handler":{"type":"squad","id":"` + testSquadID + `"},"instructions":"PRD 角色把材料写成草案"},
		{"status_key":"ui","handler":{"type":"squad","id":"` + testSquadID + `"},"instructions":"交互设计角色产出交互草案"}
	]`

	return &fakeStore{
		member: &db.Member{ID: memberRow, WorkspaceID: workspace, UserID: user, Role: "member"},
		issue: &db.Issue{
			ID:          issue,
			WorkspaceID: workspace,
			Title:       "导出功能需求",
			Description: pgtype.Text{String: "支持列表导出，导出格式尚待确认。", Valid: true},
			Status:      "research",
			ProjectID:   project,
		},
		project: &db.Project{ID: project, WorkspaceID: workspace, WorkflowID: workflow},
		workflows: []db.IssueWorkflow{{
			ID:          workflow,
			WorkspaceID: workspace,
			Name:        "需求流程",
			Steps:       []byte(steps),
		}},
		statuses: []db.IssueStatus{
			{Key: "research", Name: "客户调研"},
			{Key: "materials", Name: "材料确认"},
			{Key: "prd", Name: "PRD 草案"},
			{Key: "ui", Name: "交互草案"},
			{Key: "in_progress", Name: "进行中"},
		},
		attachments: []db.Attachment{
			{
				IssueID:     issue,
				WorkspaceID: workspace,
				Filename:    "客户现场访谈.md",
				Url:         "https://files.internal/secret-interview-body",
			},
		},
		comments: []db.Comment{
			{
				IssueID:     issue,
				WorkspaceID: workspace,
				AuthorType:  "member",
				AuthorID:    user,
				Content:     "<!-- pipeline:artifact stage=research -->\n登记产物 [调研纪要](mention://doc/aaaaaaaa-0000-0000-0000-000000000000)",
			},
			{
				IssueID:     issue,
				WorkspaceID: workspace,
				AuthorType:  "member",
				AuthorID:    user,
				Content:     "/note <!-- workbench:chat role=user -->\n范围是否包含导出？",
			},
			{
				IssueID:     issue,
				WorkspaceID: workspace,
				AuthorType:  "member",
				AuthorID:    user,
				Content:     "/note <!-- workbench:chat role=assistant -->\n目前只覆盖列表导出。",
			},
			{
				IssueID:     issue,
				WorkspaceID: workspace,
				AuthorType:  "member",
				AuthorID:    user,
				Content:     "希望支持 CSV 导入。",
			},
		},
		children: []db.Issue{
			{
				ID:          child,
				WorkspaceID: workspace,
				Title:       "写 PRD 草案",
				Status:      "in_progress",
				Description: pgtype.Text{String: "<!-- collab:dispatch key=prd.squad.notes parent=" + testIssueID + " step=prd target=squad:" + testSquadID + " mode=now stage=1 -->", Valid: true},
			},
			{
				ID:          otherChild,
				WorkspaceID: workspace,
				Title:       "画交互稿",
				Status:      "in_progress",
				Description: pgtype.Text{String: "<!-- collab:dispatch key=ui.squad.notes parent=" + testIssueID + " step=ui target=squad:" + testSquadID + " mode=now stage=1 -->", Valid: true},
			},
		},
		handoffs: map[string][]db.ActivityLog{
			// Newest first, the way the query returns them.
			testChildID: {
				{
					ID:        mustUUID(t, "cccccccc-0000-0000-0000-000000000002"),
					IssueID:   child,
					ActorType: pgtype.Text{String: "agent", Valid: true},
					ActorID:   memberAgent,
					Action:    "squad_handoff",
					Details:   []byte(`{"squad_id":"` + testSquadID + `","kind":"member","to_type":"agent","to_id":"` + testAgentID + `"}`),
					CreatedAt: pgtype.Timestamptz{Time: time.Date(2026, 1, 2, 3, 4, 20, 0, time.UTC), Valid: true},
				},
				{
					ID:        mustUUID(t, "cccccccc-0000-0000-0000-000000000001"),
					IssueID:   child,
					ActorType: pgtype.Text{String: "agent", Valid: true},
					ActorID:   agent,
					Action:    "squad_handoff",
					Details:   []byte(`{"squad_id":"` + testSquadID + `","kind":"dispatch","to_type":"agent","to_id":"` + testMemberAgent + `"}`),
					CreatedAt: pgtype.Timestamptz{Time: time.Date(2026, 1, 2, 3, 4, 10, 0, time.UTC), Valid: true},
				},
			},
			testOtherChild: {{
				ID:        mustUUID(t, "cccccccc-0000-0000-0000-000000000003"),
				IssueID:   otherChild,
				ActorType: pgtype.Text{String: "agent", Valid: true},
				ActorID:   agent,
				Action:    "squad_handoff",
				Details:   []byte(`{"squad_id":"` + testSquadID + `","kind":"dispatch","to_type":"agent","to_id":"cccccccc-cccc-cccc-cccc-cccccccccccc"}`),
				CreatedAt: pgtype.Timestamptz{Time: time.Date(2026, 1, 2, 3, 4, 30, 0, time.UTC), Valid: true},
			}},
		},
		agents: []db.Agent{
			{ID: agent, WorkspaceID: workspace, Name: "方案 Leader"},
			{ID: memberAgent, WorkspaceID: workspace, Name: "PRD 角色"},
		},
		squads: []db.Squad{{ID: squad, WorkspaceID: workspace, Name: "方案交付小队", LeaderID: agent}},
		squadRows: []db.ListSquadMemberPreviewRowsRow{
			{SquadID: squad, MemberType: "agent", MemberID: agent, Role: "leader"},
			{SquadID: squad, MemberType: "agent", MemberID: memberAgent, Role: "prd"},
		},
		members: []db.ListMembersWithUserRow{{
			ID:          memberRow,
			WorkspaceID: workspace,
			UserID:      user,
			Role:        "member",
			UserName:    "张三",
		}},
	}
}

func callAssistant(t *testing.T, endpoint Endpoint, body any) *testutil.Response {
	t.Helper()
	actor := Actor{UserID: mustUUID(t, testUserID), WorkspaceID: mustUUID(t, testWorkspaceID)}
	req := testutil.JSONRequest(http.MethodPost, "/api/workbench/assistant", body)
	return testutil.Call(t, func(w http.ResponseWriter, r *http.Request) {
		endpoint.Reply(w, r, actor)
	}, req)
}

func question() map[string]string {
	return map[string]string{"issueId": testIssueID, "stageId": "prd", "message": "PRD 草案现在可以派发吗？"}
}

// An unconfigured deployment must degrade, not fail: the page falls back to
// the plain comment thread, and nothing is read beyond the membership check.
func TestReplyIsUnavailableWhenTheModelIsNotConfigured(t *testing.T) {
	store := workbenchStore(t)
	model := &fakeModel{enabled: false, raw: `{"reply":"不应被调用"}`}

	var out unavailableReply
	callAssistant(t, Endpoint{Store: store, Runner: model}, question()).
		Want(http.StatusOK).
		JSON(&out)

	if out.Available {
		t.Fatalf("available = true, want an unavailable answer when no model is configured")
	}
	if strings.TrimSpace(out.Reason) == "" {
		t.Fatal("reason is empty, want the page to be able to say why the assistant is unavailable")
	}
	if model.calls != 0 {
		t.Fatalf("model calls = %d, want none while the model is unconfigured", model.calls)
	}
	if len(store.reads) != 1 || store.reads[0] != "GetMemberByUserAndWorkspace" {
		t.Fatalf("reads = %v, want only the membership check before the availability answer", store.reads)
	}
}

// A nil model behaves like an unconfigured one rather than panicking.
func TestReplyIsUnavailableWhenTheModelIsMissing(t *testing.T) {
	store := workbenchStore(t)
	var out unavailableReply
	callAssistant(t, Endpoint{Store: store}, question()).
		Want(http.StatusOK).
		JSON(&out)
	if out.Available || strings.TrimSpace(out.Reason) == "" {
		t.Fatalf("response = %+v, want unavailable with a reason", out)
	}
}

// A non-member gets nothing at all: no context, no model call, and a 403.
func TestReplyRefusesACallerWhoIsNotAWorkspaceMember(t *testing.T) {
	store := workbenchStore(t)
	store.member = nil
	model := &fakeModel{enabled: true, raw: `{"reply":"不应被调用"}`}

	callAssistant(t, Endpoint{Store: store, Runner: model}, question()).
		Want(http.StatusForbidden)

	if model.calls != 0 {
		t.Fatalf("model calls = %d, want none for a caller who is not a member", model.calls)
	}
	if len(store.reads) != 1 || store.reads[0] != "GetMemberByUserAndWorkspace" {
		t.Fatalf("reads = %v, want only the membership check", store.reads)
	}
}

// A missing requirement issue is a 404 once membership is established.
func TestReplyReportsAMissingIssueAsNotFound(t *testing.T) {
	store := workbenchStore(t)
	store.issue = nil
	model := &fakeModel{enabled: true, raw: `{"reply":"不应被调用"}`}

	callAssistant(t, Endpoint{Store: store, Runner: model}, question()).
		Want(http.StatusNotFound)

	if model.calls != 0 {
		t.Fatalf("model calls = %d, want none when the issue is missing", model.calls)
	}
}

// An answer carries the reply, and the prompt carries the facts the server
// read itself: the requirement, its material filename, the chain, the selected
// stage's blocks, the comments and the conversation.
func TestReplyAnswersWithTheServerAssembledContext(t *testing.T) {
	store := workbenchStore(t)
	model := &fakeModel{enabled: true, raw: `{"reply":"可以派发 PRD 草案。"}`}

	var out availableReply
	response := callAssistant(t, Endpoint{Store: store, Runner: model}, question()).
		Want(http.StatusOK).
		JSON(&out)

	if !out.Available || out.Reply != "可以派发 PRD 草案。" {
		t.Fatalf("response = %+v, want an available answer carrying the reply: %s", out, response.Body.String())
	}

	prompt := model.userPrompt
	for _, want := range []string{
		"导出功能需求",
		"支持列表导出，导出格式尚待确认。",
		"客户现场访谈.md",
		"客户调研",
		"材料确认",
		"PRD 草案",
		"调研纪要",
		"范围是否包含导出？",
		"目前只覆盖列表导出。",
		"希望支持 CSV 导入。",
		"方案交付小队",
		"方案 Leader",
		"张三",
		"写 PRD 草案",
		"真实交接",
		"方案 Leader → PRD 角色",
		"PRD 角色 → 方案 Leader",
	} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("prompt does not carry %q:\n%s", want, prompt)
		}
	}
	// Attachment contents are never sent: only the filename is.
	if strings.Contains(prompt, "secret-interview-body") {
		t.Fatalf("prompt carries an attachment URL:\n%s", prompt)
	}
	// Another stage's sub-issue and its handoff stay out of this stage's block.
	for _, unwanted := range []string{"画交互稿", "cccccccc-cccc-cccc-cccc-cccccccccccc"} {
		if strings.Contains(prompt, unwanted) {
			t.Fatalf("prompt carries another stage's %q:\n%s", unwanted, prompt)
		}
	}
	// The query returns the newest pass first; the prompt reads them as a
	// sequence, so the leader's dispatch comes before the member's reply.
	dispatch := strings.Index(prompt, "方案 Leader → PRD 角色")
	reply := strings.Index(prompt, "PRD 角色 → 方案 Leader")
	if dispatch > reply {
		t.Fatalf("prompt lists the passes newest first:\n%s", prompt)
	}
	if model.systemPrompt != systemPrompt {
		t.Fatal("the model was not given the fixed server-side system prompt")
	}
	if strings.Contains(prompt, "/note") {
		t.Fatalf("prompt still carries the platform's note prefix:\n%s", prompt)
	}
	// The selected stage's blocks are printed for the selected stage only.
	if !strings.Contains(prompt, "【选中阶段】id=prd「PRD 草案」") {
		t.Fatalf("prompt does not identify the selected stage:\n%s", prompt)
	}
}

// A model that answers with something unusable degrades the chat instead of
// failing the request.
func TestReplyIsUnavailableWhenTheModelOutputCannotBeUsed(t *testing.T) {
	cases := map[string]struct {
		raw string
		err error
	}{
		"upstream failure": {err: errors.New("upstream refused")},
		"not json":         {raw: "抱歉，我无法回答。"},
		"no reply":         {raw: `{"reply": "  "}`},
		"wrong shape":      {raw: `{"answer": "可以"}`},
	}
	for name, testCase := range cases {
		t.Run(name, func(t *testing.T) {
			store := workbenchStore(t)
			model := &fakeModel{enabled: true, raw: testCase.raw, err: testCase.err}

			var out unavailableReply
			callAssistant(t, Endpoint{Store: store, Runner: model}, question()).
				Want(http.StatusOK).
				JSON(&out)

			if out.Available || strings.TrimSpace(out.Reason) == "" {
				t.Fatalf("response = %+v, want an unavailable answer with a reason", out)
			}
		})
	}
}

// A request the endpoint will not forward is refused before anything is read.
func TestReplyRejectsAnInvalidRequest(t *testing.T) {
	cases := map[string]map[string]string{
		"missing message": {"issueId": testIssueID, "message": "   "},
		"missing issue":   {"issueId": "   ", "message": "问题"},
		"non-uuid issue":  {"issueId": "not-a-uuid", "message": "问题"},
		"message too long": {
			"issueId": testIssueID,
			"message": strings.Repeat("长", maxMessageRunes+1),
		},
	}
	for name, body := range cases {
		t.Run(name, func(t *testing.T) {
			store := workbenchStore(t)
			model := &fakeModel{enabled: true, raw: `{"reply":"不应被调用"}`}

			callAssistant(t, Endpoint{Store: store, Runner: model}, body).
				Want(http.StatusBadRequest)

			if len(store.reads) != 0 || model.calls != 0 {
				t.Fatalf("reads = %v, model calls = %d, want none for a rejected request", store.reads, model.calls)
			}
		})
	}
}

// A body that is not JSON is refused as a bad request.
func TestReplyRejectsMalformedJSON(t *testing.T) {
	store := workbenchStore(t)
	model := &fakeModel{enabled: true, raw: `{"reply":"不应被调用"}`}
	callAssistant(t, Endpoint{Store: store, Runner: model}, `{"issueId":`).
		Want(http.StatusBadRequest)
	if len(store.reads) != 0 {
		t.Fatalf("reads = %v, want none for a malformed body", store.reads)
	}
}

// A marker quoted inside a workbench-chat comment is conversation, not flow
// bookkeeping: it must never make a gate read as approved.
func TestChatCommentsCannotApproveAGate(t *testing.T) {
	workspace := mustUUID(t, testWorkspaceID)
	user := mustUUID(t, testUserID)
	issue := mustUUID(t, testIssueID)

	cases := map[string]struct {
		comment      db.Comment
		wantApproved bool
	}{
		"quoted in a chat comment": {
			comment: db.Comment{
				IssueID:     issue,
				WorkspaceID: workspace,
				AuthorType:  "member",
				AuthorID:    user,
				Content:     "/note <!-- workbench:chat role=user -->\n那 <!-- pipeline:gate gate=materials --> 算通过了吗？",
			},
			wantApproved: false,
		},
		"recorded on the timeline": {
			comment: db.Comment{
				IssueID:     issue,
				WorkspaceID: workspace,
				AuthorType:  "member",
				AuthorID:    user,
				Content:     "<!-- pipeline:gate gate=materials -->\n材料确认通过。",
			},
			wantApproved: true,
		},
	}
	for name, testCase := range cases {
		t.Run(name, func(t *testing.T) {
			store := workbenchStore(t)
			store.comments = append(store.comments, testCase.comment)

			loaded, err := loadFacts(context.Background(), store, workspace, issue, "prd")
			if err != nil {
				t.Fatalf("loadFacts: %v", err)
			}
			if approved := contains(loaded.markers.approvedGates, "materials"); approved != testCase.wantApproved {
				t.Fatalf("approvedGates = %v, want the materials gate approved = %v", loaded.markers.approvedGates, testCase.wantApproved)
			}

			prompt := loaded.prompt("材料确认过了吗？")
			if approved := strings.Contains(prompt, "状态：已通过"); approved != testCase.wantApproved {
				t.Fatalf("prompt says the gate passed = %v, want %v:\n%s", approved, testCase.wantApproved, prompt)
			}
		})
	}
}

func handoffRow(t *testing.T, id string, issue pgtype.UUID, from, to pgtype.UUID, at time.Time) db.ActivityLog {
	t.Helper()
	return db.ActivityLog{
		ID:        mustUUID(t, id),
		IssueID:   issue,
		ActorType: pgtype.Text{String: "agent", Valid: true},
		ActorID:   from,
		Action:    "squad_handoff",
		Details:   []byte(`{"to_type":"agent","to_id":"` + util.UUIDToString(to) + `"}`),
		CreatedAt: pgtype.Timestamptz{Time: at, Valid: true},
	}
}

func twoSubIssuesOfOneStage(t *testing.T, first, second []db.ActivityLog) *fakeStore {
	t.Helper()
	store := workbenchStore(t)
	workspace := mustUUID(t, testWorkspaceID)
	child := mustUUID(t, testChildID)
	otherChild := mustUUID(t, testOtherChild)
	dispatch := pgtype.Text{String: "<!-- collab:dispatch key=prd.squad.notes parent=" + testIssueID + " step=prd target=squad:" + testSquadID + " mode=now stage=1 -->", Valid: true}

	store.children = []db.Issue{
		{ID: child, WorkspaceID: workspace, Title: "写 PRD 草案", Status: "in_progress", Description: dispatch},
		{ID: otherChild, WorkspaceID: workspace, Title: "补 PRD 附录", Status: "in_progress", Description: dispatch},
	}
	store.handoffs = map[string][]db.ActivityLog{
		testChildID:    first,
		testOtherChild: second,
	}
	return store
}

// Two sub-issues of the same stage hand the work back and forth, so their
// passes are one timeline: the prompt must read them in the order they
// happened, not one sub-issue's whole history followed by the next one's.
func TestPromptOrdersHandoffsAcrossSubIssuesByTime(t *testing.T) {
	child := mustUUID(t, testChildID)
	otherChild := mustUUID(t, testOtherChild)
	leader := mustUUID(t, testAgentID)
	prd := mustUUID(t, testMemberAgent)
	at := func(minute int) time.Time { return time.Date(2026, 1, 2, 3, 4, minute, 0, time.UTC) }

	store := twoSubIssuesOfOneStage(t,
		// Newest first, the way the query returns them.
		[]db.ActivityLog{
			handoffRow(t, "dddddddd-0000-0000-0000-000000000003", child, leader, mustUUID(t, "dddddddd-dddd-dddd-dddd-dddddddddddd"), at(30)),
			handoffRow(t, "dddddddd-0000-0000-0000-000000000001", child, leader, prd, at(10)),
		},
		[]db.ActivityLog{
			handoffRow(t, "dddddddd-0000-0000-0000-000000000002", otherChild, prd, leader, at(20)),
		},
	)
	model := &fakeModel{enabled: true, raw: `{"reply":"已经交接过了。"}`}

	callAssistant(t, Endpoint{Store: store, Runner: model}, question()).
		Want(http.StatusOK)

	prompt := model.userPrompt
	ordered := []string{
		"方案 Leader → PRD 角色（所在子任务「写 PRD 草案」",
		"PRD 角色 → 方案 Leader（所在子任务「补 PRD 附录」",
		"方案 Leader → dddddddd-dddd-dddd-dddd-dddddddddddd（所在子任务「写 PRD 草案」",
	}
	previous := -1
	for _, want := range ordered {
		index := strings.Index(prompt, want)
		if index < 0 {
			t.Fatalf("prompt does not carry %q:\n%s", want, prompt)
		}
		if index < previous {
			t.Fatalf("prompt lists the passes out of time order:\n%s", prompt)
		}
		previous = index
	}
}

// Two passes recorded at the same instant across two sub-issues have no time
// to order them by, so the older activity row still reads first.
func TestPromptBreaksHandoffTimeTiesByActivityRow(t *testing.T) {
	child := mustUUID(t, testChildID)
	otherChild := mustUUID(t, testOtherChild)
	leader := mustUUID(t, testAgentID)
	prd := mustUUID(t, testMemberAgent)
	sameInstant := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)

	store := twoSubIssuesOfOneStage(t,
		// The sub-issue read first carries the newer row.
		[]db.ActivityLog{
			handoffRow(t, "dddddddd-0000-0000-0000-000000000009", child, leader, prd, sameInstant),
		},
		[]db.ActivityLog{
			handoffRow(t, "dddddddd-0000-0000-0000-000000000002", otherChild, prd, leader, sameInstant),
		},
	)
	model := &fakeModel{enabled: true, raw: `{"reply":"已经交接过了。"}`}

	callAssistant(t, Endpoint{Store: store, Runner: model}, question()).
		Want(http.StatusOK)

	prompt := model.userPrompt
	older := strings.Index(prompt, "PRD 角色 → 方案 Leader（所在子任务「补 PRD 附录」")
	newer := strings.Index(prompt, "方案 Leader → PRD 角色（所在子任务「写 PRD 草案」")
	if older < 0 || newer < 0 {
		t.Fatalf("prompt does not carry both passes:\n%s", prompt)
	}
	if older > newer {
		t.Fatalf("prompt lists two passes of the same instant newest first:\n%s", prompt)
	}
}

// The page's stage set keeps every column that is not one of the five fixed
// statuses, in_progress and in_review included.
func TestChainKeepsTheColumnsThePageKeeps(t *testing.T) {
	workspace := mustUUID(t, testWorkspaceID)
	issue := mustUUID(t, testIssueID)

	store := workbenchStore(t)
	store.workflows[0].Steps = []byte(`[
		{"status_key":"backlog","handler":{"type":"none"}},
		{"status_key":"todo","handler":{"type":"none"}},
		{"status_key":"research","handler":{"type":"member","id":"` + testUserID + `"},"instructions":"完成客户访谈并整理纪要"},
		{"status_key":"in_progress","handler":{"type":"agent","id":"` + testAgentID + `"},"instructions":"进行中"},
		{"status_key":"in_review","handler":{"type":"agent","id":"` + testAgentID + `"},"instructions":"评审中"},
		{"status_key":"prd","handler":{"type":"squad","id":"` + testSquadID + `"},"instructions":"PRD 角色把材料写成草案"},
		{"status_key":"blocked","handler":{"type":"none"}},
		{"status_key":"done","handler":{"type":"none"}},
		{"status_key":"cancelled","handler":{"type":"none"}}
	]`)

	loaded, err := loadFacts(context.Background(), store, workspace, issue, "in_progress")
	if err != nil {
		t.Fatalf("loadFacts: %v", err)
	}

	want := []string{"research", "in_progress", "in_review", "prd"}
	if len(loaded.chain.Stages) != len(want) {
		t.Fatalf("stages = %v, want the page's stage set %v", loaded.chain.Stages, want)
	}
	for index, stage := range want {
		if loaded.chain.Stages[index] != stage {
			t.Fatalf("stages = %v, want the page's stage set %v", loaded.chain.Stages, want)
		}
	}
	for _, fixed := range []string{"backlog", "todo", "blocked", "done", "cancelled"} {
		if _, found := loaded.chain.row(fixed); found {
			t.Fatalf("chain carries the fixed column %q", fixed)
		}
	}
	if loaded.selectedStageID != "in_progress" {
		t.Fatalf("selectedStageID = %q, want the selected in_progress column", loaded.selectedStageID)
	}
}

func TestParseModelReply(t *testing.T) {
	if reply, ok := parseModelReply(`{"reply":"  可以派发。  "}`); !ok || reply != "可以派发。" {
		t.Fatalf("parseModelReply = %q, %v; want trimmed reply", reply, ok)
	}
	for _, raw := range []string{"not json", `{"reply":""}`, `{"reply":"   "}`, `[]`} {
		if _, ok := parseModelReply(raw); ok {
			t.Fatalf("parseModelReply(%q) = ok, want false", raw)
		}
	}
}

func TestReplyReportsSubmitTimeoutAsStructuredUnavailable(t *testing.T) {
	store := workbenchStore(t)
	model := &fakeModel{enabled: true, block: true}

	var out unavailableReply
	callAssistant(t, Endpoint{Store: store, Runner: model, SubmitTimeout: 20 * time.Millisecond}, question()).
		Want(http.StatusOK).
		JSON(&out)

	if out.Available || out.Reason != ReasonAssistantSubmitTimeout || !out.Retryable {
		t.Fatalf("response = %+v, want retryable %q", out, ReasonAssistantSubmitTimeout)
	}
}

func TestProjectReplyReportsSubmitTimeoutAsStructuredUnavailable(t *testing.T) {
	store := projectWorkbenchStore(t)
	model := &fakeModel{enabled: true, block: true}

	var out unavailableReply
	callAssistant(t, Endpoint{Store: store, Runner: model, SubmitTimeout: 20 * time.Millisecond}, projectQuestion()).
		Want(http.StatusOK).
		JSON(&out)

	if out.Available || out.Reason != ReasonAssistantSubmitTimeout || !out.Retryable {
		t.Fatalf("response = %+v, want retryable %q", out, ReasonAssistantSubmitTimeout)
	}
}
