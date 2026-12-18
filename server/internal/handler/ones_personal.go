package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/relay"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

func onesService(station, resource string) string {
	return "ones-mcp:" + station + ":" + resource
}

// Personal ONES grants are independent of automatic station token refresh.
// A failed lookup must not quietly start a new domain sign-in.
func (h *Handler) personalMCPContext(ctx context.Context, station, user string, req *relay.Request) (context.Context, error) {
	if req.Adapter != "ones" {
		return h.withRelayToken(ctx, station, user, req), nil
	}
	token, err := h.PoissonAccounts.Token(ctx, user, onesService(station, req.ResourceID), req.Auth.Username)
	if err != nil {
		return ctx, err
	}
	if token == "" {
		return h.withRelayToken(ctx, station, user, req), nil
	}
	req.Auth = relay.Auth{Mode: "personal", PAT: token}
	return ctx, nil
}

// PersonalOnesAuthorization never accepts a URL, arbitrary tool or query. The
// caller must confirm the exact station shown when the form was opened.
func (h *Handler) PersonalOnesAuthorization(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	user, verified := poissonVerifiedBrowserUser(r)
	if !verified || !h.secureBrowserRequest(r) || !auth.ValidateCSRF(r) {
		writeError(w, 403, "verified browser required")
		return
	}
	ws := workspaceIDFromURL(r, "id")
	wid, ok := parseUUIDOrBadRequest(w, ws, "workspace id")
	if !ok {
		return
	}
	if _, ok := h.workspaceMember(w, r, ws); !ok {
		return
	}
	id, ok := parseUUIDOrBadRequest(w, chi.URLParam(r, "serverId"), "server id")
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 35*time.Second)
	defer cancel()
	server, err := h.Queries.GetWorkspaceMcpServer(ctx, db.GetWorkspaceMcpServerParams{ID: id, WorkspaceID: wid})
	if err != nil {
		writeError(w, 404, "server not found")
		return
	}
	station := uuidToString(server.RelayID)
	if !server.RelayID.Valid || !server.PersonalAuth || station != r.URL.Query().Get("relay_id") {
		writeError(w, 409, "connection changed")
		return
	}
	config, err := h.storedWorkspaceMcpConfig(server)
	req, reqErr := relayMCPRequest(config, uuidToString(server.ID), true)
	if err != nil || reqErr != nil || req.Adapter != "ones" {
		writeError(w, 400, "personal ONES connection required")
		return
	}
	if h.PoissonAccounts == nil {
		writeError(w, 503, "personal accounts unavailable")
		return
	}
	service := onesService(station, req.ResourceID)
	if r.Method == http.MethodDelete {
		if err := h.PoissonAccounts.DeleteToken(ctx, user, service); err != nil {
			writeError(w, 503, "could not remove authorization")
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	username, secret, err := h.PoissonAccounts.Get(ctx, user)
	if err != nil {
		writeError(w, 400, "personal account required")
		return
	}
	token, err := h.PoissonAccounts.Token(ctx, user, service, username)
	if err != nil {
		writeError(w, 503, "personal authorization unavailable")
		return
	}
	if r.Method == http.MethodGet {
		writeJSON(w, 200, map[string]bool{"configured": token != ""})
		return
	}
	if !h.relayPersonalAllowed(station, "", req.Adapter) || h.RelaySessions == nil {
		writeError(w, 403, "station unavailable")
		return
	}
	if r.Method == http.MethodPut {
		var input struct{ Token string }
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8192)).Decode(&input); err != nil || len(input.Token) > relayprotocol.MaxPATBytes || !relayprotocol.ValidToken(input.Token) {
			writeError(w, 400, "invalid ONES authorization")
			return
		}
		token = input.Token
	}
	if token == "" {
		writeError(w, 400, "personal ONES authorization required")
		return
	}
	req.Auth.PAT = token
	call := func(name string, args map[string]string, out any) error {
		raw, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": map[string]any{"name": name, "arguments": args}})
		if err != nil {
			return err
		}
		req.ContentLength = int64(len(raw))
		res, err := h.RelaySessions.Dispatch(ctx, ws, station, req, io.NopCloser(bytes.NewReader(raw)))
		if err != nil {
			return err
		}
		defer res.Body.Close()
		var reply struct {
			Result struct {
				IsError           bool
				StructuredContent json.RawMessage
			}
		}
		if res.StatusCode != 200 || json.NewDecoder(io.LimitReader(res.Body, 2<<20)).Decode(&reply) != nil || reply.Result.IsError || len(reply.Result.StructuredContent) == 0 {
			return errors.New("ONES verification failed")
		}
		return json.Unmarshal(reply.Result.StructuredContent, out)
	}
	owner, err := h.Queries.GetUser(ctx, parseUUID(user))
	var me struct{ Email, UUID string }
	if err != nil || call("who_am_i", map[string]string{}, &me) != nil || !onesIdentityMatches(owner.Email, me.Email, me.UUID) {
		writeError(w, 502, "could not verify ONES account ownership")
		return
	}
	if r.Method == http.MethodPut {
		if err := h.PoissonAccounts.BindToken(ctx, user, service, username, secret, token); err != nil {
			writeError(w, 409, "account changed")
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
	// The connection test reads at most one assigned item and returns no content.
	checked, err := checkOnesIssue(me.UUID, call)
	if err != nil {
		writeError(w, 502, "ONES work item check failed")
		return
	}
	writeJSON(w, 200, map[string]bool{"detail_verified": checked})
}

var onesIdentifier = regexp.MustCompile("^[a-zA-Z0-9_-]{1,128}$")

func onesIdentityMatches(expected, actual, id string) bool {
	return expected != "" && strings.EqualFold(expected, actual) && onesIdentifier.MatchString(id)
}

func checkOnesIssue(member string, call func(string, map[string]string, any) error) (bool, error) {
	var grammar struct{ Result string }
	var items struct {
		Data []struct {
			Item struct{ UUID, Field001 string }
		}
	}
	var detail struct {
		Result string
		Data   struct{ ID, Title string }
	}
	invalid := errors.New("invalid ONES response")
	if !onesIdentifier.MatchString(member) || call("get_onesql_grammar_help", map[string]string{}, &grammar) != nil || grammar.Result == "" {
		return false, invalid
	}
	query := "SELECT uuid, field001 FROM issue WHERE v$cursor > '' AND field004 = '" + member + "' ORDER BY field009 DESC LIMIT 1, 1"
	if call("query_issues_by_onesql", map[string]string{"query": query}, &items) != nil || items.Data == nil {
		return false, invalid
	}
	if len(items.Data) == 0 {
		return false, nil
	}
	item := items.Data[0].Item
	if !onesIdentifier.MatchString(item.UUID) || item.Field001 == "" || call("get_issue_details", map[string]string{"issueID": item.UUID}, &detail) != nil || detail.Result != "SUCCESS" || detail.Data.ID != item.UUID || detail.Data.Title != item.Field001 {
		return false, invalid
	}
	return true, nil
}
