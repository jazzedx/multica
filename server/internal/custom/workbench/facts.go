package workbench

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// collabWorkflowName mirrors STATION_WORKFLOW_NAME in
// packages/custom-requirements/model.ts: the nine-station workflow the
// workbench page reads when a project binds no workflow of its own.
const collabWorkflowName = "人机协作研发流水线"

// maxTurnRunes caps one conversation turn in the prompt. The timeline is
// context, not the question: a single long comment must not crowd out the
// facts the answer depends on.
const maxTurnRunes = 1000

// maxDescriptionRunes caps the requirement body quoted to the model. The
// research brief and its open questions live there, so the cap is wide enough
// to carry it while staying far below a document dump.
const maxDescriptionRunes = 6000

// timelineLimit is how many ordinary requirement comments the model sees.
const timelineLimit = 10

// handoffHistoryLimit caps how many handoff records one sub-task contributes.
// It is the window the platform's own handoff guards read, so the assistant
// sees the passes the platform acted on.
const handoffHistoryLimit = 50

// notePrefix is the platform's marker for a comment that must never trigger an
// agent run. The workbench posts its chat with it.
const notePrefix = "/note"

// builtInStatuses are the statuses with a fixed place at the ends of a
// workflow, so the page's workflowMiddleKeys
// (packages/core/issue-workflows/queries.ts) leaves them out of a workflow's
// middle columns. None of them is a business step, so none of them appears on
// the main chain. Every other column a workflow lists is a stage or a gate
// there, in_progress and in_review included.
var builtInStatuses = map[string]bool{
	"backlog":   true,
	"todo":      true,
	"blocked":   true,
	"done":      true,
	"cancelled": true,
}

// workflowStep is one stored column of a workflow, in board order. The steps
// are persisted as JSON, so the shape is decoded here rather than imported
// from the upstream package that owns it.
type workflowStep struct {
	StatusKey string `json:"status_key"`
	Handler   struct {
		Type string `json:"type"`
		ID   string `json:"id"`
	} `json:"handler"`
	Instructions string `json:"instructions"`
}

// handlerRefOf maps a stored handoff to the workbench's handler reference.
// Platform-dynamic handlers (none, project lead, creator) name no roster
// entry, so they read as unconfigured rather than as a made-up person.
func handlerRefOf(step workflowStep) *HandlerRef {
	switch step.Handler.Type {
	case "member", "agent", "squad":
	default:
		return nil
	}
	id := strings.TrimSpace(step.Handler.ID)
	if id == "" {
		return nil
	}
	return &HandlerRef{Kind: step.Handler.Type, ID: id}
}

// chainRow is one column of the main chain: a stage, or the gate that follows
// one.
type chainRow struct {
	ID      string
	Title   string
	Summary string
	Handler *HandlerRef
	IsGate  bool
}

// chain is the main chain the page draws, derived from the workflow's columns
// the same way the page derives it: a person-handled column that is the last
// human checkpoint before an agent takes over is the flow's gate.
type chain struct {
	Rows        []chainRow
	Stages      []string
	GateAfter   map[string]string
	GateUnlocks map[string][]string
}

func (c chain) isStage(id string) bool {
	for _, stage := range c.Stages {
		if stage == id {
			return true
		}
	}
	return false
}

// stageOrder is a stage's place on the main chain, and false when the chain
// does not hold it. The page compares stage orders the same way.
func (c chain) stageOrder(id string) (int, bool) {
	for index, stage := range c.Stages {
		if stage == id {
			return index, true
		}
	}
	return 0, false
}

func (c chain) row(id string) (chainRow, bool) {
	for _, row := range c.Rows {
		if row.ID == id {
			return row, true
		}
	}
	return chainRow{}, false
}

// gateFor returns the gate that follows a stage, if the chain has one.
func (c chain) gateFor(stageID string) (chainRow, bool) {
	for _, row := range c.Rows {
		if row.IsGate && c.GateAfter[row.ID] == stageID {
			return row, true
		}
	}
	return chainRow{}, false
}

