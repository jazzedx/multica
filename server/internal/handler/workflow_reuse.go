package handler

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/issueworkflow"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/protocol"
)

// The client supplies only target settings and reviewed text. Roles, routes,
// skills and ownership are resolved from the saved workflow on the server.
type workflowReuseRequest struct {
	RequestID         string            `json:"request_id"`
	UpdatedAt         string            `json:"updated_at"`
	Title             string            `json:"title"`
	Repository        string            `json:"repository"`
	Ref               string            `json:"ref"`
	RuntimeID         string            `json:"runtime_id"`
	Model             string            `json:"model"`
	ServerID          string            `json:"server_id"` // "none" explicitly disables deployment
	Service           string            `json:"service"`
	Reviewed          bool              `json:"reviewed"`
	AgentInstructions map[string]string `json:"agent_instructions"`
	StepInstructions  map[string]string `json:"step_instructions"`
}

type workflowReuseResult struct {
	ProjectID  string            `json:"project_id"`
	WorkflowID string            `json:"workflow_id"`
	Agents     map[string]string `json:"agents"`
}

func (h *Handler) ReuseIssueWorkflow(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	ws := h.resolveWorkspaceID(r)
	m, ok := h.requireWorkspaceMember(w, r, ws, "workspace not found")
	if !ok {
		return
	}
	if isMachineCredentialActor(r) || !roleAllowed(m.Role, "member", "admin", "owner") {
		writeError(w, 403, "human workspace member required")
		return
	}
	source, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "id"), "workflow id")
	if !ok {
		return
	}
	var in workflowReuseRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2<<20))
	dec.DisallowUnknownFields()
	if dec.Decode(&in) != nil {
		writeError(w, 400, "invalid reuse request")
		return
	}
	id, ok := parseUUIDOrBadRequest(w, in.RequestID, "request_id")
	if !ok {
		return
	}
	in.Title = strings.TrimSpace(in.Title)
	in.Ref = strings.TrimSpace(in.Ref)
	if !in.Reviewed || !safeReuseText(in.Title) || !safeReuseText(in.Ref) || in.Title == "" || in.Ref == "" || in.Repository == "" || in.ServerID == "" || strings.ContainsAny(in.Title, "\r\n\x00") {
		writeError(w, 400, "review the workflow and provide project, repository, ref and deployment settings")
		return
	}
	runtimeID, ok := parseUUIDOrBadRequest(w, in.RuntimeID, "runtime_id")
	if !ok {
		return
	}
	ref, _ := json.Marshal(githubRepoRef{URL: in.Repository, Ref: in.Ref})
	ref, err := validateGithubRepoRef(ref)
	url, safe := repositoryURL(in.Repository)
	if err != nil || !safe || url.Scheme == "ssh" {
		writeError(w, 400, "choose a credential-free HTTP(S) repository and valid Git ref")
		return
	}

	tx, err := h.TxStarter.Begin(ctx)
	if err != nil {
		writeError(w, 500, "cannot start workflow reuse")
		return
	}
	defer tx.Rollback(ctx)
	q := h.Queries.WithTx(tx)
	if _, err = q.LockWorkspaceForChatSessionCreate(ctx, m.WorkspaceID); err != nil {
		writeError(w, 404, "workspace unavailable")
		return
	}
	if !reserveWorkflowReuse(w, r, tx, m, id, source, in) {
		return
	}
	if !h.checkReuseRepository(w, r, q, m, in.Repository) {
		return
	}
	target, ok := reuseDeployment(w, r, tx, m.WorkspaceID, in)
	if !ok {
		return
	}
	steps, sources, ok := h.reuseWorkflowSources(w, r, q, m, source, in)
	if !ok {
		return
	}
	rt, err := q.LockAgentRuntimeForAccessChange(ctx, runtimeID)
	if err != nil || rt.WorkspaceID != m.WorkspaceID || !h.canUseRuntimeForAgent(r, m, rt) {
		writeError(w, 403, "runtime unavailable")
		return
	}
	if rt.Status != "online" || rt.Provider == "qoder_cloud" {
		writeError(w, 400, "choose an online runtime supporting local agent definitions")
		return
	}
	if in.Model != "" {
		catalog, _ := h.currentModelCatalog(ctx, rt.ID.String(), rt.Provider)
		if catalog == nil || !catalog.Supported || !slices.ContainsFunc(catalog.Models, func(model ModelEntry) bool { return model.ID == in.Model }) {
			writeError(w, 400, "choose a supported target model or the runtime default")
			return
		}
	}
	result := workflowReuseResult{Agents: map[string]string{}}
	var copies []db.Agent
	for i, s := range steps {
		if s.Handler.Type != issueworkflow.HandlerAgent {
			continue
		}
		key := s.Handler.ID
		if _, found := result.Agents[key]; !found {
			a, err := copyWorkflowAgent(r, q, m, rt, sources[key], in, target)
			if err != nil {
				reuseWriteError(w, err)
				return
			}
			copies = append(copies, a)
			result.Agents[key] = a.ID.String()
		}
		steps[i].Handler.ID = result.Agents[key]
	}
	// Also rebind concrete references in the handoff instructions.
	for i := range steps {
		steps[i].Instructions = remapAgentRefs(steps[i].Instructions, result.Agents)
	}
	for i, a := range copies {
		text := remapAgentRefs(a.Instructions, result.Agents)
		if text != a.Instructions {
			if _, err = tx.Exec(ctx, `UPDATE agent SET instructions=$1 WHERE workspace_id=$2 AND id=$3`, text, m.WorkspaceID, a.ID); err != nil {
				reuseWriteError(w, err)
				return
			}
			copies[i].Instructions = text
		}
	}
	name, description, steps := issueworkflow.Normalize(in.Title, "", steps)
	catalog, err := h.workflowStatusCatalog(ctx, q, m.WorkspaceID)
	if err != nil {
		writeError(w, 500, "cannot read status catalog")
		return
	}
	if err = issueworkflow.Validate(name, description, steps, false, catalog); err != nil {
		writeError(w, 400, err.Error())
		return
	}
	raw, err := issueworkflow.EncodeSteps(steps)
	if err != nil {
		reuseWriteError(w, err)
		return
	}
	wf, err := q.CreateIssueWorkflow(ctx, db.CreateIssueWorkflowParams{WorkspaceID: m.WorkspaceID, OwnerID: m.UserID, Name: name, Description: description, Steps: raw, InitialStatusKey: issueworkflow.StartStatus})
	if err != nil {
		reuseWriteError(w, err)
		return
	}
	human := pgtype.Text{String: "member", Valid: true}
	project, err := q.CreateProject(ctx, db.CreateProjectParams{
		WorkspaceID: m.WorkspaceID, Title: in.Title, WorkflowID: wf.ID, Status: "planned", Priority: "none",
		CreatorType: human, CreatorID: m.UserID, LeadType: human, LeadID: m.UserID, Description: pgtype.Text{String: target, Valid: true},
	})
	if err != nil {
		reuseWriteError(w, err)
		return
	}
	resource, err := q.CreateProjectResource(ctx, db.CreateProjectResourceParams{WorkspaceID: m.WorkspaceID, ProjectID: project.ID, CreatedBy: m.UserID, ResourceType: "github_repo", ResourceRef: ref})
	if err != nil {
		reuseWriteError(w, err)
		return
	}
	result.WorkflowID = wf.ID.String()
	result.ProjectID = project.ID.String()
	payload, _ := json.Marshal(result)
	if _, err = tx.Exec(ctx, `UPDATE workflow_reuse SET result=$4 WHERE workspace_id=$1 AND user_id=$2 AND request_id=$3`, m.WorkspaceID, m.UserID, id, payload); err != nil {
		reuseWriteError(w, err)
		return
	}
	if err = tx.Commit(ctx); err != nil {
		writeError(w, 500, "retry with the same request_id")
		return
	}
	for _, a := range copies {
		h.TaskService.ReconcileAgentStatus(ctx, a.ID)
		if updated, err := h.Queries.GetAgent(ctx, a.ID); err == nil {
			a = updated
		}
		h.publish(protocol.EventAgentCreated, ws, "member", m.UserID.String(), map[string]any{"agent": broadcastAgentResponse(h.agentToResponse(a))})
	}
	h.publishIssueWorkflowChanged(ws, m, "created")
	resp := projectToResponse(project)
	resp.ResourceCount = 1
	h.publish(protocol.EventProjectCreated, ws, "member", m.UserID.String(), map[string]any{"project": resp})
	h.publish(protocol.EventProjectResourceCreated, ws, "member", m.UserID.String(), map[string]any{"project_id": resp.ID, "resource": projectResourceToResponse(resource)})
	writeJSON(w, 201, result)
}

