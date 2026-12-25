package externalwiki

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
)

// Feishu (Lark) wiki reads. A Feishu wiki is a space of nodes; a node points at
// a document (docx) that holds the body. An application signs in with its app
// id and app secret and reads as the tenant, so the app must be a member of the
// group whose wiki is mirrored.
const (
	feishuTokenPath   = "/open-apis/auth/v3/tenant_access_token/internal"
	feishuSpacesPath  = "/open-apis/wiki/v2/spaces"
	feishuNodesPath   = "/open-apis/wiki/v2/spaces/%s/nodes"
	feishuGetNodePath = "/open-apis/wiki/v2/spaces/get_node"
	feishuBlocksPath  = "/open-apis/docx/v1/documents/%s/blocks"
	feishuMediaPath   = "/open-apis/drive/v1/medias/%s/download"
	// feishuPageSize is the largest page the wiki and block listings accept.
	feishuPageSize = 50
)

func feishuRead(client Doer, base, operation string, args Args, cred Credential) (any, error) {
	token, err := feishuToken(client, base, cred)
	if err != nil {
		return nil, err
	}
	headers := bearerAuth(token)
	ctx := context.Background()

	switch operation {
	case "teams":
		// Feishu has no team concept: one app is one connection.
		return TeamsReply{}, nil
	case "spaces":
		spaces, err := feishuSpaces(ctx, client, base, headers)
		if err != nil {
			return nil, err
		}
		// Naming the account lets the picker show who the connection is.
		account := ""
		if info, err := getWithRetry(ctx, client, base, "/open-apis/tenant/v2/tenant/query", headers); err == nil {
			if tenant, ok := info["tenant"].(map[string]any); ok {
				account = text(tenant["name"])
			}
		}
		return SpacesReply{Account: account, Spaces: spaces}, nil
	case "tree":
		if !ValidID(args.SpaceID) {
			// A document the application was added to (rather than a wiki space
			// it belongs to) is synced on its own: the picker resolved the
			// document from a link and asks for its single-node tree.
			if ValidID(args.RootID) {
				return feishuDocumentTree(ctx, client, base, headers, args.RootID)
			}
			return nil, errors.New("select a space before reading its pages")
		}
		nodes, err := feishuTree(ctx, client, base, headers, args.SpaceID, args.ParentToken)
		if err != nil {
			return nil, err
		}
		return TreeReply{Nodes: nodes}, nil
	case "page":
		if !ValidID(args.PageID) {
			return nil, errors.New("select a page before reading it")
		}
		// A wiki node token starts with "wik"; any other id is a cloud
		// document token. The lookup still decides: an id the wiki API knows is
		// a node, and only an unknown one is read as a document.
		page, err := feishuPage(ctx, client, base, headers, args.PageID)
		if err == nil || !feishuDocumentToken(args.PageID) {
			return page, err
		}
		if document, documentErr := feishuDocumentPage(ctx, client, base, headers, args.PageID); documentErr == nil {
			return document, nil
		}
		return nil, err
	case "asset":
		if !ValidID(args.AssetID) {
			return nil, errors.New("select an attachment before downloading it")
		}
		data, contentType, err := getBytes(ctx, client, base, fmt.Sprintf(feishuMediaPath, url.PathEscape(args.AssetID)), headers, AttachmentBytes)
		if errors.Is(err, ErrTooLarge) {
			return Asset{TooLarge: true}, nil
		}
		if err != nil {
			return nil, err
		}
		return Asset{Filename: args.AssetID, ContentType: contentType, ContentBase64: base64.StdEncoding.EncodeToString(data)}, nil
	}
	return nil, fmt.Errorf("unsupported Feishu read %q", operation)
}

// feishuToken exchanges the application credentials for a tenant access token.
func feishuToken(client Doer, base string, cred Credential) (string, error) {
	if cred.AppID == "" || cred.PAT == "" {
		return "", failf(http.StatusUnauthorized, "Feishu sync needs the application's App ID and App Secret")
	}
	reply, err := postJSON(context.Background(), client, base, feishuTokenPath, map[string]string{
		"app_id":     cred.AppID,
		"app_secret": cred.PAT,
	})
	if err != nil {
		return "", err
	}
	token := text(reply["tenant_access_token"], reply["app_access_token"])
	if token == "" {
		return "", &Failure{Status: http.StatusUnauthorized, Message: "Feishu refused the application credentials"}
	}
	return token, nil
}

