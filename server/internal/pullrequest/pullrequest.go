// Package pullrequest reads and changes pull requests (Gitea/Forgejo) and
// merge requests (GitLab) through a code host's REST API.
package pullrequest

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"unicode/utf8"
)

// MaxRequestBytes bounds one encoded Request.
const MaxRequestBytes = 64 << 10

const maxResponseBytes = 4 << 20

type Request struct {
	Action       string `json:"action"`
	State        string `json:"state,omitempty"`
	Number       int    `json:"number,omitempty"`
	Head         string `json:"head,omitempty"`
	Base         string `json:"base,omitempty"`
	Title        string `json:"title,omitempty"`
	Body         string `json:"body,omitempty"`
	Method       string `json:"method,omitempty"`
	DeleteBranch bool   `json:"delete_branch,omitempty"`
}

var ErrInvalid = errors.New("invalid pull request operation")

func validBranch(s string) bool {
	return s != "" && len(s) <= 255 && !strings.ContainsAny(s, " \t\r\n~^:?*[\\") && !strings.HasPrefix(s, "-") && !strings.Contains(s, "..")
}

func (r Request) Validate() error {
	if !utf8.ValidString(r.Title) || !utf8.ValidString(r.Body) || len(r.Title) > 1024 || len(r.Body) > 60000 {
		return ErrInvalid
	}
	switch r.Action {
	case "list":
		switch r.State {
		case "", "open", "closed", "merged", "all":
		default:
			return ErrInvalid
		}
		return nil
	case "view":
		if r.Number > 0 {
			return nil
		}
	case "create":
		if validBranch(r.Head) && validBranch(r.Base) && strings.TrimSpace(r.Title) != "" {
			return nil
		}
	case "merge":
		switch r.Method {
		case "", "merge", "squash", "rebase":
			if r.Number > 0 {
				return nil
			}
		}
	}
	return ErrInvalid
}

// Pull is the provider-neutral view of a pull or merge request.
type Pull struct {
	Number         int    `json:"number"`
	Title          string `json:"title"`
	State          string `json:"state"`
	Head           string `json:"head"`
	Base           string `json:"base"`
	URL            string `json:"url"`
	Author         string `json:"author,omitempty"`
	HeadSHA        string `json:"head_sha,omitempty"`
	MergeCommitSHA string `json:"merge_commit_sha,omitempty"`
	Mergeable      *bool  `json:"mergeable,omitempty"`
	Body           string `json:"body,omitempty"`
}

// UpstreamError carries the code host's status and its short explanation.
type UpstreamError struct {
	Status  int
	Message string
}

func (e *UpstreamError) Error() string {
	if e.Message == "" {
		return fmt.Sprintf("code host returned HTTP %d", e.Status)
	}
	return fmt.Sprintf("code host returned HTTP %d: %s", e.Status, e.Message)
}

func call(ctx context.Context, client *http.Client, method string, endpoint *url.URL, authorization string, in, out any) error {
	var body io.Reader
	if in != nil {
		data, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint.String(), body)
	if err != nil {
		return ErrInvalid
	}
	req.Header.Set("Accept", "application/json")
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("Authorization", authorization)
	scoped := http.Client{Transport: client.Transport, Timeout: client.Timeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := scoped.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return errors.New("code host request failed")
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, maxResponseBytes+1))
	if err != nil || len(data) > maxResponseBytes {
		return errors.New("invalid code host response")
	}
	if res.StatusCode < 200 || res.StatusCode > 299 {
		return &UpstreamError{Status: res.StatusCode, Message: upstreamMessage(data)}
	}
	if out == nil || len(bytes.TrimSpace(data)) == 0 {
		return nil
	}
	if json.Unmarshal(data, out) != nil {
		return errors.New("invalid code host response")
	}
	return nil
}

