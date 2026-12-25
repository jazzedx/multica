package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/multica-ai/multica/server/internal/cli"
	"github.com/multica-ai/multica/server/internal/quickcreate"
	"github.com/multica-ai/multica/server/pkg/redact"
)

// Plain names may need a workspace lookup. Keep the existing resolver workflow
// for those requests. This is a pre-launch choice, never a retry after a write.
var possibleNameAssignment = regexp.MustCompile(`(?i)(交[给給]|分配[给給]|指派|派[给給]|分[给給]|[转轉][给給]|委派|[负負][责責]人|[处處]理人|[经經][办辦]人|[让讓请請由给給叫][^，。\n]{1,50}(?:[处處]理|[负負][责責]|来做|跟[进進]|修[复復])|\b(?:assign|re-?assign|delegate|route|assignee|owner)\b|\b(?:hand|give|pass)\b.*\bto\b|\b(?:have|let)\b.*\b(?:handle|take|own|fix|work|do)\b)`)

func codexQuickCreateDraft(t Task, provider string, custom bool) *quickcreate.Request {
	if !t.isQuickCreate() || provider != "codex" || custom || t.PriorWorkDir != "" || t.PriorSessionID != "" {
		return nil
	}
	q := &quickcreate.Request{
		Prompt:           t.QuickCreatePrompt,
		Priority:         t.QuickCreatePriority,
		DueDate:          t.QuickCreateDueDate,
		ProjectID:        t.ProjectID,
		ParentIssueID:    t.ParentIssueID,
		AttachmentIDs:    t.QuickCreateAttachmentIDs,
		AssigneeType:     "agent",
		AssigneeID:       t.AgentID,
		HasSourceContext: len(t.QuickCreateSourceContext) > 0,
	}
	if t.SquadID != "" {
		q.AssigneeType, q.AssigneeID = "squad", t.SquadID
	}
	q.Prepare()
	if len(q.AllowedAssignees) > 1 || (len(q.AllowedAssignees) == 0 && possibleNameAssignment.MatchString(q.Prompt)) {
		return nil
	}
	return q
}

func codexQuickCreatePrompt(t Task, q *quickcreate.Request) string {
	if q.HasSourceContext {
		return q.DraftPrompt(t.QuickCreateSourceContext, t.ProjectTitle)
	}
	// Never ask the model to copy potentially long text, code or attachment URLs.
	var p strings.Builder
	p.WriteString("Draft a concise issue title in the user's language. Return only JSON: {\"title\":\"…\"}. No commentary, tools, or command. The application preserves the original description and all mentions.\n")
	if q.Priority == "" {
		p.WriteString("Include priority (urgent, high, medium or low) only for explicit urgency of this new task, never for historical references.\n")
	}
	if len(q.AllowedAssignees) > 0 {
		allowed := q.AllowedAssignees[0]
		fmt.Fprintf(&p, "For the explicit assignment in this request include both \"assignee_type\":%q and \"assignee_id\":%q. Never assign to CC recipients or topical mentions.\n", allowed.Type, allowed.ID)
	}
	p.WriteString("\nIssue text:\n")
	p.WriteString(q.Prompt)
	return p.String()
}

// draftCommand re-enters this very CLI, preserving its task authentication,
// attachment, local-link, assignment and project guards. Use a private copy of
// the daemon's task environment, before agent-controlled overrides are applied.
// No model text is interpreted by a shell, used as a flag name or read as a path.
func draftCommand(ctx context.Context, t Task, q *quickcreate.Request, taskEnv map[string]string, dir, output string, tools int32) (*exec.Cmd, error) {
	if tools != 0 {
		return nil, errors.New("unexpected tool use during issue drafting")
	}
	token, err := taskScopedAuthToken(t)
	if err != nil {
		return nil, err
	}
	if !t.isQuickCreate() || t.ID == "" || t.WorkspaceID == "" ||
		taskEnv["MULTICA_TOKEN"] != token || taskEnv["MULTICA_TASK_ID"] != t.ID ||
		taskEnv["MULTICA_QUICK_CREATE_TASK_ID"] != t.ID || taskEnv["MULTICA_WORKSPACE_ID"] != t.WorkspaceID ||
		taskEnv["MULTICA_SERVER_URL"] == "" || !filepath.IsAbs(taskEnv[cli.TaskConfigRootEnv]) || !filepath.IsAbs(dir) {
		return nil, errors.New("missing or mismatched task context for issue draft")
	}
	draft, err := quickcreate.ParseDraft(output)
	if err != nil {
		return nil, err
	}
	if len(draft.Title) > 4096 || strings.ContainsAny(draft.Title, "\r\n\x00") {
		return nil, errors.New("invalid issue draft title")
	}
	if strings.TrimSpace(draft.Description) == "" {
		draft.Description = q.Prompt
	}
	fields := q.Resolve(draft)
	if !q.HasSourceContext {
		fields.Description = q.Prompt
	}
	if len(q.AllowedAssignees) == 1 && (fields.AssigneeType != q.AllowedAssignees[0].Type || !strings.EqualFold(fields.AssigneeID, q.AllowedAssignees[0].ID)) {
		return nil, errors.New("issue draft did not confirm the explicit assignee")
	}
	if redact.Text(fields.Title) != fields.Title || redact.Text(fields.Description) != fields.Description {
		return nil, errors.New("issue draft contains a possible credential; remove it before submitting")
	}
	args := []string{"issue", "create", "--output=json", "--title=" + fields.Title, "--description-stdin"}
	if fields.AssigneeType == q.AssigneeType && fields.AssigneeID == q.AssigneeID {
		args = append(args, "--assignee-picker")
	} else {
		args = append(args, "--assignee-id="+fields.AssigneeID)
	}
	if fields.Priority != "" {
		args = append(args, "--priority="+fields.Priority)
	}
	if q.ProjectID != "" {
		args = append(args, "--project="+q.ProjectID)
	}
	if q.ParentIssueID != "" {
		args = append(args, "--parent="+q.ParentIssueID)
	}
	if q.DueDate != "" {
		args = append(args, "--due-date="+q.DueDate)
	}
	self, err := os.Executable()
	if err != nil || !filepath.IsAbs(self) {
		return nil, errors.New("cannot locate the running Multica executable")
	}
	cmd := exec.CommandContext(ctx, self, args...)
	cmd.Dir = dir
	// The CLI strips one terminal newline from stdin.
	cmd.Stdin = strings.NewReader(fields.Description + "\n")
	for _, entry := range os.Environ() {
		if !strings.HasPrefix(strings.ToUpper(entry), "MULTICA_") {
			cmd.Env = append(cmd.Env, entry)
		}
	}
	for k, v := range taskEnv {
		cmd.Env = append(cmd.Env, k+"="+v)
	}
	return cmd, nil
}

func submitIssueDraft(cmd *exec.Cmd, workspaceID string) (string, error) {
	// A missing or malformed response might follow a committed write. Report
	// failure and let the server reconcile by origin. Never repeat the command.
	data, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("could not confirm issue creation (%w); check for an existing issue before retrying", err)
	}
	var created struct {
		ID          string `json:"id"`
		WorkspaceID string `json:"workspace_id"`
		Identifier  string `json:"identifier"`
		Title       string `json:"title"`
	}
	if json.Unmarshal(data, &created) != nil || created.ID == "" || created.WorkspaceID != workspaceID || created.Identifier == "" {
		return "", errors.New("unconfirmed issue creation; check for an existing issue before retrying")
	}
	return "Created " + created.Identifier + ": " + created.Title, nil
}