// buildChain reads the main chain out of a workflow's stored columns.
func buildChain(steps []workflowStep, statusNames map[string]string) chain {
	rows := make([]chainRow, 0, len(steps))
	for _, step := range steps {
		if builtInStatuses[step.StatusKey] {
			continue
		}
		title := strings.TrimSpace(statusNames[step.StatusKey])
		if title == "" {
			title = step.StatusKey
		}
		rows = append(rows, chainRow{
			ID:      step.StatusKey,
			Title:   title,
			Summary: firstLine(step.Instructions),
			Handler: handlerRefOf(step),
		})
	}

	built := chain{GateAfter: map[string]string{}, GateUnlocks: map[string][]string{}}
	gates := gateIndexes(rows)
	stageOfRow := map[int]string{}
	for index, row := range rows {
		if gates[index] {
			rows[index].IsGate = true
			continue
		}
		stageOfRow[index] = row.ID
		built.Stages = append(built.Stages, row.ID)
	}
	for index := range rows {
		if !gates[index] {
			continue
		}
		after := ""
		for before := 0; before < index; before++ {
			if id, ok := stageOfRow[before]; ok {
				after = id
			}
		}
		var unlocks []string
		for next := index + 1; next < len(rows); next++ {
			if id, ok := stageOfRow[next]; ok {
				unlocks = append(unlocks, id)
			}
		}
		if after == "" || len(unlocks) == 0 {
			continue
		}
		built.GateAfter[rows[index].ID] = after
		built.GateUnlocks[rows[index].ID] = unlocks
	}
	built.Rows = rows
	return built
}

// gateIndexes marks the person-handled columns that are the last human
// checkpoint before an agent takes over. A person step followed by another
// person step is a stage, not a gate.
func gateIndexes(rows []chainRow) map[int]bool {
	indexes := map[int]bool{}
	for index := 1; index < len(rows); index++ {
		handler := rows[index].Handler
		if handler == nil || handler.Kind != "member" {
			continue
		}
		if index+1 >= len(rows) {
			continue
		}
		next := rows[index+1].Handler
		if next == nil || next.Kind == "member" {
			continue
		}
		configured := false
		for _, before := range rows[:index] {
			if before.Handler != nil {
				configured = true
				break
			}
		}
		if !configured {
			continue
		}
		indexes[index] = true
	}
	return indexes
}

func firstLine(text string) string {
	for _, line := range strings.Split(text, "\n") {
		if trimmed := strings.TrimSpace(line); trimmed != "" {
			return trimmed
		}
	}
	return ""
}

// directory names the workspace's agents, squads and people, so the prompt can
// say who is who.
type directory struct {
	agents       map[string]string
	squads       map[string]string
	leaders      map[string]string
	squadMembers map[string][]squadMember
	// members lists people by member row, the id the page names them by.
	members map[string]string
	// memberLookup resolves a person by either id: a workflow's member handler
	// stores the account id while the page uses the member row.
	memberLookup map[string]string
}

type squadMember struct {
	kind string
	id   string
	name string
	role string
}

func (d directory) nameOf(ref *HandlerRef) string {
	if ref == nil {
		return ""
	}
	switch ref.Kind {
	case "agent":
		return d.agents[ref.ID]
	case "squad":
		return d.squads[ref.ID]
	case "member":
		return d.memberLookup[ref.ID]
	}
	return ""
}

// label is how the prompt names a handler: what it is, then its name.
func (d directory) label(ref *HandlerRef) string {
	if ref == nil {
		return "尚未配置处理者"
	}
	name := d.nameOf(ref)
	if name == "" {
		name = ref.ID
	}
	switch ref.Kind {
	case "agent":
		return fmt.Sprintf("智能体「%s」(agent:%s)", name, ref.ID)
	case "squad":
		return fmt.Sprintf("小队「%s」(squad:%s)", name, ref.ID)
	case "member":
		return fmt.Sprintf("人员「%s」(member:%s)", name, ref.ID)
	}
	return name
}

