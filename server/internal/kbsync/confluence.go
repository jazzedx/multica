package kbsync

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

// confluenceRemote reads a Confluence Data Center wiki through the built-in
// relay adapter tools. The adapter returns Confluence ids as strings, so the
// external ids stored as links stay stable across runs.
type confluenceRemote struct {
	caller ToolCaller
	source Source
}

func (c *confluenceRemote) Tree(ctx context.Context) ([]Node, error) {
	arguments := map[string]any{}
	if space := strings.TrimSpace(c.source.RemoteSpace); space != "" {
		arguments["space_key"] = space
	}
	if root := strings.TrimSpace(c.source.RemoteRootID); root != "" {
		arguments["root_page_id"] = root
	}
	var reply struct {
		Pages []struct {
			ID        string `json:"id"`
			Title     string `json:"title"`
			ParentID  string `json:"parent_id"`
			Version   int64  `json:"version"`
			UpdatedAt string `json:"updated_at"`
		} `json:"pages"`
	}
	if err := c.call(ctx, "confluence_sync_pages", arguments, &reply); err != nil {
		return nil, err
	}
	nodes := make([]Node, 0, len(reply.Pages))
	for _, page := range reply.Pages {
		id := strings.TrimSpace(page.ID)
		if id == "" {
			continue
		}
		nodes = append(nodes, Node{
			ID:        id,
			ParentID:  strings.TrimSpace(page.ParentID),
			Title:     strings.TrimSpace(page.Title),
			UpdatedAt: parseRemoteTime(page.UpdatedAt),
		})
	}
	return nodes, nil
}

func (c *confluenceRemote) Page(ctx context.Context, externalID string) (Page, error) {
	var reply struct {
		Page struct {
			ID          string `json:"id"`
			Title       string `json:"title"`
			UpdatedAt   string `json:"updated_at"`
			Storage     string `json:"storage"`
			Attachments []struct {
				ID          string `json:"id"`
				Filename    string `json:"filename"`
				ContentType string `json:"content_type"`
				SizeBytes   int64  `json:"size_bytes"`
			} `json:"attachments"`
		} `json:"page"`
	}
	if err := c.call(ctx, "confluence_sync_page", map[string]any{"page_id": externalID}, &reply); err != nil {
		return Page{}, err
	}
	attachments := make([]StoredAttachment, 0, len(reply.Page.Attachments))
	for _, attachment := range reply.Page.Attachments {
		if strings.TrimSpace(attachment.ID) == "" {
			continue
		}
		attachments = append(attachments, StoredAttachment{ID: attachment.ID, Filename: attachment.Filename, ContentType: attachment.ContentType})
	}
	return Page{
		ID:        externalID,
		Title:     strings.TrimSpace(reply.Page.Title),
		Markdown:  StorageToMarkdown(reply.Page.Storage, attachments),
		UpdatedAt: parseRemoteTime(reply.Page.UpdatedAt),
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
	if err := c.call(ctx, "confluence_sync_attachment", map[string]any{"attachment_id": id}, &reply); err != nil {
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

func (c *confluenceRemote) call(ctx context.Context, tool string, arguments map[string]any, target any) error {
	raw, err := c.caller.CallTool(ctx, tool, arguments)
	if err != nil {
		if strings.Contains(strings.ToLower(err.Error()), "unknown tool") {
			return fmt.Errorf("%w: %s", ErrCapability, tool)
		}
		return err
	}
	if err := json.Unmarshal(raw, target); err != nil {
		return fmt.Errorf("%s returned an unreadable reply: %w", tool, err)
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