func reuseWriteError(w http.ResponseWriter, err error) {
	if isUniqueViolation(err) {
		writeError(w, 409, "workflow or agent name already exists, choose another project name")
		return
	}
	writeError(w, 500, "could not create workflow bundle")
}

func (h *Handler) checkReuseRepository(w http.ResponseWriter, r *http.Request, q *db.Queries, m db.Member, repo string) bool {
	ctx := r.Context()
	ws, err := q.GetWorkspace(ctx, m.WorkspaceID)
	var refs []workspaceRepoRef
	if err != nil || json.Unmarshal(ws.Repos, &refs) != nil || !slices.ContainsFunc(refs, func(v workspaceRepoRef) bool { return v.URL == repo }) {
		writeError(w, 403, "choose a connected workspace repository")
		return false
	}
	hosts, err := q.ListVCSConnectionsByWorkspace(ctx, m.WorkspaceID)
	conn, found := matchingCodeHost(hosts, repo)
	if err != nil || !found || !h.isVCSAvailable() || !h.isVCSConfigured() {
		writeError(w, 403, "repository connection unavailable")
		return false
	}
	// Resolve the requesting member’s binding, including personal GitLab
	// connections through a relay. The credential never enters a project row.
	if _, err := h.relayGitAuth(ctx, conn, m.UserID.String()); err != nil {
		writeError(w, 403, "repository credential unavailable for this account")
		return false
	}
	return true
}

