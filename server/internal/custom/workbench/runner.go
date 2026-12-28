package workbench

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
)

// TaskContextType marks a legacy queued agent task as a workbench assistant
// run. The prompt is assembled server-side by this package and carried in the
// task context; a client never supplies it. New requests use
// ChatTurnContextType instead and carry the prompt in a chat_message row.
const TaskContextType = "workbench_assistant"

// ChatTurnContextType marks the workbench metadata nested under a regular chat
// task's context.workbench envelope. The prompt lives in the task's user
// chat_message, so it is not repeated in the context.
const ChatTurnContextType = "workbench_chat_turn"

// Step kinds: what one queued agent task produces.
const (
	StepQuestion        = "question"
	StepProjectQuestion = "project_question"
	StepGapQuestions    = "gap_questions"
	StepDrafts          = "drafts"
	StepSpecDraft       = "spec_draft"
	StepImportResources = "import_resources"
)

// Response modes: how the collected step results are rendered for the caller.
const (
	ModeIssue              = "issue"
	ModeProjectQuestion    = "project_question"
	ModeGapExplicit        = "gap_explicit"
	ModeDraftsIntent       = "drafts_intent"
	ModeDraftsEndpoint     = "drafts_endpoint"
	ModeAutoSingleQuestion = "auto_single_question"
	ModeAutoSingleGap      = "auto_single_gap"
	ModeAutoSingleDrafts   = "auto_single_drafts"
	ModeAutoMulti          = "auto_multi"
	ModeSpecDraft          = "spec_draft"
	ModeProjectImport      = "project_import"
)

// AgentRef identifies the bound assistant agent a run is enqueued for.
type AgentRef struct {
	ID        pgtype.UUID
	RuntimeID pgtype.UUID
	Name      string
}

// Unavailable is a resolved-agent refusal: the bound agent is missing,
// disabled, unreachable or not invokable by this member.
type Unavailable struct {
	Reason    string
	Retryable bool
}

// ChatTurnEnqueue asks the platform adapter to create one hidden workbench chat
// session and enqueue an ordinary chat task under it. The full prompt is
// written as the task's user chat message, so the daemon executes it through
// the regular chat claim path without any workbench capability negotiation.
type ChatTurnEnqueue struct {
	TaskID      string
	Agent       AgentRef
	WorkspaceID pgtype.UUID
	RequesterID pgtype.UUID
	Priority    int32
	Title       string
	Prompt      string
	Context     TaskContext
}

// ChatTurnReceipt reports the rows a workbench chat turn enqueue persisted.
type ChatTurnReceipt struct {
	TaskID        string
	ChatSessionID string
}

// ErrTaskNotFound signals a task id the runner cannot find.
var ErrTaskNotFound = errors.New("task not found")

// TaskState is the subset of a task row the polling side reads.
type TaskState struct {
	ID            string
	Status        string
	Context       []byte
	Result        []byte
	Error         string
	FailureReason string
}

// AgentRunner is the platform-side adapter for running the assistant on a
// workspace agent instead of a server-side model client. The workbench package
// owns validation, prompt assembly and parsing; the adapter only resolves the
// bound agent, enqueues/reads/cancels platform tasks.
type AgentRunner interface {
	// ResolveAssistant returns the agent for one assistant kind. When agentID
	// is non-empty it is the chat picker's explicit selection and must resolve
	// to a visible, enabled, online agent in the workspace; otherwise the
	// workspace's bound agent for the kind (falling back to built-in Mika) is
	// used. Either path also checks that the acting member may invoke it.
	ResolveAssistant(ctx context.Context, actor Actor, kind string, agentID string) (AgentRef, *Unavailable)
	// EnqueueWorkbenchChat creates a hidden workbench chat session and enqueues
	// an ordinary chat task carrying the server-built prompt.
	EnqueueWorkbenchChat(ctx context.Context, req ChatTurnEnqueue) (ChatTurnReceipt, error)
	// LoadTask reads one task row by id.
	LoadTask(ctx context.Context, taskID string) (TaskState, error)
	// CancelTask cancels a queued or running task.
	CancelTask(ctx context.Context, actor Actor, taskID string) error
}

// TaskContext is the JSON stored on an assistant task's context column. The
// daemon reads Prompt as the full turn prompt when it claims the task.
type TaskContext struct {
	Type         string `json:"type"`
	RequestID    string `json:"request_id,omitempty"`
	WorkspaceID  string `json:"workspace_id"`
	RequesterID  string `json:"requester_user_id"`
	Step         string `json:"step"`
	Kind         string `json:"kind,omitempty"`
	ResponseMode string `json:"response_mode"`
	Intent       string `json:"intent,omitempty"`
	IssueID      string `json:"issue_id,omitempty"`
	ProjectID    string `json:"project_id,omitempty"`
	// AttachProjectResources asks the daemon claim to resolve the project's
	// Git repository / local directory resources and expose them to the run.
	AttachProjectResources bool         `json:"attach_project_resources,omitempty"`
	StageID                string       `json:"stage_id,omitempty"`
	Analysis               bool         `json:"analysis,omitempty"`
	MaterialIDs            []string     `json:"material_ids,omitempty"`
	Question               string       `json:"question,omitempty"`
	RequirementID          string       `json:"requirement_id,omitempty"`
	DraftKind              string       `json:"draft_kind,omitempty"`
	SystemPrompt           string       `json:"system_prompt,omitempty"`
	UserPrompt             string       `json:"user_prompt,omitempty"`
	Prompt                 string       `json:"prompt,omitempty"`
	Chain                  []ChainEntry `json:"chain,omitempty"`
	Deadline               string       `json:"deadline,omitempty"`
	// ChatSessionID links this assistant turn to one visible shared chat
	// session; the terminal reply is appended to that session.
	ChatSessionID string `json:"chat_session_id,omitempty"`
	// CarrierChatSessionID is the hidden origin='workbench' session that owns
	// the chat task executing this turn.
	CarrierChatSessionID string `json:"carrier_chat_session_id,omitempty"`
}

