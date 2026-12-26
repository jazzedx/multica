// Package issueexport renders a task's full context as a standalone Markdown
// document for downloading and continuing the task in another Agent CLI.
//
// The package is pure: the handler loads the rows (issue, labels, project,
// workflow, comments, sub-issues, runs) and fills Document; this package owns
// the document shape, the thread tree, the Markdown rendering and the file
// name. Keeping it here lets the rendering rules be unit-tested without a
// database and keeps the handler a thin adapter.
package issueexport

import (
	"fmt"
	"regexp"
	"strings"
	"time"
)

// FormatMarkdown is the only export format today. The value is accepted from
// the query string so a future format can be added without changing the route.
const FormatMarkdown = "markdown"

// MaxRuns bounds how many recent agent runs the export lists. An issue can
// accumulate hundreds of runs; the newest ones are the ones that matter for
// picking the task back up.
const MaxRuns = 20

// Document is the complete task context captured at export time.
type Document struct {
	GeneratedAt time.Time
	Issue       Issue
	Parent      *Ref
	Children    []Ref
	Project     *Project
	Workflow    *Workflow
	Comments    []Comment
	Runs        []Run
	// CommentsTruncated reports that the comment read hit the server's cap and
	// only the newest comments are present.
	CommentsTruncated bool
	// RunsTruncated reports that older runs were dropped to fit MaxRuns.
	RunsTruncated bool
}

// Issue is the exported issue's own fields. Display names (assignee, creator)
// are already resolved by the caller.
type Issue struct {
	ID          string
	Identifier  string
	Title       string
	Description string
	Status      string
	Priority    string
	Assignee    string
	Creator     string
	Labels      []string
	Stage       *int32
	StartDate   string
	DueDate     string
	CreatedAt   string
	UpdatedAt   string
	URL         string
}

// Ref is another issue referenced from the exported one (parent or child).
type Ref struct {
	Identifier string
	Title      string
	Status     string
}

// Project is the project context injected into agent briefs.
type Project struct {
	Title       string
	Description string
}

// Workflow is the matched workflow step for the issue's current status.
type Workflow struct {
	StatusKey     string
	NextStatusKey string
	BackStatusKey string
	Instructions  string
}

// Comment is one comment of the issue. ParentID is empty for a thread root.
type Comment struct {
	ID         string
	ParentID   string
	Author     string
	AuthorKind string
	CreatedAt  string
	Pinned     bool
	Resolved   bool
	Deleted    bool
	Content    string
}

// Run is one recent agent run on the issue.
type Run struct {
	Agent       string
	Status      string
	StartedAt   string
	CompletedAt string
	Error       string
	Attempt     int32
}

// ParseFormat validates the requested export format. Empty selects Markdown.
func ParseFormat(raw string) (string, error) {
	switch strings.TrimSpace(strings.ToLower(raw)) {
	case "", FormatMarkdown, "md":
		return FormatMarkdown, nil
	default:
		return "", fmt.Errorf("unsupported format %q; supported: markdown", raw)
	}
}

var unsafeFilenameChars = regexp.MustCompile(`[^A-Za-z0-9._-]+`)

// FileName returns the download file name for an exported issue, e.g.
// "VTX-411-context.md". Characters that are not filename-safe are collapsed
// so the value can be used in a Content-Disposition header as-is.
func FileName(identifier string) string {
	base := unsafeFilenameChars.ReplaceAllString(strings.TrimSpace(identifier), "-")
	base = strings.Trim(base, "-.")
	if base == "" {
		base = "issue"
	}
	return base + "-context.md"
}

// Node is a comment with its replies, forming one thread.
type Node struct {
	Comment Comment
	Replies []*Node
}

// BuildThreads nests replies under their parents. The input is expected in
// chronological order (as the comment list returns it); a reply whose parent
// is missing — e.g. cut off by a server-side cap — stays at the top level
// instead of being dropped.
func BuildThreads(comments []Comment) []*Node {
	byID := make(map[string]*Node, len(comments))
	roots := make([]*Node, 0, len(comments))
	for _, c := range comments {
		node := &Node{Comment: c}
		byID[c.ID] = node
		if c.ParentID != "" {
			if parent, ok := byID[c.ParentID]; ok {
				parent.Replies = append(parent.Replies, node)
				continue
			}
		}
		roots = append(roots, node)
	}
	return roots
}

