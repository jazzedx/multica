package kbsync

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
)

// onesRemote reads an ONES Wiki through the ones-wiki relay adapter. Page
// bodies arrive as ONES collaboration blocks; tree reads need the optional
// ones-mcp-plus extension on the station, and a station without it reports
// ErrCapability.
type onesRemote struct {
	caller ToolCaller
	source Source
}

// onesTreePage is one entry of the tree reply. ONES tools spell identifiers
// several ways; the parser accepts each so a library update does not silently
// drop the tree.
type onesTreePage struct {
	ID           string         `json:"id"`
	PageID       string         `json:"page_id"`
	UUID         string         `json:"uuid"`
	Title        string         `json:"title"`
	Name         string         `json:"name"`
	ParentID     string         `json:"parent_page_id"`
	ParentIDAlt  string         `json:"parentID"`
	Kind         string         `json:"kind"`
	Type         string         `json:"type"`
	UpdatedAt    string         `json:"updated_at"`
	Children     []onesTreePage `json:"children"`
	ChildPages   []onesTreePage `json:"child_pages"`
	IsContainer  bool           `json:"is_container"`
	PageChildren []onesTreePage `json:"pages"`
}

func (p onesTreePage) id() string {
	return strings.TrimSpace(firstNonEmpty(p.ID, p.PageID, p.UUID))
}

func (p onesTreePage) title() string {
	return strings.TrimSpace(firstNonEmpty(p.Title, p.Name))
}

func (p onesTreePage) parentID() string {
	return strings.TrimSpace(firstNonEmpty(p.ParentID, p.ParentIDAlt))
}

func (p onesTreePage) children() []onesTreePage {
	out := p.Children
	out = append(out, p.ChildPages...)
	return out
}

func (r *onesRemote) Tree(ctx context.Context) ([]Node, error) {
	arguments := map[string]any{"recursive": true}
	if space := strings.TrimSpace(r.source.RemoteSpace); space != "" {
		arguments["space_id"] = space
	}
	// ONES tokens name no team, so a token connection supplies one.
	if team := strings.TrimSpace(r.source.Team); team != "" {
		arguments["team"] = team
	}
	if root := strings.TrimSpace(r.source.RemoteRootID); root != "" {
		arguments["parent_page_id"] = root
	}
	raw, err := r.caller.CallTool(ctx, "wiki_read_page_tree", arguments)
	if err != nil {
		message := strings.ToLower(err.Error())
		if strings.Contains(message, "unknown tool") || strings.Contains(message, "invalid wiki arguments") {
			return nil, fmt.Errorf("%w: wiki_read_page_tree（站端需要安装 ones-mcp-plus 0.5.0）", ErrCapability)
		}
		return nil, err
	}
	var reply struct {
		Children []onesTreePage `json:"children"`
		Pages    []onesTreePage `json:"pages"`
		Nodes    []onesTreePage `json:"nodes"`
		Tree     []onesTreePage `json:"tree"`
		Root     *onesTreePage  `json:"root"`
	}
	if err := json.Unmarshal(raw, &reply); err != nil {
		return nil, fmt.Errorf("wiki_read_page_tree returned an unreadable reply: %w", err)
	}
	root := append(append(append(reply.Children, reply.Pages...), reply.Nodes...), reply.Tree...)
	if reply.Root != nil {
		root = append([]onesTreePage{*reply.Root}, root...)
	}
	if len(root) == 0 {
		return nil, nil
	}
	treeRootID := strings.TrimSpace(r.source.RemoteRootID)
	nodes := make([]Node, 0, len(root))
	seen := make(map[string]bool)
	var walk func(entries []onesTreePage, parentID string)
	walk = func(entries []onesTreePage, parentID string) {
		for _, entry := range entries {
			id := entry.id()
			if id == "" || seen[id] {
				continue
			}
			seen[id] = true
			parent := entry.parentID()
			if parent == "" {
				parent = parentID
			}
			if parent == id {
				parent = ""
			}
			nodes = append(nodes, Node{ID: id, ParentID: parent, Title: entry.title(), UpdatedAt: parseRemoteTime(entry.UpdatedAt)})
			walk(entry.children(), id)
		}
	}
	walk(root, treeRootID)
	return nodes, nil
}

func (r *onesRemote) Page(ctx context.Context, externalID string) (Page, error) {
	raw, err := r.caller.CallTool(ctx, "wiki_read_page", map[string]any{"page_id": externalID, "include_content": true})
	if err != nil {
		return Page{}, err
	}
	var reply struct {
		PageID      string          `json:"page_id"`
		Title       string          `json:"title"`
		UpdatedAt   string          `json:"updated_at"`
		Content     json.RawMessage `json:"content"`
		Markdown    string          `json:"markdown"`
		BaseRev     string          `json:"base_revision"`
		OutlineRows json.RawMessage `json:"outline"`
	}
	if err := json.Unmarshal(raw, &reply); err != nil {
		return Page{}, fmt.Errorf("wiki_read_page returned an unreadable reply: %w", err)
	}
	markdown := strings.TrimSpace(reply.Markdown)
	if markdown == "" {
		markdown = OnesBlocksToMarkdown(reply.Content)
	}
	return Page{
		ID:        externalID,
		Title:     strings.TrimSpace(reply.Title),
		Markdown:  markdown,
		UpdatedAt: parseRemoteTime(reply.UpdatedAt),
	}, nil
}

// Asset is unreachable for ONES: the wiki adapter exposes no attachment
// download, and the block converter keeps only links that are already public.
func (r *onesRemote) Asset(ctx context.Context, key string) (AssetData, error) {
	return AssetData{}, fmt.Errorf("ONES Wiki attachment %q cannot be downloaded through the relay", key)
}