// taskFact is one sub-issue a stage dispatched.
type taskFact struct {
	title  string
	status string
	target string
}

// handoffFact is one squad handoff recorded inside a sub-issue the selected
// stage dispatched: who passed the work to whom, and which sub-issue it
// happened in. The activity row carries no run status of its own, so the
// status is the sub-issue's. createdAt and rowID are the activity row's own
// time and id: they are what orders the passes of every sub-issue into one
// sequence, and they are never rendered.
type handoffFact struct {
	from      string
	to        string
	task      string
	status    string
	createdAt time.Time
	rowID     pgtype.UUID
}

// chatTurn is one message of the requirement conversation.
type chatTurn struct {
	role   string
	author string
	text   string
}

// facts is everything the endpoint read for one question.
type facts struct {
	issueID          pgtype.UUID
	projectID        pgtype.UUID
	projectTitle     string
	issueTitle       string
	issueDescription string
	issueStatus      string
	materials        []string
	chain            chain
	markers          rootMarkers
	directory        directory
	tasks            map[string][]taskFact
	// handoffs are the passes recorded inside the sub-issues the selected
	// stage dispatched, in time order across all of those sub-issues. Each
	// sub-issue contributes at most its own newest handoffHistoryLimit rows,
	// so a sub-issue with a longer history is represented by its tail.
	handoffs        []handoffFact
	// conversation is the workbench-chat history, oldest first.
	conversation []chatTurn
	// timeline is the newest ordinary requirement comments, oldest first.
	timeline        []chatTurn
	commentContents []string
	currentStageID  string
	selectedStageID string
}