var reuseServiceName = regexp.MustCompile(`^[\pL\pN][\pL\pN._/-]{0,99}$`)

func reuseDeployment(w http.ResponseWriter, r *http.Request, tx pgx.Tx, ws pgtype.UUID, in workflowReuseRequest) (string, bool) {
	if in.ServerID == "none" && in.Service == "" {
		return "Deployment disabled.", true
	}
	id, ok := parseUUIDOrBadRequest(w, in.ServerID, "server_id")
	if !ok {
		return "", false
	}
	if !reuseServiceName.MatchString(in.Service) || strings.Contains(in.Service, "..") {
		writeError(w, 400, "provide the target environment/service")
		return "", false
	}
	var exists bool
	if err := tx.QueryRow(r.Context(), `SELECT true FROM workspace_server WHERE workspace_id=$1 AND id=$2 AND octet_length(credential)>0 FOR SHARE`, ws, id).Scan(&exists); err != nil {
		writeError(w, 403, "deployment server unavailable")
		return "", false
	}
	return fmt.Sprintf("Deployment target (requires separate authorization): workspace server %s, environment/service %s.", id.String(), in.Service), true
}

const deploymentMarker = "\n\n<!-- multica:project-deployment -->\n"

var reuseSecret = regexp.MustCompile(`(?i)(://[^/\s]+@|-----BEGIN [^\n]*PRIVATE KEY-----|(?:password|api[_-]?key|token|secret)\s*[:=]\s*["']?[a-z0-9_./+-]{6,}|bearer\s+[a-z0-9_.-]{6,}|glpat-[a-z0-9_-]{8,})`)

func safeReuseText(text string) bool {
	return !reuseSecret.MatchString(text) && !strings.ContainsRune(text, 0)
}

