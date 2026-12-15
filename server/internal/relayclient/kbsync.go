//go:build linux || windows

package relayclient

// Knowledge-base sync runs here, in the station itself: the server asks for a
// provider read (spaces, tree, page, asset) and the station talks to the
// upstream wiki over its REST API. Nothing about a sync depends on an MCP
// server, an adapter package or Python being installed on the station — adding
// a platform means adding a provider to this file.
//
// The request body is a bounded JSON object of ids; credentials arrive in the
// call's auth (a personal access token, or the member's domain account).

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

const (
	// kbSyncReplyBytes bounds one read reply. A page body and its tree fit
	// comfortably; an oversized reply fails the call instead of the station.
	kbSyncReplyBytes = 8 << 20
	// kbSyncAttachmentBytes mirrors the sync engine's per-asset limit.
	kbSyncAttachmentBytes = 1 << 20
	kbSyncTimeout         = 60 * time.Second
	// kbSyncDefaultOnes and kbSyncDefaultConfluence are the sites this
	// deployment syncs from. A resource may name its own target instead.
	kbSyncDefaultOnes       = "https://ones.poissonsoft.com"
	kbSyncDefaultConfluence = "https://wiki.poissonsoft.com"
)

// kbSyncArgs is the request body of one sync read. Only the fields the
// operation needs may be set.
type kbSyncArgs struct {
	Team    string `json:"team,omitempty"`
	SpaceID string `json:"space_id,omitempty"`
	RootID  string `json:"root_id,omitempty"`
	PageID  string `json:"page_id,omitempty"`
	AssetID string `json:"asset_id,omitempty"`
}

type kbSyncSpace struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	RootID string `json:"root_id,omitempty"`
}

// kbSyncTeam is one ONES team a token belongs to. A token names no team, so
// the picker offers these before any space read.
type kbSyncTeam struct {
	ID   string `json:"id"`
	Name string `json:"name,omitempty"`
}

type kbSyncNode struct {
	ID        string `json:"id"`
	ParentID  string `json:"parent_id,omitempty"`
	Title     string `json:"title"`
	UpdatedAt string `json:"updated_at,omitempty"`
}

type kbSyncAttachment struct {
	ID          string `json:"id"`
	Filename    string `json:"filename"`
	ContentType string `json:"content_type,omitempty"`
	SizeBytes   int64  `json:"size_bytes,omitempty"`
}

// kbSyncPage is one page body. Format names how the server must read Body:
// "storage" is Confluence storage HTML, "blocks" is ONES collaboration JSON.
type kbSyncPage struct {
	ID          string             `json:"id"`
	Title       string             `json:"title"`
	UpdatedAt   string             `json:"updated_at,omitempty"`
	Format      string             `json:"format"`
	Body        string             `json:"body"`
	Attachments []kbSyncAttachment `json:"attachments,omitempty"`
}

type kbSyncAsset struct {
	Filename      string `json:"filename"`
	ContentType   string `json:"content_type"`
	ContentBase64 string `json:"content_base64"`
	TooLarge      bool   `json:"too_large,omitempty"`
}

type kbSyncSpacesReply struct {
	Account string        `json:"account,omitempty"`
	Spaces  []kbSyncSpace `json:"spaces"`
}

type kbSyncTeamsReply struct {
	Teams []kbSyncTeam `json:"teams"`
}

type kbSyncTreeReply struct {
	Account string       `json:"account,omitempty"`
	Nodes   []kbSyncNode `json:"nodes"`
}

// kbSyncCredential is what the call's auth amounts to at the upstream service.
type kbSyncCredential struct {
	bearer   string
	username string
	secret   string
}

func kbSyncCredentialOf(auth relayprotocol.Auth) (kbSyncCredential, error) {
	if auth.PAT != "" {
		return kbSyncCredential{bearer: auth.PAT}, nil
	}
	if auth.Username == "" || auth.Secret == "" {
		return kbSyncCredential{}, errors.New("a personal access token or a domain account is required")
	}
	return kbSyncCredential{username: auth.Username, secret: auth.Secret}, nil
}

func (c kbSyncCredential) basic() string {
	return "Basic " + base64.StdEncoding.EncodeToString([]byte(c.username+":"+c.secret))
}

