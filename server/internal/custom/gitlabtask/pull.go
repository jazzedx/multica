package gitlabtask

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
)

// PullTransport lets the typed MR client use the same numeric project as
// task API calls, including on stations that only accept names for native PRs.
// It never opens a socket. The caller supplies the authenticated API transport.
type PullTransport struct {
	ID   int
	Call func(context.Context, string, string, []byte) (*http.Response, error)
}

func (t PullTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	if r.Body != nil {
		defer r.Body.Close()
	}
	root := "projects/" + strconv.Itoa(t.ID) + "/merge_requests"
	path, ok := strings.CutPrefix(r.URL.EscapedPath(), "/api/v4/")
	if t.ID <= 0 || !ok || (path != root && !strings.HasPrefix(path, root+"/")) {
		return nil, errors.New("unexpected merge request endpoint")
	}
	if r.URL.RawQuery != "" {
		path += "?" + r.URL.RawQuery
	}
	var body []byte
	if r.Body != nil {
		var err error
		body, err = io.ReadAll(r.Body)
		if err != nil {
			return nil, err
		}
	}
	return t.Call(r.Context(), r.Method, path, body)
}
