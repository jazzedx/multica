package kbsync

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

// confluenceRemote reads a Confluence Data Center wiki through the station's
// native sync provider. The station returns Confluence ids as strings, so the
// external ids stored as links stay stable across runs.
type confluenceRemote struct {
	client Client
	source Source
}

func (c *confluenceRemote) Tree(ctx context.Context) ([]Node, error) {
	arguments := map[string]any{}
	if space := strings.TrimSpace(c.source.RemoteSpace); space != "" {
		arguments["space_id"] = space
	}
	if root := strings.TrimSpace(c.source.RemoteRootID); root != "" {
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
	if err := c.read(ctx, ActionTree, arguments, &reply); err != nil {
		return nil, err
	}
	nodes := make([]Node, 0, len(reply.Nodes))
	for _, node := range reply.Nodes {
		id := strings.TrimSpace(node.ID)
		if id == "" {
			continue
		}
		nodes = append(nodes, Node{
			ID:        id,
			ParentID:  strings.TrimSpace(node.ParentID),
			Title:     strings.TrimSpace(node.Title),
			UpdatedAt: parseRemoteTime(node.UpdatedAt),
		})
	}
	return nodes, nil
}

func (c *confluenceRemote) Page(ctx context.Context, externalID string) (Page, error) {
	var reply struct {
		ID          string `json:"id"`
		Title       string `json:"title"`
		UpdatedAt   string `json:"updated_at"`
		Format      string `json:"format"`
		Body        string `json:"body"`
		Attachments []struct {
			ID          string `json:"id"`
			Filename    string `json:"filename"`
			ContentType string `json:"content_type"`
			SizeBytes   int64  `json:"size_bytes"`
		} `json:"attachments"`
	}
	if err := c.read(ctx, ActionPage, map[string]any{"page_id": externalID}, &reply); err != nil {
		return Page{}, err
	}
	attachments := make([]StoredAttachment, 0, len(reply.Attachments))
	for _, attachment := range reply.Attachments {
		if strings.TrimSpace(attachment.ID) == "" {
			continue
		}
		attachments = append(attachments, StoredAttachment{ID: attachment.ID, Filename: attachment.Filename, ContentType: attachment.ContentType})
	}
	return Page{
		ID:        externalID,
		Title:     strings.TrimSpace(reply.Title),
		Markdown:  StorageToMarkdown(reply.Body, attachments),
		UpdatedAt: parseRemoteTime(reply.UpdatedAt),
	}, nil
}

func (c *confluenceRemote) Asset(ctx context.Context, key string) (AssetData, error) {
	id, ok := strings.CutPrefix(key, "attachment:")
	if !ok || strings.TrimSpace(id) == "" {
		return AssetData{}, fmt.Errorf("unsupported Confluence asset %q", key)
	}
	var reply struct {
		Filename      string `json:"filename"`
		ContentType   string `json:"content_type"`
		ContentBase64 string `json:"content_base64"`
		TooLarge      bool   `json:"too_large"`
	}
	if err := c.read(ctx, ActionAsset, map[string]any{"asset_id": id}, &reply); err != nil {
		return AssetData{}, err
	}
	if reply.TooLarge {
		return AssetData{}, fmt.Errorf("attachment %s exceeds the relay size limit", id)
	}
	data, err := base64.StdEncoding.DecodeString(reply.ContentBase64)
	if err != nil || len(data) == 0 {
		return AssetData{}, fmt.Errorf("attachment %s returned no content", id)
	}
	return AssetData{Filename: reply.Filename, ContentType: reply.ContentType, Bytes: data}, nil
}

func (c *confluenceRemote) read(ctx context.Context, action string, arguments map[string]any, target any) error {
	raw, err := c.client.Read(ctx, ProviderConfluence, action, arguments)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(raw, target); err != nil {
		return fmt.Errorf("%s returned an unreadable reply: %w", action, err)
	}
	return nil
}

// parseRemoteTime accepts the RFC 3339 timestamps Confluence reports and
// treats anything else as unknown.
func parseRemoteTime(raw string) time.Time {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return time.Time{}
	}
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339, "2006-01-02T15:04:05.000Z0700"} {
		if parsed, err := time.Parse(layout, raw); err == nil {
			return parsed
		}
	}
	return time.Time{}
}