// loadFacts reads the workbench context for one question. The issue must
// belong to the workspace; a missing issue surfaces as pgx.ErrNoRows so the
// endpoint can answer 404. A project the issue names but the workspace does
// not hold is not an error — it simply means the issue has no flow yet.
func loadFacts(ctx context.Context, store Store, workspaceID, issueID pgtype.UUID, selectedStageID string) (facts, error) {
	issue, err := store.GetIssueInWorkspace(ctx, db.GetIssueInWorkspaceParams{ID: issueID, WorkspaceID: workspaceID})
	if err != nil {
		return facts{}, err
	}

	statuses, err := store.ListIssueStatusEntries(ctx, db.ListIssueStatusEntriesParams{WorkspaceID: workspaceID, IncludeArchived: true})
	if err != nil {
		return facts{}, err
	}
	statusNames := make(map[string]string, len(statuses))
	for _, status := range statuses {
		statusNames[status.Key] = status.Name
	}

	workflows, err := store.ListIssueWorkflows(ctx, workspaceID)
	if err != nil {
		return facts{}, err
	}
	var project db.Project
	if issue.ProjectID.Valid {
		project, err = store.GetProjectInWorkspace(ctx, db.GetProjectInWorkspaceParams{ID: issue.ProjectID, WorkspaceID: workspaceID})
		if err != nil && !isNoRows(err) {
			return facts{}, err
		}
	}

	comments, err := store.ListCommentsForIssue(ctx, db.ListCommentsForIssueParams{
		IssueID:     issue.ID,
		WorkspaceID: workspaceID,
		Limit:       markerCommentLimit,
	})
	if err != nil {
		return facts{}, err
	}
	attachments, err := store.ListAttachmentsByIssue(ctx, db.ListAttachmentsByIssueParams{
		IssueID:     issue.ID,
		WorkspaceID: workspaceID,
	})
	if err != nil {
		return facts{}, err
	}
	children, err := store.ListChildIssues(ctx, issue.ID)
	if err != nil {
		return facts{}, err
	}
	agents, err := store.ListAgents(ctx, workspaceID)
	if err != nil {
		return facts{}, err
	}
	squads, err := store.ListSquads(ctx, workspaceID)
	if err != nil {
		return facts{}, err
	}
	squadRows, err := store.ListSquadMemberPreviewRows(ctx, workspaceID)
	if err != nil {
		return facts{}, err
	}
	members, err := store.ListMembersWithUser(ctx, workspaceID)
	if err != nil {
		return facts{}, err
	}

	loaded := facts{
		issueID:          issue.ID,
		projectID:        issue.ProjectID,
		projectTitle:     project.Title,
		issueTitle:       issue.Title,
		issueDescription: truncate(strings.TrimSpace(issue.Description.String), maxDescriptionRunes),
		issueStatus:      statusName(statusNames, issue.Status),
		directory:        newDirectory(agents, squads, squadRows, members),
		tasks:            map[string][]taskFact{},
		materials:        make([]string, 0, len(attachments)),
	}
	for _, attachment := range attachments {
		if name := strings.TrimSpace(attachment.Filename); name != "" {
			loaded.materials = append(loaded.materials, name)
		}
	}
	loaded.chain = buildChain(decodeWorkflowSteps(pickWorkflow(workflows, project)), statusNames)
	if loaded.chain.isStage(selectedStageID) {
		loaded.selectedStageID = selectedStageID
	}

	contents := make([]string, 0, len(comments))
	for _, comment := range comments {
		if comment.DeletedAt.Valid {
			continue
		}
		loaded.commentContents = append(loaded.commentContents, comment.Content)
		// A workbench-chat or analysis-session comment is conversation, not
		// flow bookkeeping: a marker quoted inside a question or an answer
		// must never move the flow's state.
		if _, isChat := chatRole(comment.Content); isChat {
			continue
		}
		if strings.Contains(comment.Content, "analysis:session") ||
			strings.Contains(comment.Content, "analysis:decision") {
			continue
		}
		contents = append(contents, comment.Content)
		if hasNotePrefix(comment.Content) {
			continue
		}
		text := truncate(stripMarkers(comment.Content), maxTurnRunes)
		if text == "" {
			continue
		}
		author := loaded.directory.nameOf(&HandlerRef{
			Kind: comment.AuthorType,
			ID:   util.UUIDToString(comment.AuthorID),
		})
		loaded.timeline = append(loaded.timeline, chatTurn{role: chatRoleUser, author: author, text: text})
	}
	if len(loaded.timeline) > timelineLimit {
		loaded.timeline = loaded.timeline[len(loaded.timeline)-timelineLimit:]
	}
	loaded.markers = readRootMarkers(contents)
	loaded.conversation = conversationOf(comments, loaded.directory)

	for _, child := range children {
		if child.WorkspaceID != workspaceID {
			continue
		}
		record, ok := parseDispatchRecord(child.Description.String)
		if !ok {
			continue
		}
		loaded.tasks[record.step] = append(loaded.tasks[record.step], taskFact{
			title:  child.Title,
			status: statusName(statusNames, child.Status),
			target: loaded.directory.label(&HandlerRef{Kind: record.targetKind, ID: record.targetID}),
		})
		if record.step != loaded.selectedStageID {
			continue
		}
		handoffs, err := loadHandoffs(ctx, store, child, loaded.directory, statusNames)
		if err != nil {
			return facts{}, err
		}
		loaded.handoffs = append(loaded.handoffs, handoffs...)
	}
	// Each sub-issue is read on its own, so the passes collected above are
	// grouped by sub-issue. They are one timeline for the stage, so they are
	// put in time order here rather than read sub-issue by sub-issue.
	sortHandoffs(loaded.handoffs)

	loaded.currentStageID = loaded.chain.currentStage(issue.Status, loaded.markers)
	return loaded, nil
}

// sortHandoffs orders the passes by the time the activity row was recorded,
// oldest first. Two rows recorded at the same instant are ordered by their
// activity row id, so the same facts always render the same prompt.
func sortHandoffs(handoffs []handoffFact) {
	sort.SliceStable(handoffs, func(i, j int) bool {
		if !handoffs[i].createdAt.Equal(handoffs[j].createdAt) {
			return handoffs[i].createdAt.Before(handoffs[j].createdAt)
		}
		return bytes.Compare(handoffs[i].rowID.Bytes[:], handoffs[j].rowID.Bytes[:]) < 0
	})
}

