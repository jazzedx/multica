package kbsync

import (
	"context"
	"encoding/json"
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

// ListSpaces asks the station behind a source which spaces the connection can
// read, and which account it resolved to. Every provider answers the same
// native read; the station knows how to ask each upstream API.
func ListSpaces(ctx context.Context, client Client, provider Provider, team string) (string, []Space, error) {
	if provider != ProviderConfluence && provider != ProviderOnes {
		return "", nil, fmt.Errorf("%w: %q", ErrUnsupportedProvider, provider)
	}
	arguments := map[string]any{}
	if trimmed := strings.TrimSpace(team); trimmed != "" {
		arguments["team"] = trimmed
	}
	raw, err := client.Read(ctx, provider, ActionSpaces, arguments)
	if err != nil {
		return "", nil, err
	}
	var reply struct {
		Account string `json:"account"`
		Spaces  []struct {
			ID     string `json:"id"`
			Name   string `json:"name"`
			RootID string `json:"root_id"`
		} `json:"spaces"`
	}
	if err := json.Unmarshal(raw, &reply); err != nil {
		return "", nil, fmt.Errorf("%s returned an unreadable reply: %w", ActionSpaces, err)
	}
	spaces := make([]Space, 0, len(reply.Spaces))
	for _, item := range reply.Spaces {
		id := strings.TrimSpace(item.ID)
		if id == "" {
			continue
		}
		name := strings.TrimSpace(item.Name)
		if name == "" {
			name = id
		}
		spaces = append(spaces, Space{ID: id, Name: name, RootID: strings.TrimSpace(item.RootID)})
	}
	return strings.TrimSpace(reply.Account), spaces, nil
}
