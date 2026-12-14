package kbsync

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
)

// onesRemote reads an ONES Wiki through the station's native sync provider.
// Page bodies arrive as ONES collaboration blocks; the station reads them over
// the wiki OpenAPI, which needs the source's personal access token and the
// team the token belongs to.
type onesRemote struct {
	client Client
	source Source
}

func (r *onesRemote) Tree(ctx context.Context) ([]Node, error) {
	arguments := map[string]any{}
	if space := strings.TrimSpace(r.source.RemoteSpace); space != "" {
		arguments["space_id"] = space
	}
	// ONES tokens name no team, so a token connection supplies one.
	if team := strings.TrimSpace(r.source.Team); team != "" {
		arguments["team"] = team
	}
	if root := strings.TrimSpace(r.source.RemoteRootID); root != "" {
		arguments["root_id"] = root
	}
	var reply struct {
		Nodes []struct {
			ID        string `json:"id"`
			ParentID  string `json:"parent_id"`
			Title     string `json:"title"`
			UpdatedAt string `json:"updated_at"`
		} `json:"nodes"`
	}
	raw, err := r.client.Read(ctx, ProviderOnes, ActionTree, arguments)
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(raw, &reply); err != nil {
		return nil, fmt.Errorf("%s returned an unreadable reply: %w", ActionTree, err)
	}
	rootID := strings.TrimSpace(r.source.RemoteRootID)
	nodes := make([]Node, 0, len(reply.Nodes))
	for _, entry := range reply.Nodes {
		id := strings.TrimSpace(entry.ID)
		if id == "" {
			continue
		}
		parent := strings.TrimSpace(entry.ParentID)
		if parent == id {
			parent = ""
		}
		if rootID != "" && parent == rootID {
			parent = rootID
		}
		nodes = append(nodes, Node{ID: id, ParentID: parent, Title: strings.TrimSpace(entry.Title), UpdatedAt: parseRemoteTime(entry.UpdatedAt)})
	}
	return nodes, nil
}

func (r *onesRemote) Page(ctx context.Context, externalID string) (Page, error) {
	arguments := map[string]any{"page_id": externalID}
	if team := strings.TrimSpace(r.source.Team); team != "" {
		arguments["team"] = team
	}
	var reply struct {
		ID        string `json:"id"`
		Title     string `json:"title"`
		UpdatedAt string `json:"updated_at"`
		Format    string `json:"format"`
		Body      string `json:"body"`
	}
	raw, err := r.client.Read(ctx, ProviderOnes, ActionPage, arguments)
	if err != nil {
		return Page{}, err
	}
	if err := json.Unmarshal(raw, &reply); err != nil {
		return Page{}, fmt.Errorf("%s returned an unreadable reply: %w", ActionPage, err)
	}
	markdown := ""
	if strings.TrimSpace(reply.Body) != "" {
		markdown = OnesBlocksToMarkdown(json.RawMessage(reply.Body))
	}
	return Page{
		ID:        externalID,
		Title:     strings.TrimSpace(reply.Title),
		Markdown:  markdown,
		UpdatedAt: parseRemoteTime(reply.UpdatedAt),
	}, nil
}

// Asset is unreachable for ONES: the wiki OpenAPI exposes no attachment
// download, and the block converter keeps only links that are already public.
func (r *onesRemote) Asset(ctx context.Context, key string) (AssetData, error) {
	return AssetData{}, fmt.Errorf("ONES Wiki attachment %q cannot be downloaded through the relay", key)
}
