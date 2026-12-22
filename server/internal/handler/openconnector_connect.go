package handler

import (
	"context"
	"errors"
	"html/template"
	"log/slog"
	"net/http"
	"net/url"
	"strings"

	"github.com/multica-ai/multica/server/internal/integrations/openconnector"
	"github.com/multica-ai/multica/server/internal/logger"
	sdk "github.com/multica-ai/multica/server/pkg/composio"
)

// OpenConnectorConnect (GET/POST /api/integrations/openconnector/connect) is
// the public, signed-token credential form for self-hosted OpenConnector
// apps. Multica's connect dialog redirects the browser here; on submit the
// credentials are stored in OpenConnector and the browser returns to the
// standard Connected Apps callback with state + connection id.
//
// The link works without a session, because Desktop opens it in the system
// browser. The page therefore names the account and workspace the credentials
// will be saved for, so someone who was sent another person's link can tell.
func (h *Handler) OpenConnectorConnect(w http.ResponseWriter, r *http.Request) {
	// The address carries the signed token; do not pass it on to other pages.
	w.Header().Set("Referrer-Policy", "no-referrer")
	if h.OpenConnector == nil || h.Composio == nil || !h.composioMCPAppsEnabled(r.Context()) {
		http.Error(w, "connected apps are not configured", http.StatusNotFound)
		return
	}
	if r.Method != http.MethodGet && r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodGet+", "+http.MethodPost)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	text := openConnectorCopyFor(r)
	fail := func(status int, title, body string) {
		renderOpenConnectorPage(w, status, openConnectorPage{Copy: text, Title: title, Body: body})
	}
	if r.Method == http.MethodPost {
		if err := r.ParseForm(); err != nil {
			fail(http.StatusBadRequest, text.ConnectFailedTitle, text.BadSubmission)
			return
		}
	}
	token := r.URL.Query().Get("t")
	if token == "" {
		token = r.FormValue("t")
	}
	claims, err := h.OpenConnector.VerifyConnectToken(token)
	if err != nil {
		fail(http.StatusBadRequest, text.ExpiredTitle, text.ExpiredBody)
		return
	}
	target, err := url.Parse(claims.Callback)
	if err != nil {
		fail(http.StatusBadRequest, text.ExpiredTitle, text.ExpiredBody)
		return
	}
	owner, err := h.openConnectorOwner(r.Context(), target.Query().Get("state"))
	if err != nil {
		slog.Warn("openconnector connect: account not resolved", append(logger.RequestAttrs(r), "error", err)...)
		fail(http.StatusBadRequest, text.ExpiredTitle, text.ExpiredBody)
		return
	}
	authType, fields, ok, err := h.OpenConnector.CredentialForm(r.Context(), claims.Slug)
	if err != nil {
		logOpenConnectorError(r, claims.Slug, err)
		fail(http.StatusBadGateway, text.UnavailableTitle, text.UnavailableBody)
		return
	}
	if !ok {
		fail(http.StatusBadRequest, text.OAuthTitle, text.OAuthBody)
		return
	}
	app := h.OpenConnector.AppName(r.Context(), claims.Slug)
	form := func(status int, problem string) {
		renderOpenConnectorPage(w, status, openConnectorPage{
			Copy: text, Title: text.Title(app), Owner: owner,
			Form: &openConnectorForm{Token: token, Fields: fields, Error: problem},
		})
	}
	if r.Method == http.MethodGet {
		form(http.StatusOK, "")
		return
	}
	values := map[string]string{}
	for _, f := range fields {
		v := strings.TrimSpace(r.FormValue("field_" + f.Key))
		if v == "" && f.Required {
			form(http.StatusBadRequest, text.Required(f.Label))
			return
		}
		if v != "" {
			values[f.Key] = v
		}
	}
	connectionID, err := h.OpenConnector.CreateConnection(r.Context(), claims.Slug, claims.OwnerID, authType, values)
	if err != nil {
		logOpenConnectorError(r, claims.Slug, err)
		var apiErr *sdk.APIError
		if errors.As(err, &apiErr) && (apiErr.HTTPStatus == http.StatusBadRequest || apiErr.HTTPStatus == http.StatusUnprocessableEntity) {
			form(http.StatusBadRequest, text.Rejected)
			return
		}
		form(http.StatusBadGateway, text.UnavailableBody)
		return
	}
	q := target.Query()
	q.Set("status", "success")
	q.Set("connected_account_id", connectionID)
	target.RawQuery = q.Encode()
	// Not a redirect: the callback ends on the web app, and browsers apply the
	// page's form-action 'self' to every redirect of a submitted form, so with
	// the web app on another origin the member would be left on the form. A
	// refresh from this page is a new navigation.
	w.Header().Set("Refresh", "0; url="+target.String())
	renderOpenConnectorPage(w, http.StatusOK, openConnectorPage{Copy: text, Title: text.SavedTitle, Body: text.SavedBody, Next: target.String()})
}

// openConnectorOwner is the account the form saves credentials for.
type openConnectorOwner struct {
	// Person is the member, with their email: whose account it is, or the
	// admin who started a team account.
	Person string
	// Workspace is empty for an account that belongs to no single workspace.
	Workspace string
	Team      bool
}