// kbSyncBaseURL resolves the upstream site: the resource target when the
// operator configured one, otherwise this deployment's default for the
// provider.
func kbSyncBaseURL(r resource, provider string) (string, error) {
	raw := strings.TrimSpace(r.Target)
	if raw == "" {
		switch provider {
		case relayprotocol.ProviderOnes:
			raw = kbSyncDefaultOnes
		case relayprotocol.ProviderConflue:
			raw = kbSyncDefaultConfluence
		default:
			return "", fmt.Errorf("unsupported sync provider %q", provider)
		}
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme != "https" || parsed.Hostname() == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", errors.New("the sync site is not a plain https URL")
	}
	return strings.TrimSuffix(parsed.String(), "/"), nil
}

func validKBSyncID(value string) bool {
	if len(value) == 0 || len(value) > 128 {
		return false
	}
	for _, char := range value {
		if !('a' <= char && char <= 'z' || 'A' <= char && char <= 'Z' || '0' <= char && char <= '9' || char == '-' || char == '_' || char == '.') {
			return false
		}
	}
	return true
}

// readKBSyncArgs parses the bounded argument object.
func readKBSyncArgs(body io.Reader, length int64) (kbSyncArgs, error) {
	var args kbSyncArgs
	raw, err := io.ReadAll(io.LimitReader(body, relayprotocol.MaxKBSyncArgSize+1))
	if err != nil || int64(len(raw)) > relayprotocol.MaxKBSyncArgSize || (length >= 0 && int64(len(raw)) != length) {
		return args, errInvalid
	}
	if strictJSON(raw, &args) != nil {
		return kbSyncArgs{}, errInvalid
	}
	for _, id := range []string{args.Team, args.SpaceID, args.PageID, args.AssetID} {
		if id != "" && !validKBSyncID(id) {
			return kbSyncArgs{}, errInvalid
		}
	}
	if args.RootID != "" && !validKBSyncID(args.RootID) {
		return kbSyncArgs{}, errInvalid
	}
	return args, nil
}

// kbSyncAttempts bounds how often one read is tried. Every sync read is an
// idempotent GET, and ONES (or the gateway in front of it) answers a heavy
// tree read with a transient 5xx often enough that one failure must not end a
// run: a retried read is what turns "同步失败" into a slow success.
const kbSyncAttempts = 3

// kbSyncRetryable reports whether a failed read is worth repeating.
func kbSyncRetryable(err error) bool {
	if errors.Is(err, errUpstream) {
		return true
	}
	var upstream *relayUpstreamStatus
	if errors.As(err, &upstream) {
		return upstream.status == http.StatusTooManyRequests || upstream.status >= http.StatusInternalServerError
	}
	return false
}

// kbSyncRetryDelay spaces the attempts far enough apart for a throttled
// upstream to recover, without outliving the call's timeout.
func kbSyncRetryDelay(attempt int) time.Duration {
	return time.Duration(attempt) * 400 * time.Millisecond
}

// kbSyncGet fetches one JSON object from the upstream site, retrying a read
// that fails transiently.
func kbSyncGet(ctx context.Context, client *http.Client, base, path string, cred kbSyncCredential) (map[string]any, error) {
	var lastErr error
	for attempt := 1; attempt <= kbSyncAttempts; attempt++ {
		reply, err := kbSyncGetOnce(ctx, client, base, path, cred)
		if err == nil {
			return reply, nil
		}
		lastErr = err
		if attempt == kbSyncAttempts || !kbSyncRetryable(err) {
			break
		}
		timer := time.NewTimer(kbSyncRetryDelay(attempt))
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil, errUpstream
		case <-timer.C:
		}
	}
	return nil, lastErr
}

