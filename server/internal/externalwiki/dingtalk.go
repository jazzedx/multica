package externalwiki

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
)

// DingTalk docs reads. A DingTalk knowledge base (workspace) holds a tree of
// folders and documents; a document's body is returned as Markdown by the doc
// section API. An application signs in with its App Key and App Secret, and
// must be added to the group chat or team whose documents are mirrored.
const (
	dingtalkTokenPath      = "/v1.0/oauth2/accessToken"
	dingtalkWorkspacesPath = "/v1.0/doc/workspaces"
	dingtalkNodesPath      = "/v1.0/doc/workspaces/%s/nodes"
	dingtalkSectionPath    = "/v1.0/doc/sections/%s"
	dingtalkPageSize       = 50
	// dingtalkNextTokenMax bounds the pagination cursor a provider can hand
	// back, so it stays safe to carry in a request body.
	dingtalkNextTokenMax = 512
)

func dingtalkRead(client Doer, base, operation string, args Args, cred Credential) (any, error) {
	token, err := dingtalkToken(client, base, cred)
	if err != nil {
		return nil, err
	}
	headers := map[string]string{"x-acs-dingtalk-access-token": token}
	ctx := context.Background()

	switch operation {
	case "teams":
		return TeamsReply{}, nil
	case "spaces":
		spaces, err := dingtalkWorkspaces(ctx, client, base, headers)
		if err != nil {
			return nil, err
		}
		return SpacesReply{Spaces: spaces}, nil
	case "tree":
		if !ValidID(args.SpaceID) {
			return nil, errors.New("select a knowledge base before reading its documents")
		}
		nodes, err := dingtalkTree(ctx, client, base, headers, args.SpaceID, args.ParentToken)
		if err != nil {
			return nil, err
		}
		return TreeReply{Nodes: nodes}, nil
	case "page":
		if !ValidID(args.PageID) {
			return nil, errors.New("select a document before reading it")
		}
		return dingtalkPage(ctx, client, base, headers, args.PageID)
	case "asset":
		// DingTalk returns document bodies as Markdown whose links are already
		// URLs the caller can keep; there is no attachment download to proxy.
		return nil, errors.New("DingTalk document attachments are kept as links")
	}
	return nil, fmt.Errorf("unsupported DingTalk read %q", operation)
}

// dingtalkToken exchanges the application credentials for an access token.
func dingtalkToken(client Doer, base string, cred Credential) (string, error) {
	if cred.AppID == "" || cred.PAT == "" {
		return "", failf(http.StatusUnauthorized, "DingTalk sync needs the application's App Key and App Secret")
	}
	reply, err := postJSON(context.Background(), client, base, dingtalkTokenPath, map[string]string{
		"appKey":    cred.AppID,
		"appSecret": cred.PAT,
	})
	if err != nil {
		return "", err
	}
	token := text(reply["accessToken"], reply["access_token"])
	if token == "" {
		return "", &Failure{Status: http.StatusUnauthorized, Message: "DingTalk refused the application credentials"}
	}
	return token, nil
}

// dingtalkWorkspaces lists the knowledge bases the application can read.
func dingtalkWorkspaces(ctx context.Context, client Doer, base string, headers map[string]string) ([]Space, error) {
	spaces := make([]Space, 0, 16)
	next := ""
	for len(spaces) < 500 {
		values := url.Values{"maxResults": {fmt.Sprint(dingtalkPageSize)}}
		if next != "" {
			values.Set("nextToken", next)
		}
		data, err := getWithRetry(ctx, client, base, paginateURL(dingtalkWorkspacesPath, values), headers)
		if err != nil {
			return nil, err
		}
		found := false
		for _, row := range rows(data["workspaces"], data["items"], data["result"]) {
			id := text(row["workspaceId"], row["id"], row["spaceId"])
			if !ValidID(id) {
				continue
			}
			found = true
			name := text(row["name"], row["title"])
			if name == "" {
				name = id
			}
			spaces = append(spaces, Space{ID: id, Name: clip(name, 200)})
		}
		next = dingtalkNext(data)
		if next == "" || !found {
			break
		}
	}
	return spaces, nil
}