func (h *Handler) openConnectorOwner(ctx context.Context, state string) (*openConnectorOwner, error) {
	target, err := h.Composio.VerifyConnectState(state)
	if err != nil {
		return nil, err
	}
	owner := &openConnectorOwner{Team: target.Team()}
	personID, workspaceID := target.UserID, target.PersonalWorkspaceID
	if owner.Team {
		personID, workspaceID = target.ConnectedBy, target.WorkspaceID
	}
	id, err := parseUUIDStrict(personID)
	if err != nil {
		return nil, err
	}
	person, err := h.Queries.GetUser(ctx, id)
	if err != nil {
		return nil, err
	}
	owner.Person = person.Email
	if name := strings.TrimSpace(person.Name); name != "" && name != person.Email {
		owner.Person = name + " (" + person.Email + ")"
	}
	if workspaceID == "" {
		return owner, nil
	}
	if id, err = parseUUIDStrict(workspaceID); err != nil {
		return nil, err
	}
	workspace, err := h.Queries.GetWorkspace(ctx, id)
	if err != nil {
		return nil, err
	}
	owner.Workspace = workspace.Name
	return owner, nil
}

// logOpenConnectorError keeps the runtime's message out of the log as well as
// the page: it may quote the credentials it refused.
func logOpenConnectorError(r *http.Request, slug string, err error) {
	attrs := append(logger.RequestAttrs(r), "app", slug)
	var apiErr *sdk.APIError
	if errors.As(err, &apiErr) {
		attrs = append(attrs, "upstream_status", apiErr.HTTPStatus, "upstream_code", apiErr.Slug)
	} else {
		attrs = append(attrs, "error", err)
	}
	slog.Warn("openconnector connect failed", attrs...)
}

type openConnectorForm struct {
	Token  string
	Fields []openconnector.SetupField
	Error  string
}

type openConnectorPage struct {
	Copy  openConnectorCopy
	Title string
	Body  string
	Owner *openConnectorOwner
	Form  *openConnectorForm
	// Next continues the handshake when the browser does not do it itself.
	Next string
}

var openConnectorTmpl = template.Must(template.New("openconnector").Parse(`<!doctype html>
<html lang="{{.Copy.Lang}}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{.Title}}</title>
<style>
  body { font-family: system-ui, -apple-system, "Segoe UI", sans-serif; margin: 0; padding: 32px 16px; background: #f5f6f8; color: #1f2328; }
  main { max-width: 440px; margin: 0 auto; background: #fff; border: 1px solid #e4e7ec; border-radius: 10px; padding: 24px; }
  h1 { font-size: 18px; margin: 0 0 8px; }
  p { font-size: 14px; color: #57606a; line-height: 1.5; }
  label { display: block; font-size: 13px; font-weight: 600; margin: 14px 0 6px; }
  input { box-sizing: border-box; width: 100%; padding: 8px 10px; font-size: 14px; border: 1px solid #d0d7de; border-radius: 6px; }
  .hint { font-size: 12px; color: #6e7781; margin-top: 4px; white-space: pre-wrap; }
  button { margin-top: 18px; width: 100%; padding: 9px 12px; font-size: 14px; font-weight: 600; color: #fff; background: #1f6feb; border: 0; border-radius: 6px; cursor: pointer; }
  dl { font-size: 13px; margin: 14px 0 0; padding: 10px 12px; background: #f5f6f8; border-radius: 6px; overflow-wrap: anywhere; }
  dt { color: #57606a; }
  dd { margin: 0 0 8px; font-weight: 600; }
  .error { background: #fff1f0; border: 1px solid #ffa39e; color: #a8071a; padding: 8px 10px; border-radius: 6px; font-size: 13px; }
</style>
</head>
<body>
<main>
  <h1>{{.Title}}</h1>
  {{if .Body}}<p>{{.Body}}</p>{{end}}
  {{with .Owner}}
    <dl>
      <dt>{{if .Team}}{{$.Copy.TeamAccountLabel}}{{else}}{{$.Copy.AccountLabel}}{{end}}</dt><dd>{{.Person}}</dd>
      {{if .Workspace}}<dt>{{$.Copy.WorkspaceLabel}}</dt><dd>{{.Workspace}}</dd>{{end}}
    </dl>
    <p>{{if .Team}}{{$.Copy.TeamNotice}}{{else}}{{$.Copy.AccountNotice}}{{end}}</p>
  {{end}}
  {{if .Form}}
    {{if .Form.Error}}<div class="error">{{.Form.Error}}</div>{{end}}
    <form method="post" action="` + openconnector.ConnectFormPath + `">
      <input type="hidden" name="t" value="{{.Form.Token}}">
      {{range .Form.Fields}}
      <label for="field_{{.Key}}">{{.Label}}{{if .Required}} *{{end}}</label>
      <input id="field_{{.Key}}" name="field_{{.Key}}" type="{{if .Secret}}password{{else}}text{{end}}" {{if .Required}}required{{end}} {{if .Placeholder}}placeholder="{{.Placeholder}}"{{end}} autocomplete="off">
      {{if .Description}}<div class="hint">{{.Description}}</div>{{end}}
      {{end}}
      <button type="submit">{{.Copy.Submit}}</button>
    </form>
  {{end}}
  {{if .Next}}<p><a href="{{.Next}}">{{.Copy.Continue}}</a></p>{{end}}
</main>
</body>
</html>`))

func renderOpenConnectorPage(w http.ResponseWriter, status int, page openConnectorPage) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = openConnectorTmpl.Execute(w, page)
}
