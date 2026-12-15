package kbsync

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"strings"
)

// hostedRemote reads a hosted collaboration platform's group documents
// (Feishu wiki, DingTalk knowledge base). The platform returns the body as
// Markdown already, so there is no body converter here: the station and the
// direct connection both hand back converted Markdown.
type hostedRemote struct {
	client Client
	source Source
}

func (r *hostedRemote) Tree(ctx context.Context) ([]Node, error) {
	arguments := map[string]any{}
	if space := strings.TrimSpace(r.source.RemoteSpace); space != "" {
		arguments["space_id"] = space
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
			HasChild  bool   `json:"has_child"`
		} `json:"nodes"`
	}
	raw, err := r.client.Read(ctx, r.source.Provider, ActionTree, arguments)
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(raw, &reply); err != nil {
		return nil, fmt.Errorf("%s returned an unreadable reply: %w", ActionTree, err)
	}
	nodes := make([]Node, 0, len(reply.Nodes))
	for _, entry := range reply.Nodes {
		id := strings.TrimSpace(entry.ID)
		if id == "" {
			continue
		}
		nodes = append(nodes, Node{
			ID:        id,
			ParentID:  strings.TrimSpace(entry.ParentID),
			Title:     strings.TrimSpace(entry.Title),
			UpdatedAt: parseRemoteTime(entry.UpdatedAt),
		})
	}
	return nodes, nil
}

func (r *hostedRemote) Page(ctx context.Context, externalID string) (Page, error) {
	var reply struct {
		ID        string `json:"id"`
		Title     string `json:"title"`
		UpdatedAt string `json:"updated_at"`
		Format    string `json:"format"`
		Body      string `json:"body"`
	}
	raw, err := r.client.Read(ctx, r.source.Provider, ActionPage, map[string]any{"page_id": externalID})
	if err != nil {
		return Page{}, err
	}
	if err := json.Unmarshal(raw, &reply); err != nil {
		return Page{}, fmt.Errorf("%s returned an unreadable reply: %w", ActionPage, err)
	}
	return Page{
		ID:        externalID,
		Title:     strings.TrimSpace(reply.Title),
		Markdown:  reply.Body,
		UpdatedAt: parseRemoteTime(reply.UpdatedAt),
	}, nil
}

// Asset fetches one attachment the body references. The converter tags each
// placeholder with what it is (image or file), so the key is "image:<token>"
// or "file:<token>".
func (r *hostedRemote) Asset(ctx context.Context, key string) (AssetData, error) {
	token := key
	for _, prefix := range []string{"image:", "file:", "attachment:"} {
		if trimmed, ok := strings.CutPrefix(key, prefix); ok {
			token = trimmed
			break
		}
	}
	if strings.TrimSpace(token) == "" {
		return AssetData{}, fmt.Errorf("unsupported asset %q", key)
	}
	var reply struct {
		Filename      string `json:"filename"`
		ContentType   string `json:"content_type"`
		ContentBase64 string `json:"content_base64"`
		TooLarge      bool   `json:"too_large"`
	}
	raw, err := r.client.Read(ctx, r.source.Provider, ActionAsset, map[string]any{"asset_id": token})
	if err != nil {
		return AssetData{}, err
	}
	if err := json.Unmarshal(raw, &reply); err != nil {
		return AssetData{}, fmt.Errorf("%s returned an unreadable reply: %w", ActionAsset, err)
	}
	if reply.TooLarge {
		return AssetData{}, fmt.Errorf("attachment %s exceeds the size limit", token)
	}
	data, err := base64.StdEncoding.DecodeString(reply.ContentBase64)
	if err != nil || len(data) == 0 {
		return AssetData{}, fmt.Errorf("attachment %s returned no content", token)
	}
	return AssetData{Filename: reply.Filename, ContentType: reply.ContentType, Bytes: data}, nil
}