// dingtalkNodes lists one level of a knowledge base. parentToken names the
// folder whose children are wanted; empty lists the workspace's roots.
func dingtalkNodes(ctx context.Context, client Doer, base string, headers map[string]string, workspaceID, parentToken string) ([]Node, error) {
	path := fmt.Sprintf(dingtalkNodesPath, url.PathEscape(workspaceID))
	nodes := make([]Node, 0, dingtalkPageSize)
	next := ""
	for {
		values := url.Values{"maxResults": {fmt.Sprint(dingtalkPageSize)}}
		if parentToken != "" {
			values.Set("parentNodeId", parentToken)
		}
		if next != "" {
			values.Set("nextToken", next)
		}
		data, err := getWithRetry(ctx, client, base, paginateURL(path, values), headers)
		if err != nil {
			return nil, err
		}
		found := false
		for _, row := range rows(data["nodes"], data["items"], data["result"]) {
			id := text(row["nodeId"], row["sectionId"], row["documentId"], row["id"])
			if !ValidID(id) {
				continue
			}
			found = true
			parent := text(row["parentNodeId"], row["parentId"])
			if parent == "" && parentToken != "" {
				parent = parentToken
			}
			kind := strings.ToLower(text(row["type"], row["nodeType"]))
			nodes = append(nodes, Node{
				ID:       id,
				ParentID: parent,
				Title:    clip(text(row["name"], row["title"]), 300),
				// A folder is a container: its children create the local folder.
				// Marking it from its type keeps the tree walk finite even when
				// the provider omits the flag.
				HasChild: row["hasChildren"] == true || kind == "folder",
			})
		}
		next = dingtalkNext(data)
		if next == "" || !found {
			break
		}
	}
	return nodes, nil
}

// dingtalkTree walks a knowledge base one folder level at a time and returns
// it flat: DingTalk lists a folder's children per request, so the whole tree
// only exists after every folder has been expanded.
func dingtalkTree(ctx context.Context, client Doer, base string, headers map[string]string, workspaceID, startToken string) ([]Node, error) {
	const budget = 5000
	queue := []string{startToken}
	seen := map[string]bool{startToken: true}
	nodes := make([]Node, 0, 128)
	for len(queue) > 0 && len(nodes) < budget {
		parent := queue[0]
		queue = queue[1:]
		level, err := dingtalkNodes(ctx, client, base, headers, workspaceID, parent)
		if err != nil {
			return nil, err
		}
		for _, node := range level {
			nodes = append(nodes, node)
			if node.HasChild && !seen[node.ID] {
				seen[node.ID] = true
				queue = append(queue, node.ID)
			}
		}
	}
	return nodes, nil
}

// dingtalkNext reads the pagination cursor of a DingTalk listing.
func dingtalkNext(data map[string]any) string {
	next := text(data["nextToken"], data["next_token"])
	if len(next) > dingtalkNextTokenMax {
		return ""
	}
	return next
}

// dingtalkPage reads one document's body as Markdown.
func dingtalkPage(ctx context.Context, client Doer, base string, headers map[string]string, sectionID string) (PagePayload, error) {
	data, err := getWithRetry(ctx, client, base, fmt.Sprintf(dingtalkSectionPath, url.PathEscape(sectionID)), headers)
	if err != nil {
		return PagePayload{}, err
	}
	page := PagePayload{ID: sectionID, Title: clip(text(data["title"], data["name"]), 300), Format: "markdown"}
	page.UpdatedAt = text(data["updatedAt"], data["updateTime"])
	page.Body = dingtalkMarkdown(data)
	if strings.TrimSpace(page.Body) == "" {
		return PagePayload{}, errors.New("DingTalk returned no document content")
	}
	return page, nil
}

// dingtalkMarkdown reads a body from the shapes the doc section API answers
// with: a markdown string, a content object holding one, or a plain text body.
func dingtalkMarkdown(data map[string]any) string {
	switch content := data["content"].(type) {
	case string:
		return content
	case map[string]any:
		if body := text(content["markdown"], content["text"], content["content"]); body != "" {
			return body
		}
	}
	return text(data["markdown"], data["body"], data["text"])
}