func remapAgentRefs(text string, ids map[string]string) string {
	for from, to := range ids {
		text = strings.ReplaceAll(text, from, to)
	}
	return text
}

// memberMayCopySkill reports whether a reused agent may keep a skill bound to
// its source. The copy belongs to the requesting member, and a bound skill is
// visible to the agent's runs, so a members-only skill the member cannot see
// is left out, as CreateAgent refuses it.
func memberMayCopySkill(m db.Member, skill db.ListAgentSkillSummariesRow) bool {
	access := skillAccessOfSummary(skill.ID, skill.CreatedBy, skill.Visibility, skill.VisibleTo)
	return memberCanViewSkill(access, m.UserID, roleAllowed(m.Role, "owner", "admin"))
}

func copyWorkflowAgent(r *http.Request, q *db.Queries, m db.Member, rt db.AgentRuntime, src db.Agent, in workflowReuseRequest, target string) (db.Agent, error) {
	ctx := r.Context()
	// Only replace our own metadata line, preserving edits below it.
	instructions := src.Instructions
	if before, after, found := strings.Cut(instructions, deploymentMarker); found {
		_, rest, _ := strings.Cut(after, "\n")
		instructions = before
		if rest != "" {
			instructions += "\n" + rest
		}
	}
	// Positive list only. In particular, no args, credentials, ACLs, MCP,
	// provider settings or original execution identity. Use target defaults.
	a, err := q.CreateAgent(ctx, withoutAgentSecrets(db.CreateAgentParams{
		WorkspaceID: m.WorkspaceID, OwnerID: m.UserID, RuntimeID: rt.ID, RuntimeMode: rt.RuntimeMode,
		Model: pgtype.Text{String: in.Model, Valid: in.Model != ""},
		Name:  in.Title + " · " + src.Name, Description: src.Description, Instructions: instructions + deploymentMarker + target,
		Visibility: "private", PermissionMode: pgtype.Text{String: "private", Valid: true}, MaxConcurrentTasks: max(1, min(50, src.MaxConcurrentTasks)),
		RuntimeConfig: []byte("{}"), ConversationStarters: []byte("[]"),
	}))
	if err != nil {
		return a, err
	}
	skills, err := q.ListAgentSkillSummaries(ctx, src.ID)
	if err != nil {
		return a, err
	}
	for _, skill := range skills {
		if skill.WorkspaceID != m.WorkspaceID {
			return a, errors.New("invalid workspace skill")
		}
		if !memberMayCopySkill(m, skill) {
			continue
		}
		if err = q.AddAgentSkill(ctx, db.AddAgentSkillParams{AgentID: a.ID, SkillID: skill.ID}); err != nil {
			return a, err
		}
		if !skill.Enabled {
			if _, err = q.SetAgentSkillEnabled(ctx, db.SetAgentSkillEnabledParams{AgentID: a.ID, SkillID: skill.ID, Enabled: false}); err != nil {
				return a, err
			}
		}
	}
	return a, nil
}

func reserveWorkflowReuse(w http.ResponseWriter, r *http.Request, tx pgx.Tx, m db.Member, id, source pgtype.UUID, in workflowReuseRequest) bool {
	ctx := r.Context()
	// A racing insert waits for commit (then replays), or takes over on rollback.
	body, _ := json.Marshal(in)
	digest := sha256.Sum256(append(source.Bytes[:], body...))
	tag, err := tx.Exec(ctx, `INSERT INTO workflow_reuse(workspace_id,user_id,request_id,request_hash,result)
 VALUES($1,$2,$3,$4,'{}') ON CONFLICT DO NOTHING`, m.WorkspaceID, m.UserID, id, digest[:])
	if err != nil {
		writeError(w, 500, "cannot reserve reuse request")
		return false
	}
	if tag.RowsAffected() == 0 {
		var hash []byte
		var saved json.RawMessage
		if err = tx.QueryRow(ctx, `SELECT request_hash,result FROM workflow_reuse WHERE workspace_id=$1 AND user_id=$2 AND request_id=$3`, m.WorkspaceID, m.UserID, id).Scan(&hash, &saved); err != nil {
			writeError(w, 500, "cannot retrieve reuse result")
			return false
		}
		if !bytes.Equal(hash, digest[:]) {
			writeError(w, 409, "request_id already used with different settings")
			return false
		}
		writeJSON(w, 200, saved)
		return false
	}
	return true
}