// kbSyncGetOnce performs one JSON read.
func kbSyncGetOnce(ctx context.Context, client *http.Client, base, path string, cred kbSyncCredential) (map[string]any, error) {
	authorization := cred.bearer
	if authorization == "" {
		authorization = cred.basic()
	}
	if strings.HasPrefix(authorization, "Basic ") {
		authorization = cred.basic()
	} else {
		authorization = "Bearer " + cred.bearer
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, base+path, nil)
	if err != nil {
		return nil, errUpstream
	}
	request.Header.Set("Accept", "application/json")
	request.Header.Set("Authorization", authorization)
	// ONES answers a bearer read only when it is asked for a CSRF token; other
	// sites ignore the header.
	request.Header.Set("X-REQUEST-CSRF-TOKEN", "1")
	response, err := client.Do(request)
	if err != nil {
		return nil, errUpstream
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusUnauthorized || response.StatusCode == http.StatusForbidden {
		return nil, errUnauthorized
	}
	if response.StatusCode != http.StatusOK {
		// Throttling and upstream failures keep their status so the caller can
		// tell a rate limit from a broken site; anything else is reported as a
		// bad gateway, never as the station's own 400/403 rejection.
		return nil, &relayUpstreamStatus{status: kbSyncUpstreamStatus(response.StatusCode)}
	}
	raw, err := io.ReadAll(io.LimitReader(response.Body, kbSyncReplyBytes+1))
	if err != nil || len(raw) > kbSyncReplyBytes {
		return nil, errUpstream
	}
	var reply map[string]any
	if json.Unmarshal(raw, &reply) != nil {
		return nil, errUpstream
	}
	return kbSyncEnvelope(reply)
}

// kbSyncUpstreamStatus keeps the upstream status when it means something the
// caller acts on, and collapses everything else to a bad gateway.
func kbSyncUpstreamStatus(status int) int {
	switch {
	case status == http.StatusTooManyRequests:
		return http.StatusTooManyRequests
	case status >= http.StatusInternalServerError:
		return status
	default:
		return http.StatusBadGateway
	}
}

// kbSyncEnvelope unwraps the {"result":"SUCCESS","data":{...}} wrapper ONES
// puts around every OpenAPI reply, so callers always read the payload the
// provider documents. A FAIL envelope becomes an error naming what ONES
// refused, instead of a reply that parses as empty.
func kbSyncEnvelope(reply map[string]any) (map[string]any, error) {
	switch result := kbSyncText(reply["result"]); result {
	case "SUCCESS":
		if data, ok := reply["data"].(map[string]any); ok {
			return data, nil
		}
	case "FAIL":
		detail := reply["data"]
		message := kbSyncText(reply["message"], reply["error"], reply["reason"])
		if message == "" {
			if inner, ok := detail.(map[string]any); ok {
				message = kbSyncText(inner["message"], inner["error"], inner["reason"])
			}
		}
		if message == "" {
			message = kbSyncText(reply["code"])
		}
		if message == "" {
			message = "the request was refused"
		}
		return nil, fmt.Errorf("ONES refused the read: %s", kbSyncClip(message, 300))
	}
	return reply, nil
}

// kbSyncGetBytes fetches one bounded binary body, for attachments.
func kbSyncGetBytes(ctx context.Context, client *http.Client, base, path string, cred kbSyncCredential, limit int64) ([]byte, string, error) {
	authorization := "Bearer " + cred.bearer
	if cred.bearer == "" {
		authorization = cred.basic()
	}
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, base+path, nil)
	if err != nil {
		return nil, "", errUpstream
	}
	request.Header.Set("Authorization", authorization)
	request.Header.Set("X-REQUEST-CSRF-TOKEN", "1")
	response, err := client.Do(request)
	if err != nil {
		return nil, "", errUpstream
	}
	defer response.Body.Close()
	if response.StatusCode == http.StatusUnauthorized || response.StatusCode == http.StatusForbidden {
		return nil, "", errUnauthorized
	}
	if response.StatusCode != http.StatusOK {
		return nil, "", &relayUpstreamStatus{status: http.StatusBadGateway}
	}
	data, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil {
		return nil, "", errUpstream
	}
	if int64(len(data)) > limit {
		return nil, "", errTooLarge
	}
	contentType := response.Header.Get("Content-Type")
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	return data, contentType, nil
}

var errTooLarge = errors.New("kb sync: object exceeds the size limit")

// relayUpstreamStatus carries an upstream status to the call result.
type relayUpstreamStatus struct{ status int }

func (e *relayUpstreamStatus) Error() string {
	return fmt.Sprintf("upstream returned HTTP %d", e.status)
}