func upstreamMessage(data []byte) string {
	var v struct {
		Message any `json:"message"`
		Error   any `json:"error"`
	}
	if json.Unmarshal(data, &v) != nil {
		return ""
	}
	msg := v.Message
	if msg == nil {
		msg = v.Error
	}
	var s string
	switch m := msg.(type) {
	case string:
		s = m
	case nil:
		return ""
	default:
		b, _ := json.Marshal(m)
		s = string(b)
	}
	s = strings.Join(strings.Fields(s), " ")
	if len(s) > 300 {
		s = s[:300]
	}
	return s
}

// GitLab performs r on project (path_with_namespace) with a bearer token.
func GitLab(ctx context.Context, client *http.Client, instance *url.URL, token, project string, r Request) (any, error) {
	if err := r.Validate(); err != nil || project == "" || token == "" {
		return nil, ErrInvalid
	}
	// GitLab addresses a project by its URL-encoded full path in one segment.
	root := strings.TrimRight(instance.String(), "/") + "/api/v4/projects/" + url.PathEscape(project) + "/merge_requests"
	endpoint := func(suffix string) *url.URL {
		u, _ := url.Parse(root + suffix)
		return u
	}
	base := endpoint("")
	if base == nil {
		return nil, ErrInvalid
	}
	auth := "Bearer " + token
	type mr struct {
		IID          int    `json:"iid"`
		Title        string `json:"title"`
		State        string `json:"state"`
		Source       string `json:"source_branch"`
		Target       string `json:"target_branch"`
		WebURL       string `json:"web_url"`
		SHA          string `json:"sha"`
		MergeSHA     string `json:"merge_commit_sha"`
		SquashSHA    string `json:"squash_commit_sha"`
		Description  string `json:"description"`
		MergeStatus  string `json:"merge_status"`
		DetailStatus string `json:"detailed_merge_status"`
		Author       struct {
			Username string `json:"username"`
		} `json:"author"`
	}
	convert := func(m mr, full bool) Pull {
		state := m.State
		if state == "opened" {
			state = "open"
		}
		p := Pull{Number: m.IID, Title: m.Title, State: state, Head: m.Source, Base: m.Target, URL: m.WebURL, Author: m.Author.Username, HeadSHA: m.SHA, MergeCommitSHA: m.MergeSHA}
		if p.MergeCommitSHA == "" {
			p.MergeCommitSHA = m.SquashSHA
		}
		if state == "open" && (m.DetailStatus != "" || m.MergeStatus != "") {
			ok := m.DetailStatus == "mergeable" || m.DetailStatus == "" && m.MergeStatus == "can_be_merged"
			p.Mergeable = &ok
		}
		if full {
			p.Body = m.Description
		}
		return p
	}
	item := func(n int) *url.URL { return endpoint("/" + strconv.Itoa(n)) }
	switch r.Action {
	case "list":
		state := map[string]string{"": "opened", "open": "opened", "closed": "closed", "merged": "merged", "all": "all"}[r.State]
		u := *base
		u.RawQuery = url.Values{"state": {state}, "per_page": {"50"}, "order_by": {"updated_at"}}.Encode()
		var out []mr
		if err := call(ctx, client, http.MethodGet, &u, auth, nil, &out); err != nil {
			return nil, err
		}
		pulls := make([]Pull, 0, len(out))
		for _, m := range out {
			pulls = append(pulls, convert(m, false))
		}
		return pulls, nil
	case "view":
		var out mr
		if err := call(ctx, client, http.MethodGet, item(r.Number), auth, nil, &out); err != nil {
			return nil, err
		}
		return convert(out, true), nil
	case "create":
		in := map[string]any{"source_branch": r.Head, "target_branch": r.Base, "title": r.Title, "description": r.Body, "remove_source_branch": r.DeleteBranch}
		var out mr
		if err := call(ctx, client, http.MethodPost, base, auth, in, &out); err != nil {
			return nil, err
		}
		return convert(out, true), nil
	case "merge":
		if r.Method == "rebase" {
			return nil, &UpstreamError{Status: http.StatusBadRequest, Message: "GitLab merges with the project's merge method; use merge or squash"}
		}
		u := endpoint("/" + strconv.Itoa(r.Number) + "/merge")
		in := map[string]any{"squash": r.Method == "squash", "should_remove_source_branch": r.DeleteBranch}
		var out mr
		if err := call(ctx, client, http.MethodPut, u, auth, in, &out); err != nil {
			return nil, err
		}
		return convert(out, true), nil
	}
	return nil, ErrInvalid
}