// RenderMarkdown renders the document as a self-contained Markdown handoff.
func RenderMarkdown(doc Document) string {
	var b strings.Builder

	title := strings.TrimSpace(strings.TrimSpace(doc.Issue.Identifier) + " " + strings.TrimSpace(doc.Issue.Title))
	if title == "" {
		title = "Issue context"
	}
	fmt.Fprintf(&b, "# %s\n\n", mangleInline(title))
	b.WriteString("> Exported from Multica for continuing this task in another Agent CLI.\n")
	fmt.Fprintf(&b, "> Exported at: %s\n\n", formatGeneratedAt(doc.GeneratedAt))

	renderIssue(&b, doc)
	renderDescription(&b, doc)
	renderProject(&b, doc)
	renderWorkflow(&b, doc)
	renderChildren(&b, doc)
	renderComments(&b, doc)
	renderRuns(&b, doc)

	return b.String()
}

func renderIssue(b *strings.Builder, doc Document) {
	b.WriteString("## Task\n\n")
	line := func(label, value string) {
		value = strings.TrimSpace(value)
		if value == "" {
			return
		}
		fmt.Fprintf(b, "- **%s**: %s\n", label, mangleInline(value))
	}
	line("Identifier", doc.Issue.Identifier)
	line("Status", doc.Issue.Status)
	line("Priority", doc.Issue.Priority)
	line("Assignee", doc.Issue.Assignee)
	line("Creator", doc.Issue.Creator)
	line("Labels", strings.Join(doc.Issue.Labels, ", "))
	line("Stage", formatStage(doc.Issue.Stage))
	line("Start date", doc.Issue.StartDate)
	line("Due date", doc.Issue.DueDate)
	line("Created", doc.Issue.CreatedAt)
	line("Updated", doc.Issue.UpdatedAt)
	line("URL", doc.Issue.URL)
	if doc.Parent != nil {
		line("Parent", formatRef(*doc.Parent))
	}
	b.WriteString("\n")
}

func renderDescription(b *strings.Builder, doc Document) {
	b.WriteString("## Description\n\n")
	body := strings.TrimSpace(doc.Issue.Description)
	if body == "" {
		b.WriteString("_(empty)_\n\n")
		return
	}
	b.WriteString(body)
	b.WriteString("\n\n")
}

func renderProject(b *strings.Builder, doc Document) {
	if doc.Project == nil {
		return
	}
	b.WriteString("## Project\n\n")
	title := strings.TrimSpace(doc.Project.Title)
	if title == "" {
		title = "(untitled project)"
	}
	fmt.Fprintf(b, "### %s\n\n", mangleInline(title))
	desc := strings.TrimSpace(doc.Project.Description)
	if desc == "" {
		b.WriteString("_(no project description)_\n\n")
		return
	}
	b.WriteString(desc)
	b.WriteString("\n\n")
}

func renderWorkflow(b *strings.Builder, doc Document) {
	if doc.Workflow == nil {
		return
	}
	b.WriteString("## Workflow\n\n")
	if doc.Workflow.StatusKey != "" {
		fmt.Fprintf(b, "- **Current status**: %s\n", mangleInline(doc.Workflow.StatusKey))
	}
	if doc.Workflow.NextStatusKey != "" {
		fmt.Fprintf(b, "- **Next status**: %s\n", mangleInline(doc.Workflow.NextStatusKey))
	}
	if doc.Workflow.BackStatusKey != "" {
		fmt.Fprintf(b, "- **Back status**: %s\n", mangleInline(doc.Workflow.BackStatusKey))
	}
	if instructions := strings.TrimSpace(doc.Workflow.Instructions); instructions != "" {
		b.WriteString("\n### Step instructions\n\n")
		b.WriteString(instructions)
		b.WriteString("\n")
	}
	b.WriteString("\n")
}