// ChainEntry is one ordered result slot of a workbench request. TaskID names
// the queued agent run that produces it; Immediate marks a step served without
// an agent call (an empty material scope).
type ChainEntry struct {
	TaskID    string `json:"task_id,omitempty"`
	Step      string `json:"step,omitempty"`
	Immediate string `json:"immediate,omitempty"`
}

const (
	ImmediateGapQuestions = "empty_gap_questions"
	ImmediateDrafts       = "empty_drafts"
	ImmediateImportEmpty  = "empty_project_import"
)

// ParseTaskContext decodes a workbench assistant task context. It accepts both
// the legacy top-level workbench_assistant shape and the new chat turn
// envelope ({chat_input_actor_type, workbench:{...}}). It reports false for any
// other task context.
func ParseTaskContext(raw []byte) (TaskContext, bool) {
	if len(raw) == 0 {
		return TaskContext{}, false
	}
	var envelope struct {
		Workbench *TaskContext `json:"workbench"`
	}
	if err := json.Unmarshal(raw, &envelope); err == nil && envelope.Workbench != nil {
		tc := *envelope.Workbench
		if tc.Type == ChatTurnContextType && strings.TrimSpace(tc.WorkspaceID) != "" && strings.TrimSpace(tc.RequesterID) != "" {
			return tc, true
		}
	}
	var tc TaskContext
	if err := json.Unmarshal(raw, &tc); err != nil {
		return TaskContext{}, false
	}
	if tc.Type != TaskContextType || strings.TrimSpace(tc.WorkspaceID) == "" || strings.TrimSpace(tc.Prompt) == "" {
		return TaskContext{}, false
	}
	return tc, true
}

// MarshalChatTurnContext wraps workbench metadata in the standard chat task
// context envelope ({chat_input_actor_type, workbench}). The service adapter
// stamps the hidden carrier session id before persisting.
func MarshalChatTurnContext(tc TaskContext) ([]byte, error) {
	return json.Marshal(struct {
		ChatInputActorType string      `json:"chat_input_actor_type"`
		Workbench          TaskContext `json:"workbench"`
	}{
		ChatInputActorType: "member",
		Workbench:          tc,
	})
}

// IsChatCarrierTaskContext reports whether raw is the context of a workbench
// chat turn executed on a hidden carrier chat session. The task service uses
// it to skip visible chat side effects on completion, failure and cancel.
func IsChatCarrierTaskContext(raw []byte) bool {
	tc, ok := ParseTaskContext(raw)
	return ok && tc.Type == ChatTurnContextType
}

// taskResultOutput extracts the final agent output text from a completed
// task's result JSONB (the daemon's TaskCompleteRequest carries it in
// "output").
func taskResultOutput(raw []byte) string {
	if len(raw) == 0 {
		return ""
	}
	var parsed struct {
		Output string `json:"output"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return ""
	}
	return parsed.Output
}

// extractJSONObject tolerates fenced code blocks and prose around the JSON
// object an agent returns: it returns the first top-level object that parses
// as JSON. It returns the trimmed input unchanged when nothing parses, so
// callers' JSON validation still produces the structured "unusable" reply.
func extractJSONObject(raw string) string {
	text := strings.TrimSpace(raw)
	if text == "" {
		return ""
	}
	if looksLikeJSONObject(text) {
		return text
	}
	// Strip a Markdown code fence, with or without a language tag.
	if strings.HasPrefix(text, "```") {
		if end := strings.Index(text[3:], "```"); end >= 0 {
			fenced := text[3 : 3+end]
			if newline := strings.IndexByte(fenced, '\n'); newline >= 0 {
				fenced = fenced[newline+1:]
			}
			fenced = strings.TrimSpace(fenced)
			if looksLikeJSONObject(fenced) {
				return fenced
			}
		}
	}
	// Find a fenced block inside surrounding prose.
	if start := strings.Index(text, "```"); start >= 0 {
		rest := text[start+3:]
		if end := strings.Index(rest, "```"); end >= 0 {
			fenced := rest[:end]
			if newline := strings.IndexByte(fenced, '\n'); newline >= 0 {
				fenced = fenced[newline+1:]
			}
			fenced = strings.TrimSpace(fenced)
			if looksLikeJSONObject(fenced) {
				return fenced
			}
		}
	}
	// Scan for the first balanced top-level JSON object.
	start := strings.IndexByte(text, '{')
	for start >= 0 {
		if candidate, ok := balancedJSONObject(text[start:]); ok {
			if json.Valid([]byte(candidate)) {
				return candidate
			}
		}
		next := strings.IndexByte(text[start+1:], '{')
		if next < 0 {
			break
		}
		start += next + 1
	}
	return text
}

func looksLikeJSONObject(text string) bool {
	if !strings.HasPrefix(text, "{") || !strings.HasSuffix(text, "}") {
		return false
	}
	return json.Valid([]byte(text))
}

func balancedJSONObject(text string) (string, bool) {
	depth := 0
	inString := false
	escaped := false
	for i := 0; i < len(text); i++ {
		c := text[i]
		if inString {
			if escaped {
				escaped = false
				continue
			}
			switch c {
			case '\\':
				escaped = true
			case '"':
				inString = false
			}
			continue
		}
		switch c {
		case '"':
			inString = true
		case '{':
			depth++
		case '}':
			depth--
			if depth == 0 {
				return text[:i+1], true
			}
		}
	}
	return "", false
}