// Gitea performs r on owner/repo of a Gitea or Forgejo instance.
func Gitea(ctx context.Context, client *http.Client, instance *url.URL, token, repo string, r Request) (any, error) {
	owner, name, ok := strings.Cut(repo, "/")
	if err := r.Validate(); err != nil || !ok || owner == "" || name == "" || strings.Contains(name, "/") || token == "" {
		return nil, ErrInvalid
	}
	base := instance.JoinPath("api/v1/repos", owner, name, "pulls")
	auth := "token " + token
	type branch struct {
		Ref string `json:"ref"`
		SHA string `json:"sha"`
	}
	type pr struct {
		Number    int     `json:"number"`
		Title     string  `json:"title"`
		State     string  `json:"state"`
		Merged    bool    `json:"merged"`
		Mergeable *bool   `json:"mergeable"`
		HTMLURL   string  `json:"html_url"`
		Body      string  `json:"body"`
		MergeSHA  *string `json:"merge_commit_sha"`
		Head      branch  `json:"head"`
		Base      branch  `json:"base"`
		User      struct {
			Login string `json:"login"`
		} `json:"user"`
	}
	convert := func(p pr, full bool) Pull {
		state := p.State
		if p.Merged {
			state = "merged"
		}
		out := Pull{Number: p.Number, Title: p.Title, State: state, Head: p.Head.Ref, Base: p.Base.Ref, URL: p.HTMLURL, Author: p.User.Login, HeadSHA: p.Head.SHA}
		if p.MergeSHA != nil {
			out.MergeCommitSHA = *p.MergeSHA
		}
		if state == "open" {
			out.Mergeable = p.Mergeable
		}
		if full {
			out.Body = p.Body
		}
		return out
	}
	view := func(n int) (Pull, error) {
		var out pr
		if err := call(ctx, client, http.MethodGet, base.JoinPath(strconv.Itoa(n)), auth, nil, &out); err != nil {
			return Pull{}, err
		}
		return convert(out, true), nil
	}
	switch r.Action {
	case "list":
		state := r.State
		if state == "" {
			state = "open"
		}
		filter := state
		if state == "merged" {
			filter = "closed"
		}
		u := *base
		u.RawQuery = url.Values{"state": {filter}, "limit": {"50"}, "sort": {"recentupdate"}}.Encode()
		var out []pr
		if err := call(ctx, client, http.MethodGet, &u, auth, nil, &out); err != nil {
			return nil, err
		}
		pulls := make([]Pull, 0, len(out))
		for _, p := range out {
			if state == "merged" && !p.Merged {
				continue
			}
			pulls = append(pulls, convert(p, false))
		}
		return pulls, nil
	case "view":
		return view(r.Number)
	case "create":
		in := map[string]any{"head": r.Head, "base": r.Base, "title": r.Title, "body": r.Body}
		var out pr
		if err := call(ctx, client, http.MethodPost, base, auth, in, &out); err != nil {
			return nil, err
		}
		return convert(out, true), nil
	case "merge":
		method := r.Method
		if method == "" {
			method = "merge"
		}
		in := map[string]any{"Do": method, "delete_branch_after_merge": r.DeleteBranch}
		if err := call(ctx, client, http.MethodPost, base.JoinPath(strconv.Itoa(r.Number), "merge"), auth, in, nil); err != nil {
			return nil, err
		}
		return view(r.Number)
	}
	return nil, ErrInvalid
}