// handoffDetails is the part of a squad_handoff activity row's details this
// package reads, named as the platform's own handoff guards name it.
type handoffDetails struct {
	ToType string `json:"to_type"`
	ToID   string `json:"to_id"`
}

// loadHandoffs reads the passes recorded on one dispatched sub-issue, at most
// the newest handoffHistoryLimit of them. The query returns the newest rows
// first and they are walked backwards, so the passes of this one sub-issue are
// oldest first; ordering them against the passes of the other sub-issues is
// the caller's job. A row whose details cannot be read is skipped rather than
// guessed at.
func loadHandoffs(ctx context.Context, store Store, child db.Issue, names directory, statusNames map[string]string) ([]handoffFact, error) {
	rows, err := store.ListRecentSquadHandoffs(ctx, db.ListRecentSquadHandoffsParams{IssueID: child.ID, RowLimit: handoffHistoryLimit})
	if err != nil {
		return nil, err
	}
	status := statusName(statusNames, child.Status)
	handoffs := make([]handoffFact, 0, len(rows))
	for index := len(rows) - 1; index >= 0; index-- {
		row := rows[index]
		var details handoffDetails
		if json.Unmarshal(row.Details, &details) != nil || details.ToID == "" {
			continue
		}
		from := util.UUIDToString(row.ActorID)
		if name := names.nameOf(&HandlerRef{Kind: row.ActorType.String, ID: from}); name != "" {
			from = name
		}
		to := details.ToID
		if name := names.nameOf(&HandlerRef{Kind: details.ToType, ID: to}); name != "" {
			to = name
		}
		handoffs = append(handoffs, handoffFact{
			from:      from,
			to:        to,
			task:      child.Title,
			status:    status,
			createdAt: row.CreatedAt.Time,
			rowID:     row.ID,
		})
	}
	return handoffs, nil
}

// currentStage is where the requirement stands: the stage its status names,
// the stage a gate status follows, or else the last step a person recorded.
func (c chain) currentStage(statusKey string, markers rootMarkers) string {
	if c.isStage(statusKey) {
		return statusKey
	}
	if after, ok := c.GateAfter[statusKey]; ok {
		return after
	}
	if c.isStage(markers.currentStep) {
		return markers.currentStep
	}
	return ""
}

// pickWorkflow resolves the flow the issue runs on: the one its project binds,
// else the workspace's requirement flow by name. The platform's Default board
// is never a requirement flow.
func pickWorkflow(workflows []db.IssueWorkflow, project db.Project) db.IssueWorkflow {
	var named *db.IssueWorkflow
	for i := range workflows {
		workflow := workflows[i]
		if workflow.IsDefault {
			continue
		}
		if project.WorkflowID.Valid && workflow.ID == project.WorkflowID {
			return workflow
		}
		if named == nil && workflow.Name == collabWorkflowName {
			named = &workflows[i]
		}
	}
	if named != nil {
		return *named
	}
	return db.IssueWorkflow{}
}

// decodeWorkflowSteps reads a workflow's stored columns. A workflow whose
// steps cannot be decoded reads as no flow rather than as a broken one.
func decodeWorkflowSteps(workflow db.IssueWorkflow) []workflowStep {
	if len(workflow.Steps) == 0 {
		return nil
	}
	var steps []workflowStep
	if err := json.Unmarshal(workflow.Steps, &steps); err != nil {
		return nil
	}
	return steps
}