// feishuSpaces lists the wiki spaces the application can read.
func feishuSpaces(ctx context.Context, client Doer, base string, headers map[string]string) ([]Space, error) {
	spaces := make([]Space, 0, 16)
	pageToken := ""
	for len(spaces) < 500 {
		values := url.Values{"page_size": {fmt.Sprint(feishuPageSize)}}
		if pageToken != "" {
			values.Set("page_token", pageToken)
		}
		data, err := getWithRetry(ctx, client, base, paginateURL(feishuSpacesPath, values), headers)
		if err != nil {
			return nil, err
		}
		for _, row := range rows(data["items"]) {
			id := text(row["space_id"])
			if !ValidID(id) {
				continue
			}
			name := text(row["name"], row["description"])
			if name == "" {
				name = id
			}
			spaces = append(spaces, Space{ID: id, Name: clip(name, 200)})
		}
		pageToken = text(data["page_token"])
		if pageToken == "" || data["has_more"] != true {
			break
		}
	}
	return spaces, nil
}

// feishuNodes lists one level of a wiki space. parentToken names the node
// whose children are wanted; empty lists the space's roots, which is where a
// full tree walk starts.
func feishuNodes(ctx context.Context, client Doer, base string, headers map[string]string, spaceID, parentToken string) ([]Node, error) {
	path := fmt.Sprintf(feishuNodesPath, url.PathEscape(spaceID))
	nodes := make([]Node, 0, feishuPageSize)
	pageToken := ""
	for {
		values := url.Values{"page_size": {fmt.Sprint(feishuPageSize)}}
		if parentToken != "" {
			values.Set("parent_node_token", parentToken)
		}
		if pageToken != "" {
			values.Set("page_token", pageToken)
		}
		data, err := getWithRetry(ctx, client, base, paginateURL(path, values), headers)
		if err != nil {
			return nil, err
		}
		for _, row := range rows(data["items"]) {
			id := text(row["node_token"])
			if !ValidID(id) {
				continue
			}
			// A node's parent is the node it hangs from; the space's own roots
			// have none, so the tree builder treats them as top-level pages.
			parent := text(row["parent_node_token"])
			if parent == "" && parentToken != "" {
				parent = parentToken
			}
			nodes = append(nodes, Node{
				ID:       id,
				ParentID: parent,
				Title:    clip(text(row["title"]), 300),
				HasChild: row["has_child"] == true,
			})
		}
		pageToken = text(data["page_token"])
		if pageToken == "" || data["has_more"] != true {
			break
		}
	}
	return nodes, nil
}

