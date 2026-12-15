package externalwiki

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net/url"
	"strings"
)

// confluenceRead reads a Confluence Data Center wiki through its REST API.
func confluenceRead(client Doer, base, operation string, args Args, cred Credential) (any, error) {
	headers, err := basicOrBearer(cred)
	if err != nil {
		return nil, err
	}
	ctx := context.Background()
	query := func(values url.Values) string {
		if len(values) == 0 {
			return ""
		}
		return "?" + values.Encode()
	}

	if operation == "teams" {
		// Confluence has no team concept: one site is one connection.
		return TeamsReply{}, nil
	}
	switch operation {
	case "spaces":
		// Naming the account lets the picker show who the connection is.
		account := ""
		if user, err := getWithRetry(ctx, client, base, "/rest/api/user/current", headers); err == nil {
			account = text(user["username"], user["name"], user["displayName"])
		} else {
			// A rejected credential is the one failure worth stopping for; a
			// site that does not answer the "who am I" read still lists spaces.
			if errors.Is(err, ErrCredentialRejected) || errors.Is(err, ErrUnreachable) {
				return nil, err
			}
		}
		spaces := make([]Space, 0, 16)
		start := 0
		for len(spaces) < 500 {
			values := url.Values{"limit": {"100"}, "start": {fmt.Sprint(start)}, "type": {"global"}}
			data, err := getWithRetry(ctx, client, base, "/rest/api/space"+query(values), headers)
			if err != nil {
				return nil, err
			}
			list := rows(data["results"])
			for _, row := range list {
				key := text(row["key"])
				if !ValidID(key) {
					continue
				}
				name := text(row["name"])
				if name == "" {
					name = key
				}
				spaces = append(spaces, Space{ID: key, Name: clip(name, 200)})
			}
			if len(list) < 100 {
				break
			}
			start += len(list)
		}
		return SpacesReply{Account: account, Spaces: spaces}, nil
	case "tree":
		clauses := []string{"type = page"}
		switch {
		case args.RootID != "":
			clauses = append(clauses, "(id = "+cqlID(args.RootID)+" OR ancestor = "+cqlID(args.RootID)+")")
		case args.SpaceID != "" && ValidID(args.SpaceID):
			clauses = append(clauses, `space = "`+args.SpaceID+`"`)
		default:
			return nil, errors.New("provide a space key or a root page id to sync")
		}
		cql := strings.Join(clauses, " AND ") + " ORDER BY created ASC"
		nodes := make([]Node, 0, 64)
		start := 0
		for len(nodes) < 5000 {
			values := url.Values{"cql": {cql}, "limit": {"100"}, "start": {fmt.Sprint(start)}, "expand": {"version,ancestors"}}
			data, err := getWithRetry(ctx, client, base, "/rest/api/content/search"+query(values), headers)
			if err != nil {
				return nil, err
			}
			list := rows(data["results"])
			for _, row := range list {
				id := text(row["id"])
				if !ValidID(id) {
					continue
				}
				parent := ""
				if ancestors, ok := row["ancestors"].([]any); ok && len(ancestors) > 0 {
					if nearest, ok := ancestors[len(ancestors)-1].(map[string]any); ok {
						parent = text(nearest["id"])
					}
				}
				if args.RootID != "" && id == args.RootID {
					parent = ""
				}
				updated := ""
				if version, ok := row["version"].(map[string]any); ok {
					updated = text(version["when"])
				}
				nodes = append(nodes, Node{ID: id, ParentID: parent, Title: clip(text(row["title"]), 300), UpdatedAt: updated})
			}
			if len(list) < 100 {
				break
			}
			start += len(list)
		}
		return TreeReply{Nodes: nodes}, nil
	case "page":
		if !ValidID(args.PageID) {
			return nil, errors.New("select a page before reading it")
		}
		data, err := getWithRetry(ctx, client, base, "/rest/api/content/"+url.PathEscape(args.PageID)+"?expand=body.storage,version", headers)
		if err != nil {
			return nil, err
		}
		body, ok := data["body"].(map[string]any)
		storage, okStorage := body["storage"].(map[string]any)
		value := text(storage["value"])
		if !ok || !okStorage || value == "" {
			return nil, errors.New("Confluence returned no page body")
		}
		attachments := make([]Attachment, 0, 8)
		start := 0
		for len(attachments) < 200 {
			values := url.Values{"limit": {"100"}, "start": {fmt.Sprint(start)}, "expand": {"metadata,extensions"}}
			list, err := getWithRetry(ctx, client, base, "/rest/api/content/"+url.PathEscape(args.PageID)+"/child/attachment"+query(values), headers)
			if err != nil {
				return nil, err
			}
			page := rows(list["results"])
			for _, row := range page {
				id := text(row["id"])
				if !ValidID(id) {
					continue
				}
				contentType, size := "", int64(0)
				if metadata, ok := row["metadata"].(map[string]any); ok {
					contentType = text(metadata["mediaType"])
				}
				if extensions, ok := row["extensions"].(map[string]any); ok {
					if f, ok := number(extensions["fileSize"]); ok {
						size = int64(f)
					}
				}
				attachments = append(attachments, Attachment{ID: id, Filename: clip(text(row["title"]), 255), ContentType: contentType, SizeBytes: size})
			}
			if len(page) < 100 {
				break
			}
			start += len(page)
		}
		updated := ""
		if version, ok := data["version"].(map[string]any); ok {
			updated = text(version["when"])
		}
		return PagePayload{ID: args.PageID, Title: clip(text(data["title"]), 300), UpdatedAt: updated, Format: "storage", Body: value, Attachments: attachments}, nil
	case "asset":
		if !ValidID(args.AssetID) {
			return nil, errors.New("select an attachment before downloading it")
		}
		meta, err := getWithRetry(ctx, client, base, "/rest/api/content/"+url.PathEscape(args.AssetID)+"?expand=metadata", headers)
		if err != nil {
			return nil, err
		}
		data, contentType, err := getBytes(ctx, client, base, "/rest/api/content/"+url.PathEscape(args.AssetID)+"/download", headers, AttachmentBytes)
		if errors.Is(err, ErrTooLarge) {
			return Asset{TooLarge: true}, nil
		}
		if err != nil {
			return nil, err
		}
		filename := text(meta["title"])
		if filename == "" {
			filename = args.AssetID
		}
		return Asset{Filename: clip(filename, 255), ContentType: contentType, ContentBase64: base64.StdEncoding.EncodeToString(data)}, nil
	}
	return nil, fmt.Errorf("unsupported Confluence read %q", operation)
}

// AttachmentBytes bounds one attachment a read may carry back.
const AttachmentBytes = 1 << 20

func cqlID(id string) string {
	if !ValidID(id) {
		return "0"
	}
	return id
}
