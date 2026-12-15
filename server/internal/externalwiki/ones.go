package externalwiki

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
)

// onesRead reads an ONES Wiki through its OpenAPI. ONES accepts only a
// personal access token there, and the token names no team, so a team is part
// of every read.
func onesRead(client Doer, base, operation string, args Args, cred Credential) (any, error) {
	if cred.PAT == "" {
		return nil, failf(http.StatusUnauthorized, "ONES sync needs a personal access token")
	}
	headers := onesHeaders(cred, true)
	ctx := context.Background()
	if operation == "teams" {
		data, err := getWithRetry(ctx, client, base, "/openapi/v2/account/teams?limit=100", headers)
		if err != nil {
			return nil, err
		}
		result := make([]Team, 0, 8)
		for _, row := range rows(data["teams"], data["list"]) {
			id := text(row["uuid"], row["id"])
			if !ValidID(id) {
				continue
			}
			name := text(row["name"], row["title"])
			if name == "" {
				name = id
			}
			result = append(result, Team{ID: id, Name: clip(name, 200)})
		}
		return TeamsReply{Teams: result}, nil
	}
	if !ValidID(args.Team) {
		return nil, failf(http.StatusBadRequest, "ONES sync needs the team the token belongs to")
	}
	team := url.QueryEscape(args.Team)
	switch operation {
	case "spaces":
		data, err := getWithRetry(ctx, client, base, "/openapi/v2/wiki/spaces?teamID="+team+"&limit=50", headers)
		if err != nil {
			return nil, err
		}
		spaces := make([]Space, 0, 16)
		for _, row := range rows(data["spaces"], data["list"]) {
			id := text(row["id"], row["uuid"], row["spaceID"])
			if !ValidID(id) {
				continue
			}
			name := text(row["title"], row["name"])
			if name == "" {
				name = id
			}
			spaces = append(spaces, Space{ID: id, Name: clip(name, 200), RootID: text(row["homePageID"], row["homePageId"], row["pageID"])})
		}
		return SpacesReply{Spaces: spaces}, nil
	case "tree":
		if !ValidID(args.SpaceID) {
			return nil, errors.New("select a space before reading its pages")
		}
		data, err := getWithRetry(ctx, client, base, "/openapi/v2/wiki/spaces/"+url.PathEscape(args.SpaceID)+"/pages?teamID="+team+"&limit=500", headers)
		if err != nil {
			return nil, err
		}
		nodes := make([]Node, 0, 64)
		for _, row := range rows(data["pages"]) {
			id := text(row["id"])
			if !ValidID(id) {
				continue
			}
			nodes = append(nodes, Node{ID: id, ParentID: text(row["parentID"], row["parentId"]), Title: clip(text(row["title"]), 300)})
		}
		return TreeReply{Nodes: nodes}, nil
	case "page":
		if !ValidID(args.PageID) {
			return nil, errors.New("select a page before reading it")
		}
		data, err := getWithRetry(ctx, client, base, "/openapi/v2/wiki/pages/"+url.PathEscape(args.PageID)+"?teamID="+team, headers)
		if err != nil {
			return nil, err
		}
		title := text(data["title"])
		// ONES answers the page body either as JSON text or as the parsed
		// document, depending on its version. Both are the same collaboration
		// document, so both are handed on as JSON.
		raw, ok := onesContentJSON(data["content"])
		if !ok || strings.TrimSpace(title) == "" {
			return nil, errors.New("ONES did not return a collaboration page")
		}
		var blocks map[string]any
		if json.Unmarshal([]byte(raw), &blocks) != nil || blocks["blocks"] == nil {
			return nil, errors.New("ONES did not return a collaboration page")
		}
		return PagePayload{ID: args.PageID, Title: clip(title, 300), Format: "blocks", Body: raw}, nil
	case "asset":
		return nil, errors.New("ONES wiki attachments cannot be downloaded through this connection")
	}
	return nil, fmt.Errorf("unsupported ONES read %q", operation)
}

// onesContentJSON turns the body ONES returned into the JSON text the block
// converter reads. ONES sends it as a JSON string in some versions and as the
// parsed object in others; a body that is neither is not a collaboration page.
func onesContentJSON(value any) (string, bool) {
	switch content := value.(type) {
	case string:
		if strings.TrimSpace(content) == "" {
			return "", false
		}
		return content, true
	case map[string]any:
		raw, err := json.Marshal(content)
		if err != nil {
			return "", false
		}
		return string(raw), true
	case []any:
		raw, err := json.Marshal(map[string]any{"blocks": content})
		if err != nil {
			return "", false
		}
		return string(raw), true
	}
	return "", false
}

// onesHeaders builds the headers ONES needs: a bearer token plus the CSRF
// handshake it requires before answering a bearer read.
func onesHeaders(cred Credential, csrf bool) map[string]string {
	headers := bearerAuth(cred.PAT)
	if csrf {
		headers["X-REQUEST-CSRF-TOKEN"] = "1"
	}
	return headers
}

// basicToken encodes a domain account for Confluence's Basic auth.
func basicToken(username, secret string) string {
	return base64.StdEncoding.EncodeToString([]byte(username + ":" + secret))
}

// basicOrBearer picks the Authorization header a Confluence read uses.
func basicOrBearer(cred Credential) (map[string]string, error) {
	if cred.PAT != "" {
		return bearerAuth(cred.PAT), nil
	}
	if cred.Username == "" || cred.Secret == "" {
		return nil, failf(http.StatusUnauthorized, "a personal access token or a domain account is required")
	}
	return basicAuth(cred.Username, cred.Secret), nil
}