func newDirectory(agents []db.Agent, squads []db.Squad, squadRows []db.ListSquadMemberPreviewRowsRow, members []db.ListMembersWithUserRow) directory {
	built := directory{
		agents:       map[string]string{},
		squads:       map[string]string{},
		leaders:      map[string]string{},
		squadMembers: map[string][]squadMember{},
		members:      map[string]string{},
		memberLookup: map[string]string{},
	}
	for _, agent := range agents {
		built.agents[util.UUIDToString(agent.ID)] = agent.Name
	}
	for _, squad := range squads {
		id := util.UUIDToString(squad.ID)
		built.squads[id] = squad.Name
		built.leaders[id] = util.UUIDToString(squad.LeaderID)
	}
	for _, member := range members {
		rowID := util.UUIDToString(member.ID)
		built.members[rowID] = member.UserName
		built.memberLookup[rowID] = member.UserName
		built.memberLookup[util.UUIDToString(member.UserID)] = member.UserName
	}
	for _, row := range squadRows {
		squadID := util.UUIDToString(row.SquadID)
		ref := HandlerRef{Kind: row.MemberType, ID: util.UUIDToString(row.MemberID)}
		built.squadMembers[squadID] = append(built.squadMembers[squadID], squadMember{
			kind: row.MemberType,
			id:   ref.ID,
			name: built.nameOf(&ref),
			role: row.Role,
		})
	}
	return built
}

// conversationOf keeps the newest workbench-chat comments, oldest first. A
// comment that carries no chat marker is timeline, not conversation.
func conversationOf(comments []db.Comment, names directory) []chatTurn {
	var turns []chatTurn
	for _, comment := range comments {
		if comment.DeletedAt.Valid {
			continue
		}
		role, ok := chatRole(comment.Content)
		if !ok {
			continue
		}
		turns = append(turns, chatTurn{
			role:   role,
			author: names.nameOf(&HandlerRef{Kind: comment.AuthorType, ID: util.UUIDToString(comment.AuthorID)}),
			text:   truncate(stripNotePrefix(stripMarkers(comment.Content)), maxTurnRunes),
		})
	}
	if len(turns) > conversationLimit {
		turns = turns[len(turns)-conversationLimit:]
	}
	return turns
}

// stripMarkers removes the machine markers from a comment so the model reads
// the sentence a person wrote, not the bookkeeping around it.
func stripMarkers(content string) string {
	for _, pattern := range []*regexp.Regexp{
		chatMarker, stepMarker, acceptMarker, gateMarker, artifactMarker,
		returnMarker, resolveReturnMarker, dispatchMarker,
	} {
		content = pattern.ReplaceAllString(content, "")
	}
	content = regexp.MustCompile(`<!--[\s\S]*?-->`).ReplaceAllString(content, "")
	return strings.TrimSpace(content)
}

// hasNotePrefix reports whether content carries the platform's human-only
// note prefix as its first token.
func hasNotePrefix(content string) bool {
	trimmed := strings.TrimLeft(content, " \t\r\n")
	if len(trimmed) < len(notePrefix) || !strings.EqualFold(trimmed[:len(notePrefix)], notePrefix) {
		return false
	}
	if len(trimmed) == len(notePrefix) {
		return true
	}
	return unicode.IsSpace(rune(trimmed[len(notePrefix)]))
}

// stripNotePrefix drops the platform's human-only note prefix. A workbench
// message is posted with it so that chatting never starts an agent run, and
// the platform stores it with the comment, so the model would otherwise read
// it as part of the sentence.
func stripNotePrefix(text string) string {
	trimmed := strings.TrimLeft(text, " \t\r\n")
	if len(trimmed) < len(notePrefix) || !strings.EqualFold(trimmed[:len(notePrefix)], notePrefix) {
		return trimmed
	}
	rest := trimmed[len(notePrefix):]
	if rest == "" {
		return ""
	}
	if !unicode.IsSpace(rune(rest[0])) {
		return trimmed
	}
	return strings.TrimSpace(rest)
}

func truncate(text string, limit int) string {
	runes := []rune(text)
	if len(runes) <= limit {
		return text
	}
	return string(runes[:limit]) + "…"
}

func statusName(statusNames map[string]string, key string) string {
	if name := strings.TrimSpace(statusNames[key]); name != "" {
		return name
	}
	return key
}

func isNoRows(err error) bool { return errors.Is(err, pgx.ErrNoRows) }