// runKBSync performs one native sync read and returns its JSON reply.
func runKBSync(ctx context.Context, client *http.Client, r resource, req relayprotocol.Request, auth relayprotocol.Auth, body io.Reader) (*http.Response, error) {
	if !req.ValidKBSyncCall() {
		return nil, errInvalid
	}
	args, err := readKBSyncArgs(body, req.ContentLength)
	if err != nil {
		return nil, err
	}
	cred, err := kbSyncCredentialOf(auth)
	if err != nil {
		return nil, errDenied
	}
	base, err := kbSyncBaseURL(r, req.Provider)
	if err != nil {
		return nil, errInvalid
	}
	ctx, cancel := context.WithTimeout(ctx, kbSyncTimeout)
	defer cancel()
	var reply any
	switch req.Provider {
	case relayprotocol.ProviderOnes:
		reply, err = onesKBSync(ctx, client, base, req.Operation, args, cred)
	case relayprotocol.ProviderConflue:
		reply, err = confluenceKBSync(ctx, client, base, req.Operation, args, cred)
	default:
		return nil, errInvalid
	}
	if err != nil {
		return nil, err
	}
	data, err := json.Marshal(reply)
	if err != nil {
		return nil, errUpstream
	}
	return rpcResult(http.StatusOK, data), nil
}

// onesKBSync reads an ONES wiki through its OpenAPI. ONES accepts only a
// personal access token there, and the token names no team, so a team is part
// of every read.
func onesKBSync(ctx context.Context, client *http.Client, base, operation string, args kbSyncArgs, cred kbSyncCredential) (any, error) {
	if cred.bearer == "" {
		return nil, errors.New("ONES sync needs a personal access token")
	}
	if operation == "teams" {
		// The token's own teams, read before a team is chosen.
		data, err := kbSyncGet(ctx, client, base, "/openapi/v2/account/teams?limit=100", cred)
		if err != nil {
			return nil, err
		}
		rows := kbSyncRows(data["teams"], data["list"])
		teams := make([]kbSyncTeam, 0, len(rows))
		for _, row := range rows {
			id := kbSyncText(row["uuid"], row["id"])
			if !validKBSyncID(id) {
				continue
			}
			name := kbSyncText(row["name"], row["title"])
			if name == "" {
				name = id
			}
			teams = append(teams, kbSyncTeam{ID: id, Name: kbSyncClip(name, 200)})
		}
		return kbSyncTeamsReply{Teams: teams}, nil
	}
	if !validKBSyncID(args.Team) {
		return nil, errors.New("ONES sync needs the team the token belongs to")
	}
	team := url.QueryEscape(args.Team)
	switch operation {
	case "spaces":
		data, err := kbSyncGet(ctx, client, base, "/openapi/v2/wiki/spaces?teamID="+team+"&limit=50", cred)
		if err != nil {
			return nil, err
		}
		rows := kbSyncRows(data["spaces"], data["list"])
		spaces := make([]kbSyncSpace, 0, len(rows))
		for _, row := range rows {
			id := kbSyncText(row["id"], row["uuid"], row["spaceID"])
			if !validKBSyncID(id) {
				continue
			}
			name := kbSyncText(row["title"], row["name"])
			if name == "" {
				name = id
			}
			spaces = append(spaces, kbSyncSpace{ID: id, Name: kbSyncClip(name, 200), RootID: kbSyncText(row["homePageID"], row["homePageId"], row["pageID"])})
		}
		return kbSyncSpacesReply{Spaces: spaces}, nil
	case "tree":
		if !validKBSyncID(args.SpaceID) {
			return nil, errors.New("select a space before reading its pages")
		}
		data, err := kbSyncGet(ctx, client, base, "/openapi/v2/wiki/spaces/"+url.PathEscape(args.SpaceID)+"/pages?teamID="+team+"&limit=500", cred)
		if err != nil {
			return nil, err
		}
		nodes := make([]kbSyncNode, 0, 64)
		for _, row := range kbSyncRows(data["pages"]) {
			id := kbSyncText(row["id"])
			if !validKBSyncID(id) {
				continue
			}
			nodes = append(nodes, kbSyncNode{ID: id, ParentID: kbSyncText(row["parentID"], row["parentId"]), Title: kbSyncClip(kbSyncText(row["title"]), 300)})
		}
		return kbSyncTreeReply{Nodes: nodes}, nil
	case "page":
		if !validKBSyncID(args.PageID) {
			return nil, errors.New("select a page before reading it")
		}
		data, err := kbSyncGet(ctx, client, base, "/openapi/v2/wiki/pages/"+url.PathEscape(args.PageID)+"?teamID="+team, cred)
		if err != nil {
			return nil, err
		}
		title := kbSyncText(data["title"])
		raw, ok := data["content"].(string)
		if !ok || strings.TrimSpace(title) == "" {
			return nil, errors.New("ONES did not return a collaboration page")
		}
		var blocks map[string]any
		if json.Unmarshal([]byte(raw), &blocks) != nil || blocks["blocks"] == nil {
			return nil, errors.New("ONES did not return a collaboration page")
		}
		return kbSyncPage{ID: args.PageID, Title: kbSyncClip(title, 300), Format: "blocks", Body: raw}, nil
	case "asset":
		return nil, errors.New("ONES wiki attachments cannot be downloaded through the relay")
	}
	return nil, errInvalid
}

