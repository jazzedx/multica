package runfast

import (
	"fmt"
	"strconv"
	"strings"
	"unicode/utf8"
)

// Field names accepted by GET /api/issues/{id}/context?fields=.
const (
	FieldIssue    = "issue"
	FieldComments = "comments"
	FieldProject  = "project"
	FieldWorkflow = "workflow"
)

// Limits and defaults for the aggregated issue context endpoint.
const (
	DefaultCommentLimit              = 20
	MaxCommentLimit                  = 100
	DefaultExcerptBytes              = 400
	DefaultExcerptBudgetBytes        = 32768
	DefaultDescriptionBytes          = 32768
	DefaultProjectDescriptionBytes   = 16384
	DefaultWorkflowInstructionsBytes = 4096
)

var fieldOrder = []string{FieldIssue, FieldComments, FieldProject, FieldWorkflow}

const ellipsis = "…"

// ContextIssue is the trimmed issue segment.
type ContextIssue struct {
	ID                   string   `json:"id"`
	Identifier           string   `json:"identifier"`
	Title                string   `json:"title"`
	Description          string   `json:"description"`
	DescriptionTruncated bool     `json:"description_truncated"`
	Status               string   `json:"status"`
	Priority             string   `json:"priority"`
	Labels               []string `json:"labels"`
	AssigneeID           *string  `json:"assignee_id"`
	AssigneeType         *string  `json:"assignee_type"`
	ParentIssueID        *string  `json:"parent_issue_id"`
	Stage                *int32   `json:"stage"`
	UpdatedAt            string   `json:"updated_at"`
}

// ContextCommentRoot is one root comment in the bounded comments segment.
type ContextCommentRoot struct {
	ID               string `json:"id"`
	AuthorType       string `json:"author_type"`
	AuthorID         string `json:"author_id"`
	CreatedAt        string `json:"created_at"`
	LastActivityAt   string `json:"last_activity_at"`
	ReplyCount       int32  `json:"reply_count"`
	Pinned           bool   `json:"pinned"`
	Excerpt          string `json:"excerpt"`
	ExcerptTruncated bool   `json:"excerpt_truncated"`
}

// ContextComments is the comments segment.
type ContextComments struct {
	Roots           []ContextCommentRoot `json:"roots"`
	Limit           int                  `json:"limit"`
	HasMore         bool                 `json:"has_more"`
	BudgetTruncated bool                 `json:"budget_truncated"`
}

// ContextProject is the project segment; null in the response when the issue
// has no project.
type ContextProject struct {
	ID                   string `json:"id"`
	Title                string `json:"title"`
	Description          string `json:"description"`
	DescriptionTruncated bool   `json:"description_truncated"`
}

// ContextWorkflow is the matched workflow step; null when the issue has no
// project, no workflow, or a status outside the workflow. Empty next/back
// keys are emitted as empty strings (no omitempty) so the shape is stable.
type ContextWorkflow struct {
	StatusKey             string `json:"status_key"`
	NextStatusKey         string `json:"next_status_key"`
	BackStatusKey         string `json:"back_status_key"`
	Instructions          string `json:"instructions"`
	InstructionsTruncated bool   `json:"instructions_truncated"`
}

// ParseFields parses the comma-separated fields parameter. An empty value
// selects all four segments in fixed order; unknown, empty or whitespace
// tokens are rejected.
func ParseFields(raw string) ([]string, error) {
	if raw == "" {
		out := make([]string, len(fieldOrder))
		copy(out, fieldOrder)
		return out, nil
	}
	seen := make(map[string]bool, len(fieldOrder))
	for _, token := range strings.Split(raw, ",") {
		t := strings.TrimSpace(token)
		if t == "" || !isKnownField(t) {
			return nil, fmt.Errorf("invalid fields")
		}
		seen[t] = true
	}
	out := make([]string, 0, len(seen))
	for _, field := range fieldOrder {
		if seen[field] {
			out = append(out, field)
		}
	}
	return out, nil
}

func isKnownField(s string) bool {
	for _, field := range fieldOrder {
		if s == field {
			return true
		}
	}
	return false
}

// ParseCommentLimit parses comment_limit. Empty defaults to 20; anything
// outside 1..100 or not an integer is rejected.
func ParseCommentLimit(raw string) (int, error) {
	if raw == "" {
		return DefaultCommentLimit, nil
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 || n > MaxCommentLimit {
		return 0, fmt.Errorf("invalid comment_limit")
	}
	return n, nil
}

// TruncateUTF8 cuts s to at most maxBytes without splitting a rune. When it
// truncates, the ellipsis byte cost is included in maxBytes. Tiny budgets
// that cannot hold the ellipsis fall back to a rune-safe prefix without it.
func TruncateUTF8(s string, maxBytes int) (string, bool) {
	if len(s) <= maxBytes {
		return s, false
	}
	if maxBytes <= 0 {
		return "", true
	}
	if maxBytes < len(ellipsis) {
		return longestRunePrefix(s, maxBytes), true
	}
	return longestRunePrefix(s, maxBytes-len(ellipsis)) + ellipsis, true
}

func longestRunePrefix(s string, maxBytes int) string {
	if maxBytes <= 0 || len(s) == 0 {
		return ""
	}
	if len(s) <= maxBytes {
		return s
	}
	i := 0
	for i < len(s) {
		_, size := utf8.DecodeRuneInString(s[i:])
		if i+size > maxBytes {
			break
		}
		i += size
	}
	return s[:i]
}

// Excerpt trims and collapses whitespace in a comment body, then truncates it
// on a rune boundary with an ellipsis counted inside maxBytes.
func Excerpt(content string, maxBytes int) (string, bool) {
	trimmed := strings.TrimSpace(content)
	collapsed := collapseWhitespace(trimmed)
	return TruncateUTF8(collapsed, maxBytes)
}

func collapseWhitespace(s string) string {
	var b strings.Builder
	b.Grow(len(s))
	prevSpace := false
	for _, r := range s {
		if r == ' ' || r == '\t' || r == '\r' || r == '\n' {
			if !prevSpace {
				b.WriteByte(' ')
			}
			prevSpace = true
			continue
		}
		b.WriteRune(r)
		prevSpace = false
	}
	return b.String()
}

// ApplyRootBudget enforces the total excerpt budget. When the sum exceeds
// maxTotal it clears excerpts from oldest to newest until the sum fits and
// reports whether any truncation happened.
func ApplyRootBudget(roots []ContextCommentRoot, maxTotal int) bool {
	if maxTotal < 0 {
		maxTotal = 0
	}
	total := 0
	for _, root := range roots {
		total += len(root.Excerpt)
	}
	if total <= maxTotal {
		return false
	}
	for i := range roots {
		if total <= maxTotal {
			break
		}
		if roots[i].Excerpt == "" {
			continue
		}
		total -= len(roots[i].Excerpt)
		roots[i].Excerpt = ""
		roots[i].ExcerptTruncated = true
	}
	return true
}
