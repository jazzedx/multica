package kbsync

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

// Space is one remote knowledge base space a member can mirror: the page
// group (ONES) or space (Confluence) the picker offers before a page tree is
// read. ID is what a source stores as RemoteSpace; RootID is the space's top
// page when the provider exposes one.
type Space struct {
	ID     string
	Name   string
	RootID string
}

// ListSpaces asks the relay station which spaces the caller's domain account
// can read. Confluence needs the confluence_sync_spaces tool; ONES uses
// wiki_list_spaces, which every ones-wiki station already serves.
func ListSpaces(ctx context.Context, caller ToolCaller, provider Provider, team string) ([]Space, error) {
	switch provider {
	case ProviderConfluence:
		return listConfluenceSpaces(ctx, caller)
	case ProviderOnes:
		return listOnesSpaces(ctx, caller, team)
	default:
		return nil, fmt.Errorf("%w: %q", ErrUnsupportedProvider, provider)
	}
}

func listConfluenceSpaces(ctx context.Context, caller ToolCaller) ([]Space, error) {
	raw, err := caller.CallTool(ctx, "confluence_sync_spaces", map[string]any{})
	if err != nil {
		if isUnknownTool(err) {
			return nil, fmt.Errorf("%w: 中转站缺少 confluence_sync_spaces，请升级中转站", ErrCapability)
		}
		return nil, err
	}
	var reply struct {
		Spaces []struct {
			Key  string `json:"key"`
			Name string `json:"name"`
		} `json:"spaces"`
	}
	if err := json.Unmarshal(raw, &reply); err != nil {
		return nil, fmt.Errorf("confluence_sync_spaces returned an unreadable reply: %w", err)
	}
	spaces := make([]Space, 0, len(reply.Spaces))
	for _, item := range reply.Spaces {
		key := strings.TrimSpace(item.Key)
		if key == "" {
			continue
		}
		name := strings.TrimSpace(item.Name)
		if name == "" {
			name = key
		}
		spaces = append(spaces, Space{ID: key, Name: name})
	}
	return spaces, nil
}

func listOnesSpaces(ctx context.Context, caller ToolCaller, team string) ([]Space, error) {
	arguments := map[string]any{}
	if strings.TrimSpace(team) != "" {
		arguments["team"] = strings.TrimSpace(team)
	}
	raw, err := caller.CallTool(ctx, "wiki_list_spaces", arguments)
	if err != nil {
		if isUnknownTool(err) {
			return nil, fmt.Errorf("%w: 中转站缺少 wiki_list_spaces", ErrCapability)
		}
		return nil, err
	}
	var reply struct {
		Spaces []struct {
			ID         string `json:"id"`
			Title      string `json:"title"`
			Name       string `json:"name"`
			HomePageID string `json:"home_page_id"`
		} `json:"spaces"`
	}
	if err := json.Unmarshal(raw, &reply); err != nil {
		return nil, fmt.Errorf("wiki_list_spaces returned an unreadable reply: %w", err)
	}
	spaces := make([]Space, 0, len(reply.Spaces))
	for _, item := range reply.Spaces {
		id := strings.TrimSpace(item.ID)
		if id == "" {
			continue
		}
		name := strings.TrimSpace(firstNonEmpty(item.Title, item.Name))
		if name == "" {
			name = id
		}
		spaces = append(spaces, Space{ID: id, Name: name, RootID: strings.TrimSpace(item.HomePageID)})
	}
	return spaces, nil
}

// isUnknownTool reports whether a station refused a tool it does not ship, so
// callers can turn that into ErrCapability instead of a generic failure.
func isUnknownTool(err error) bool {
	if err == nil || errors.Is(err, ErrCapability) {
		return errors.Is(err, ErrCapability)
	}
	message := strings.ToLower(err.Error())
	return strings.Contains(message, "unknown tool") ||
		strings.Contains(message, "invalid query tool") ||
		strings.Contains(message, "invalid wiki arguments")
}