// confluenceKBSync reads a Confluence Data Center wiki through its REST API.
func confluenceKBSync(ctx context.Context, client *http.Client, base, operation string, args kbSyncArgs, cred kbSyncCredential) (any, error) {
	query := func(values url.Values) string {
		return "?" + values.Encode()
	}
	if operation == "teams" {
		// Confluence has no team concept: one site is one connection.
		return kbSyncTeamsReply{}, nil
	}
	switch operation {
	case "spaces":
		// Naming the account lets the picker show who the connection is.
		account := ""
		if user, err := kbSyncGet(ctx, client, base, "/rest/api/user/current", cred); err == nil {
			account = kbSyncText(user["username"], user["name"], user["displayName"])
		} else if errors.Is(err, errUnauthorized) {
			return nil, err
		}
		spaces := make([]kbSyncSpace, 0, 16)
		start := 0
		for len(spaces) < 500 {
			values := url.Values{"limit": {"100"}, "start": {fmt.Sprint(start)}, "type": {"global"}}
			data, err := kbSyncGet(ctx, client, base, "/rest/api/space"+query(values), cred)
			if err != nil {
				return nil, err
			}
			rows := kbSyncRows(data["results"])
			for _, row := range rows {
				key := kbSyncText(row["key"])
				if !validKBSyncID(key) {
					continue
				}
				name := kbSyncText(row["name"])
				if name == "" {
					name = key
				}
				spaces = append(spaces, kbSyncSpace{ID: key, Name: kbSyncClip(name, 200)})
			}
			if len(rows) < 100 {
				break
			}
			start += len(rows)
		}
		return kbSyncSpacesReply{Account: account, Spaces: spaces}, nil
	case "tree":
		clauses := []string{"type = page"}
		switch {
		case args.RootID != "":
			clauses = append(clauses, "(id = "+kbSyncCQLID(args.RootID)+" OR ancestor = "+kbSyncCQLID(args.RootID)+")")
		case args.SpaceID != "" && validKBSyncID(args.SpaceID):
			clauses = append(clauses, `space = "`+args.SpaceID+`"`)
		default:
			return nil, errors.New("provide a space key or a root page id to sync")
		}
		cql := strings.Join(clauses, " AND ") + " ORDER BY created ASC"
		nodes := make([]kbSyncNode, 0, 64)
		start := 0
		for len(nodes) < 5000 {
			values := url.Values{"cql": {cql}, "limit": {"100"}, "start": {fmt.Sprint(start)}, "expand": {"version,ancestors"}}
			data, err := kbSyncGet(ctx, client, base, "/rest/api/content/search"+query(values), cred)
			if err != nil {
				return nil, err
			}
			rows := kbSyncRows(data["results"])
			for _, row := range rows {
				id := kbSyncText(row["id"])
				if !validKBSyncID(id) {
					continue
				}
				parent := ""
				if ancestors, ok := row["ancestors"].([]any); ok && len(ancestors) > 0 {
					if nearest, ok := ancestors[len(ancestors)-1].(map[string]any); ok {
						parent = kbSyncText(nearest["id"])
					}
				}
				if args.RootID != "" && id == args.RootID {
					parent = ""
				}
				updated := ""
				if version, ok := row["version"].(map[string]any); ok {
					updated = kbSyncText(version["when"])
				}
				nodes = append(nodes, kbSyncNode{ID: id, ParentID: parent, Title: kbSyncClip(kbSyncText(row["title"]), 300), UpdatedAt: updated})
			}
			if len(rows) < 100 {
				break
			}
			start += len(rows)
		}
		return kbSyncTreeReply{Nodes: nodes}, nil
	case "page":
		if !validKBSyncID(args.PageID) {
			return nil, errors.New("select a page before reading it")
		}
		data, err := kbSyncGet(ctx, client, base, "/rest/api/content/"+url.PathEscape(args.PageID)+"?expand=body.storage,version", cred)
		if err != nil {
			return nil, err
		}
		body, ok := data["body"].(map[string]any)
		storage, okStorage := body["storage"].(map[string]any)
		value := kbSyncText(storage["value"])
		if !ok || !okStorage || value == "" {
			return nil, errors.New("Confluence returned no page body")
		}
		attachments := make([]kbSyncAttachment, 0, 8)
		start := 0
		for len(attachments) < 200 {
			values := url.Values{"limit": {"100"}, "start": {fmt.Sprint(start)}, "expand": {"metadata,extensions"}}
			list, err := kbSyncGet(ctx, client, base, "/rest/api/content/"+url.PathEscape(args.PageID)+"/child/attachment"+query(values), cred)
			if err != nil {
				return nil, err
			}
			rows := kbSyncRows(list["results"])
			for _, row := range rows {
				id := kbSyncText(row["id"])
				if !validKBSyncID(id) {
					continue
				}
				contentType, size := "", int64(0)
				if metadata, ok := row["metadata"].(map[string]any); ok {
					contentType = kbSyncText(metadata["mediaType"])
				}
				if extensions, ok := row["extensions"].(map[string]any); ok {
					if number, ok := extensions["fileSize"].(float64); ok {
						size = int64(number)
					}
				}
				attachments = append(attachments, kbSyncAttachment{ID: id, Filename: kbSyncClip(kbSyncText(row["title"]), 255), ContentType: contentType, SizeBytes: size})
			}
			if len(rows) < 100 {
				break
			}
			start += len(rows)
		}
		updated := ""
		if version, ok := data["version"].(map[string]any); ok {
			updated = kbSyncText(version["when"])
		}
		return kbSyncPage{ID: args.PageID, Title: kbSyncClip(kbSyncText(data["title"]), 300), UpdatedAt: updated, Format: "storage", Body: value, Attachments: attachments}, nil
	case "asset":
		if !validKBSyncID(args.AssetID) {
			return nil, errors.New("select an attachment before downloading it")
		}
		meta, err := kbSyncGet(ctx, client, base, "/rest/api/content/"+url.PathEscape(args.AssetID)+"?expand=metadata", cred)
		if err != nil {
			return nil, err
		}
		data, contentType, err := kbSyncGetBytes(ctx, client, base, "/rest/api/content/"+url.PathEscape(args.AssetID)+"/download", cred, kbSyncAttachmentBytes)
		if errors.Is(err, errTooLarge) {
			return kbSyncAsset{TooLarge: true}, nil
		}
		if err != nil {
			return nil, err
		}
		filename := kbSyncText(meta["title"])
		if filename == "" {
			filename = args.AssetID
		}
		return kbSyncAsset{Filename: kbSyncClip(filename, 255), ContentType: contentType, ContentBase64: base64.StdEncoding.EncodeToString(data)}, nil
	}
	return nil, errInvalid
}

func kbSyncCQLID(id string) string {
	if !validKBSyncID(id) {
		return "0"
	}
	return id
}

// kbSyncRows reads a list of objects from one of the shapes the upstream APIs
// use for a collection.
func kbSyncRows(values ...any) []map[string]any {
	rows := make([]map[string]any, 0, 16)
	for _, value := range values {
		list, ok := value.([]any)
		if !ok {
			continue
		}
		for _, item := range list {
			if row, ok := item.(map[string]any); ok {
				rows = append(rows, row)
			}
		}
	}
	return rows
}

// kbSyncText returns the first non-empty string among the candidate fields.
func kbSyncText(values ...any) string {
	for _, value := range values {
		if text, ok := value.(string); ok && strings.TrimSpace(text) != "" {
			return strings.TrimSpace(text)
		}
	}
	return ""
}

func kbSyncClip(text string, limit int) string {
	if len(text) <= limit {
		return text
	}
	runes := []rune(text)
	if len(runes) <= limit {
		return text
	}
	return string(runes[:limit])
}