// feishuTree walks a space's node tree one level at a time and returns it
// flat. Feishu lists children per node, so the whole tree only exists after
// every node with children has been expanded.
func feishuTree(ctx context.Context, client Doer, base string, headers map[string]string, spaceID, startToken string) ([]Node, error) {
	const budget = 5000
	queue := []string{startToken}
	seen := map[string]bool{startToken: true}
	nodes := make([]Node, 0, 128)
	for len(queue) > 0 && len(nodes) < budget {
		parent := queue[0]
		queue = queue[1:]
		level, err := feishuNodes(ctx, client, base, headers, spaceID, parent)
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

// feishuDocumentToken reports whether a page id names a cloud document rather
// than a wiki node. A wiki node token starts with "wik"; the cloud documents
// (docx "doxcn", legacy doc "doccn", sheet "shtcn", bitable "bascn") do not.
func feishuDocumentToken(id string) bool {
	return !strings.HasPrefix(id, "wik")
}

// feishuDocumentTree is the tree of a document the application was added to:
// one node, because a cloud document has no page tree of its own.
func feishuDocumentTree(ctx context.Context, client Doer, base string, headers map[string]string, documentID string) (TreeReply, error) {
	title, err := feishuDocumentTitle(ctx, client, base, headers, documentID)
	if err != nil {
		return TreeReply{}, err
	}
	if title == "" {
		title = documentID
	}
	return TreeReply{Nodes: []Node{{ID: documentID, Title: clip(title, 300)}}}, nil
}

// feishuDocumentTitle reads one cloud document's title.
func feishuDocumentTitle(ctx context.Context, client Doer, base string, headers map[string]string, documentID string) (string, error) {
	data, err := getWithRetry(ctx, client, base, feishuDocumentPath(documentID), headers)
	if err != nil {
		return "", err
	}
	document, _ := data["document"].(map[string]any)
	if title := text(document["title"], data["title"]); title != "" {
		return title, nil
	}
	return "", nil
}

// feishuDocumentPage reads one cloud document's body as Markdown.
func feishuDocumentPage(ctx context.Context, client Doer, base string, headers map[string]string, documentID string) (PagePayload, error) {
	title, err := feishuDocumentTitle(ctx, client, base, headers, documentID)
	if err != nil {
		return PagePayload{}, err
	}
	page := PagePayload{ID: documentID, Title: clip(title, 300), Format: "markdown"}
	body, attachments, err := feishuDocument(ctx, client, base, headers, documentID)
	if err != nil {
		// A legacy document has no docx blocks; its plain-text export is the
		// body that still mirrors.
		if legacy, legacyErr := feishuLegacyDocument(ctx, client, base, headers, documentID); legacyErr == nil {
			page.Body = legacy
			return page, nil
		}
		return PagePayload{}, err
	}
	page.Body = body
	page.Attachments = attachments
	return page, nil
}

// feishuLegacyDocument reads the raw text of a document created before docx.
func feishuLegacyDocument(ctx context.Context, client Doer, base string, headers map[string]string, documentID string) (string, error) {
	data, err := getWithRetry(ctx, client, base, "/open-apis/doc/v2/"+url.PathEscape(documentID)+"/raw_content", headers)
	if err != nil {
		return "", err
	}
	if content, ok := data["content"].(string); ok && strings.TrimSpace(content) != "" {
		return content, nil
	}
	return "", errors.New("Feishu returned no document content")
}

// feishuDocumentPath is the docx document metadata read.
func feishuDocumentPath(documentID string) string {
	return "/open-apis/docx/v1/documents/" + url.PathEscape(documentID)
}

// feishuPage reads one wiki node's document body.
func feishuPage(ctx context.Context, client Doer, base string, headers map[string]string, nodeToken string) (PagePayload, error) {
	values := url.Values{"token": {nodeToken}, "obj_type": {"wiki"}}
	node, err := getWithRetry(ctx, client, base, paginateURL(feishuGetNodePath, values), headers)
	if err != nil {
		return PagePayload{}, err
	}
	entity, _ := node["node"].(map[string]any)
	objToken := text(entity["obj_token"])
	objType := text(entity["obj_type"])
	if objToken == "" || !ValidID(objToken) {
		return PagePayload{}, errors.New("Feishu returned no document for this node")
	}
	page := PagePayload{ID: nodeToken, Title: clip(text(entity["title"]), 300), Format: "markdown"}
	if objType != "" && objType != "docx" && objType != "doc" {
		// A sheet, bitable or mindnote has no document body to mirror; keep a
		// link instead of an empty page.
		page.Body = fmt.Sprintf("> 这是一个 %s 类型的节点，暂不支持同步其内容。", objType)
		return page, nil
	}
	body, attachments, err := feishuDocument(ctx, client, base, headers, objToken)
	if err != nil {
		return PagePayload{}, err
	}
	page.Body = body
	page.Attachments = attachments
	return page, nil
}

// feishuDocument reads every block of one docx and converts it to Markdown.
func feishuDocument(ctx context.Context, client Doer, base string, headers map[string]string, documentID string) (string, []Attachment, error) {
	path := fmt.Sprintf(feishuBlocksPath, url.PathEscape(documentID))
	items := make([]map[string]any, 0, 256)
	pageToken := ""
	for len(items) < 5000 {
		values := url.Values{"page_size": {"500"}, "document_revision_id": {"-1"}}
		if pageToken != "" {
			values.Set("page_token", pageToken)
		}
		data, err := getWithRetry(ctx, client, base, paginateURL(path, values), headers)
		if err != nil {
			return "", nil, err
		}
		items = append(items, rows(data["items"])...)
		pageToken = text(data["page_token"])
		if pageToken == "" || data["has_more"] != true {
			break
		}
	}
	if len(items) == 0 {
		return "", nil, nil
	}
	markdown, attachments := feishuBlocksToMarkdown(items, documentID)
	return markdown, attachments, nil
}