func renderChildren(b *strings.Builder, doc Document) {
	if len(doc.Children) == 0 {
		return
	}
	b.WriteString("## Sub-issues\n\n")
	for _, child := range doc.Children {
		fmt.Fprintf(b, "- %s\n", mangleInline(formatRef(child)))
	}
	b.WriteString("\n")
}

func renderComments(b *strings.Builder, doc Document) {
	b.WriteString("## Comments\n\n")
	if len(doc.Comments) == 0 {
		b.WriteString("_(no comments)_\n\n")
		return
	}
	if doc.CommentsTruncated {
		b.WriteString("> Note: the issue has more comments than the server returns in one read; only the newest ones are included below.\n\n")
	}
	roots := BuildThreads(doc.Comments)
	for i, root := range roots {
		renderCommentNode(b, root, fmt.Sprintf("%d", i+1), 3)
	}
}

func renderCommentNode(b *strings.Builder, node *Node, number string, level int) {
	if level > 6 {
		level = 6
	}
	c := node.Comment
	meta := []string{}
	if c.Author != "" {
		meta = append(meta, c.Author)
	}
	if c.AuthorKind != "" && c.AuthorKind != "member" {
		meta = append(meta, c.AuthorKind)
	}
	if c.CreatedAt != "" {
		meta = append(meta, c.CreatedAt)
	}
	if c.Pinned {
		meta = append(meta, "pinned")
	}
	if c.Resolved {
		meta = append(meta, "resolved")
	}
	if c.Deleted {
		meta = append(meta, "deleted")
	}
	fmt.Fprintf(b, "%s %s. %s\n\n", strings.Repeat("#", level), number, mangleInline(strings.Join(meta, " · ")))
	body := strings.TrimSpace(c.Content)
	if c.Deleted || body == "" {
		body = "_(deleted)_"
	}
	b.WriteString(body)
	b.WriteString("\n\n")
	for i, reply := range node.Replies {
		renderCommentNode(b, reply, fmt.Sprintf("%s.%d", number, i+1), level+1)
	}
}

func renderRuns(b *strings.Builder, doc Document) {
	if len(doc.Runs) == 0 {
		return
	}
	b.WriteString("## Recent runs\n\n")
	if doc.RunsTruncated {
		fmt.Fprintf(b, "_Showing the %d most recent runs._\n\n", len(doc.Runs))
	}
	for _, run := range doc.Runs {
		parts := []string{run.Status}
		if run.Agent != "" {
			parts = append(parts, run.Agent)
		}
		if run.StartedAt != "" {
			parts = append(parts, "started "+run.StartedAt)
		}
		if run.CompletedAt != "" {
			parts = append(parts, "completed "+run.CompletedAt)
		}
		if run.Attempt > 1 {
			parts = append(parts, fmt.Sprintf("attempt %d", run.Attempt))
		}
		line := "- " + mangleInline(strings.Join(parts, " · "))
		if errText := strings.TrimSpace(run.Error); errText != "" {
			line += " — " + mangleInline(errText)
		}
		b.WriteString(line)
		b.WriteString("\n")
	}
	b.WriteString("\n")
}

func formatRef(ref Ref) string {
	parts := []string{}
	if ref.Identifier != "" {
		parts = append(parts, ref.Identifier)
	}
	if ref.Title != "" {
		parts = append(parts, ref.Title)
	}
	text := strings.Join(parts, " ")
	if ref.Status != "" {
		text += " (" + ref.Status + ")"
	}
	return text
}

func formatStage(stage *int32) string {
	if stage == nil {
		return ""
	}
	return fmt.Sprintf("%d", *stage)
}

func formatGeneratedAt(t time.Time) string {
	if t.IsZero() {
		return ""
	}
	return t.UTC().Format(time.RFC3339)
}

// mangleInline collapses whitespace so a value stays on one Markdown line.
func mangleInline(s string) string {
	return strings.Join(strings.Fields(s), " ")
}