func (h *Handler) reuseWorkflowSources(w http.ResponseWriter, r *http.Request, q *db.Queries, m db.Member, source pgtype.UUID, in workflowReuseRequest) ([]issueworkflow.Step, map[string]db.Agent, bool) {
	ctx := r.Context()
	ws := m.WorkspaceID.String()
	if err := q.LockIssueStatusCatalog(ctx, m.WorkspaceID); err != nil {
		writeError(w, 500, "cannot lock workflow")
		return nil, nil, false
	}
	row, err := q.GetIssueWorkflow(ctx, db.GetIssueWorkflowParams{WorkspaceID: m.WorkspaceID, ID: source})
	if err != nil {
		writeError(w, 404, "workflow unavailable")
		return nil, nil, false
	}
	if timestampToString(row.UpdatedAt) != in.UpdatedAt {
		writeError(w, 409, "workflow changed, refresh and review again")
		return nil, nil, false
	}
	steps, err := issueworkflow.DecodeSteps(row.Steps)
	if err != nil {
		writeError(w, 500, "cannot decode workflow")
		return nil, nil, false
	}
	if status, msg := h.validateHandoffHandlers(ctx, r, q, ws, steps, nil); status != 0 {
		writeError(w, status, msg)
		return nil, nil, false
	}
	sources := map[string]db.Agent{}
	for i, s := range steps {
		if text, changed := in.StepInstructions[s.StatusKey]; changed {
			steps[i].Instructions = text
		}
		if !safeReuseText(steps[i].Instructions) {
			writeError(w, 400, "remove credentials from step "+s.StatusKey)
			return nil, nil, false
		}
		if s.Handler.Type != issueworkflow.HandlerAgent {
			if s.Handler.Type == issueworkflow.HandlerMember {
				uid, err := parseUUIDString(s.Handler.ID)
				member, e := q.GetMemberByUserAndWorkspace(ctx, db.GetMemberByUserAndWorkspaceParams{UserID: uid, WorkspaceID: m.WorkspaceID})
				if err != nil || e != nil || member.Role == "guest" {
					writeError(w, 403, "member cannot access the new project at step "+s.StatusKey)
					return nil, nil, false
				}
			}
			continue
		}
		key := s.Handler.ID
		if _, seen := sources[key]; seen {
			continue
		}
		uid, err := parseUUIDString(key)
		if err != nil {
			writeError(w, 400, "invalid agent reference")
			return nil, nil, false
		}
		a, err := q.LockAgentForAutopilotAssignment(ctx, db.LockAgentForAutopilotAssignmentParams{ID: uid, WorkspaceID: m.WorkspaceID})
		if err != nil || a.ArchivedAt.Valid || a.SystemKey.Valid || a.DefinitionSourceID.Valid || !h.canAccessPrivateAgent(ctx, a, "member", m.UserID.String(), ws) || !h.canInvokeAgent(ctx, a, "member", m.UserID.String(), "", ws) {
			writeError(w, 403, "agent unavailable or not portable at step "+s.StatusKey)
			return nil, nil, false
		}
		if text, changed := in.AgentInstructions[key]; changed {
			a.Instructions = text
		}
		for _, field := range []struct{ name, text string }{{"instructions", a.Instructions}, {"description", a.Description}, {"name", a.Name}} {
			if !safeReuseText(field.text) {
				writeError(w, 400, "remove credentials from the agent "+field.name+" at step "+s.StatusKey)
				return nil, nil, false
			}
		}
		sources[key] = a
	}
	return steps, sources, true
}
