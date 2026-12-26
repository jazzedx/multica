package issueexport

import (
	"strings"
	"testing"
	"time"
)

func TestParseFormat(t *testing.T) {
	for _, raw := range []string{"", "markdown", "md", " Markdown "} {
		got, err := ParseFormat(raw)
		if err != nil || got != FormatMarkdown {
			t.Fatalf("ParseFormat(%q) = %q, %v; want %q, nil", raw, got, err, FormatMarkdown)
		}
	}
	for _, raw := range []string{"json", "html", "pdf", "markdown,json"} {
		if _, err := ParseFormat(raw); err == nil {
			t.Fatalf("ParseFormat(%q) succeeded, want error", raw)
		}
	}
}

func TestFileName(t *testing.T) {
	tests := map[string]string{
		"VTX-411":      "VTX-411-context.md",
		" MUL-123 ":    "MUL-123-context.md",
		"":             "issue-context.md",
		"a/b\\c:d*?":   "a-b-c-d-context.md",
		"中文标识":         "issue-context.md",
		"sl/../x.yaml": "sl-..-x.yaml-context.md",
	}
	for in, want := range tests {
		if got := FileName(in); got != want {
			t.Fatalf("FileName(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestBuildThreads(t *testing.T) {
	comments := []Comment{
		{ID: "root1", Content: "first"},
		{ID: "root2", Content: "second"},
		{ID: "r1", ParentID: "root1", Content: "reply to first"},
		{ID: "r2", ParentID: "root1", Content: "second reply"},
		{ID: "r2a", ParentID: "r2", Content: "nested reply"},
		{ID: "orphan", ParentID: "missing", Content: "parent outside the window"},
	}
	roots := BuildThreads(comments)
	if len(roots) != 3 {
		t.Fatalf("roots = %d, want 3", len(roots))
	}
	if roots[0].Comment.ID != "root1" || roots[1].Comment.ID != "root2" || roots[2].Comment.ID != "orphan" {
		t.Fatalf("root order = %s, %s, %s", roots[0].Comment.ID, roots[1].Comment.ID, roots[2].Comment.ID)
	}
	if len(roots[0].Replies) != 2 {
		t.Fatalf("root1 replies = %d, want 2", len(roots[0].Replies))
	}
	if roots[0].Replies[1].Comment.ID != "r2" || len(roots[0].Replies[1].Replies) != 1 || roots[0].Replies[1].Replies[0].Comment.ID != "r2a" {
		t.Fatalf("nested reply tree = %+v", roots[0].Replies[1])
	}
}

func TestRenderMarkdownIncludesAllSegments(t *testing.T) {
	stage := int32(2)
	doc := Document{
		GeneratedAt: time.Date(2026, 12, 25, 7, 20, 0, 0, time.UTC),
		Issue: Issue{
			ID:          "issue-1",
			Identifier:  "VTX-411",
			Title:       "上下文一键导出",
			Description: "## Context\n\n详细说明。",
			Status:      "in_progress",
			Priority:    "high",
			Assignee:    "yangrongfeng",
			Creator:     "alice",
			Labels:      []string{"feature", "docs"},
			Stage:       &stage,
			StartDate:   "2026-12-25",
			DueDate:     "2026-12-26",
			CreatedAt:   "2026-12-25T06:30:02Z",
			UpdatedAt:   "2026-12-25T07:00:00Z",
			URL:         "https://example.test/vertex-ai/issues/VTX-411",
		},
		Parent: &Ref{Identifier: "VTX-400", Title: "父任务", Status: "done"},
		Children: []Ref{
			{Identifier: "VTX-412", Title: "子任务", Status: "todo"},
		},
		Project: &Project{Title: "Multica", Description: "项目说明"},
		Workflow: &Workflow{
			StatusKey:     "in_progress",
			NextStatusKey: "in_review",
			BackStatusKey: "todo",
			Instructions:  "完成实现并提交。",
		},
		Comments: []Comment{
			{ID: "c1", Author: "alice", AuthorKind: "member", CreatedAt: "2026-12-25T06:31:00Z", Pinned: true, Content: "第一条评论"},
			{ID: "c2", ParentID: "c1", Author: "bot", AuthorKind: "agent", CreatedAt: "2026-12-25T06:32:00Z", Content: "回复"},
			{ID: "c3", Author: "bob", AuthorKind: "member", CreatedAt: "2026-12-25T06:33:00Z", Deleted: true},
		},
		Runs: []Run{
			{Agent: "bot", Status: "completed", StartedAt: "2026-12-25T06:31:00Z", CompletedAt: "2026-12-25T06:40:00Z"},
			{Agent: "bot", Status: "failed", StartedAt: "2026-12-25T06:41:00Z", Error: "boom"},
		},
	}

	md := RenderMarkdown(doc)
	for _, want := range []string{
		"# VTX-411 上下文一键导出",
		"Exported at: 2026-12-25T07:20:00Z",
		"**Status**: in_progress",
		"**Assignee**: yangrongfeng",
		"**Labels**: feature, docs",
		"**Stage**: 2",
		"**Parent**: VTX-400 父任务 (done)",
		"**URL**: https://example.test/vertex-ai/issues/VTX-411",
		"## Description\n\n## Context\n\n详细说明。",
		"### Multica",
		"项目说明",
		"**Current status**: in_progress",
		"### Step instructions\n\n完成实现并提交。",
		"## Sub-issues\n\n- VTX-412 子任务 (todo)",
		"### 1. alice · 2026-12-25T06:31:00Z · pinned",
		"第一条评论",
		"#### 1.1. bot · agent · 2026-12-25T06:32:00Z",
		"回复",
		"### 2. bob · 2026-12-25T06:33:00Z · deleted",
		"_(deleted)_",
		"## Recent runs",
		"- completed · bot · started 2026-12-25T06:31:00Z · completed 2026-12-25T06:40:00Z",
		"- failed · bot · started 2026-12-25T06:41:00Z — boom",
	} {
		if !strings.Contains(md, want) {
			t.Fatalf("markdown missing %q\n---\n%s", want, md)
		}
	}
}

func TestRenderMarkdownEmptyDocument(t *testing.T) {
	md := RenderMarkdown(Document{Issue: Issue{Identifier: "VTX-1"}})
	for _, want := range []string{
		"# VTX-1",
		"## Description\n\n_(empty)_",
		"(no comments)",
	} {
		if !strings.Contains(md, want) {
			t.Fatalf("empty markdown missing %q\n%s", want, md)
		}
	}
	for _, omitted := range []string{"## Project", "## Workflow", "## Sub-issues", "## Recent runs"} {
		if strings.Contains(md, omitted) {
			t.Fatalf("empty markdown should not contain %q\n%s", omitted, md)
		}
	}
}

func TestRenderMarkdownTruncationNotes(t *testing.T) {
	doc := Document{
		Issue:             Issue{Identifier: "VTX-1"},
		Comments:          []Comment{{ID: "c1", Content: "hi"}},
		CommentsTruncated: true,
		Runs:              []Run{{Status: "completed"}},
		RunsTruncated:     true,
	}
	md := RenderMarkdown(doc)
	if !strings.Contains(md, "only the newest ones are included") {
		t.Fatalf("missing comments truncation note:\n%s", md)
	}
	if !strings.Contains(md, "Showing the 1 most recent runs") {
		t.Fatalf("missing runs truncation note:\n%s", md)
	}
}

func TestRenderMarkdownKeepsMultilineContentVerbatim(t *testing.T) {
	doc := Document{
		Issue: Issue{Identifier: "VTX-1", Description: "line 1\n- item\n```go\nfmt.Println()\n```"},
		Comments: []Comment{
			{ID: "c1", Content: "line a\n\n## heading\nline b"},
		},
	}
	md := RenderMarkdown(doc)
	if !strings.Contains(md, "line 1\n- item\n```go\nfmt.Println()\n```") {
		t.Fatalf("description not verbatim:\n%s", md)
	}
	if !strings.Contains(md, "line a\n\n## heading\nline b") {
		t.Fatalf("comment body not verbatim:\n%s", md)
	}
}
