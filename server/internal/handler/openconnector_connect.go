package handler

import (
	"html/template"
	"net/http"
	"net/url"
	"strings"

	"github.com/multica-ai/multica/server/internal/integrations/openconnector"
)

// OpenConnectorConnect (GET/POST /api/integrations/openconnector/connect) is
// the public, signed-token credential form for self-hosted OpenConnector
// apps. Multica's connect dialog redirects the browser here; on submit the
// credentials are stored in OpenConnector and the browser returns to the
// standard Connected Apps callback with state + connection id.
func (h *Handler) OpenConnectorConnect(w http.ResponseWriter, r *http.Request) {
	if h.OpenConnector == nil || !h.composioMCPAppsEnabled(r.Context()) {
		http.Error(w, "connected apps are not configured", http.StatusNotFound)
		return
	}
	if r.Method == http.MethodPost {
		if err := r.ParseForm(); err != nil {
			http.Error(w, "invalid form submission", http.StatusBadRequest)
			return
		}
	}
	token := r.URL.Query().Get("t")
	if token == "" {
		token = r.FormValue("t")
	}
	claims, err := h.OpenConnector.VerifyConnectToken(token)
	if err != nil {
		renderOpenConnectorPage(w, http.StatusBadRequest, "Link expired or invalid", "Close this page and start the connection again from Multica.", nil)
		return
	}
	if r.Method == http.MethodGet {
		authType, fields, ok, ferr := h.OpenConnector.CredentialForm(r.Context(), claims.Slug)
		if ferr != nil {
			renderOpenConnectorPage(w, http.StatusBadGateway, "Could not load app settings", "The connector service is unavailable. Try again later.", nil)
			return
		}
		if !ok {
			renderOpenConnectorPage(w, http.StatusBadRequest, "This app needs OAuth", "This app connects through an OAuth client configured in the OpenConnector console.", nil)
			return
		}
		renderOpenConnectorPage(w, http.StatusOK, "Connect "+appDisplayName(claims.Slug), "", &openConnectorForm{
			Token: token, Slug: claims.Slug, AuthType: authType, Fields: fields,
		})
		return
	}
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodGet+", "+http.MethodPost)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	authType, fields, ok, ferr := h.OpenConnector.CredentialForm(r.Context(), claims.Slug)
	if ferr != nil || !ok {
		renderOpenConnectorPage(w, http.StatusBadGateway, "Could not load app settings", "The connector service is unavailable. Try again later.", nil)
		return
	}
	values := map[string]string{}
	for _, f := range fields {
		v := strings.TrimSpace(r.FormValue("field_" + f.Key))
		if v == "" && f.Required {
			renderOpenConnectorPage(w, http.StatusBadRequest, "Missing information", f.Label+" is required.", &openConnectorForm{
				Token: token, Slug: claims.Slug, AuthType: authType, Fields: fields, Error: f.Label + " is required.",
			})
			return
		}
		if v != "" {
			values[f.Key] = v
		}
	}
	connectionID, cerr := h.OpenConnector.CreateConnection(r.Context(), claims.Slug, claims.OwnerID, authType, values)
	if cerr != nil {
		// Do not echo upstream details that might include credential hints;
		// the error is already a user-facing validation message from the gateway.
		renderOpenConnectorPage(w, http.StatusBadRequest, "Could not connect", cerr.Error(), &openConnectorForm{
			Token: token, Slug: claims.Slug, AuthType: authType, Fields: fields, Error: cerr.Error(),
		})
		return
	}
	target, perr := url.Parse(claims.Callback)
	if perr != nil {
		renderOpenConnectorPage(w, http.StatusBadRequest, "Connection saved", "Return to Multica and refresh.", nil)
		return
	}
	q := target.Query()
	q.Set("status", "success")
	q.Set("connected_account_id", connectionID)
	target.RawQuery = q.Encode()
	http.Redirect(w, r, target.String(), http.StatusFound)
}

func appDisplayName(slug string) string {
	switch slug {
	case "ones":
		return "Ones"
	case "confluence":
		return "Confluence"
	case "jira":
		return "Jira"
	case "dingtalk":
		return "DingTalk"
	}
	return slug
}

type openConnectorForm struct {
	Token    string
	Slug     string
	AuthType string
	Fields   []openconnector.SetupField
	Error    string
}

type openConnectorPage struct {
	Status int
	Title  string
	Body   string
	Form   *openConnectorForm
}

var openConnectorTmpl = template.Must(template.New("openconnector").Parse(`<!doctype html>
<html lang="zh-CN">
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
  .error { background: #fff1f0; border: 1px solid #ffa39e; color: #a8071a; padding: 8px 10px; border-radius: 6px; font-size: 13px; }
</style>
</head>
<body>
<main>
  <h1>{{.Title}}</h1>
  {{if .Body}}<p>{{.Body}}</p>{{end}}
  {{if .Form}}
    {{if .Form.Error}}<div class="error">{{.Form.Error}}</div>{{end}}
    <form method="post" action="{{.FormAction}}">
      <input type="hidden" name="t" value="{{.Form.Token}}">
      {{range .Form.Fields}}
      <label for="field_{{.Key}}">{{.Label}}{{if .Required}} *{{end}}</label>
      <input id="field_{{.Key}}" name="field_{{.Key}}" type="{{if .Secret}}password{{else}}text{{end}}" {{if .Required}}required{{end}} {{if .Placeholder}}placeholder="{{.Placeholder}}"{{end}} autocomplete="off">
      {{if .Description}}<div class="hint">{{.Description}}</div>{{end}}
      {{end}}
      <button type="submit">Connect</button>
    </form>
  {{end}}
</main>
</body>
</html>`))

func renderOpenConnectorPage(w http.ResponseWriter, status int, title, body string, form *openConnectorForm) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	data := struct {
		Title      string
		Body       string
		Form       *openConnectorForm
		FormAction string
	}{
		Title: title, Body: body, Form: form, FormAction: openconnector.ConnectFormPath,
	}
	_ = openConnectorTmpl.Execute(w, data)
}
