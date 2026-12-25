// Package relaygit streams Git smart HTTP to a site-approved GitLab instance.
package relaygit

import (
	"context"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"strings"
)

type Operation string

const (
	DiscoverFetch Operation = "discover_fetch"
	DiscoverPush  Operation = "discover_push"
	Fetch         Operation = "fetch"
	Push          Operation = "push"
)

var projectSegment = regexp.MustCompile(`^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$`)

type UpstreamError struct{ Status int }

func (err *UpstreamError) Error() string { return fmt.Sprintf("GitLab returned HTTP %d", err.Status) }

func validInstance(instance *url.URL) bool {
	return instance != nil && (instance.Scheme == "https" || instance.Scheme == "http") && instance.Hostname() != "" && instance.User == nil && instance.RawQuery == "" && instance.Fragment == "" && instance.Opaque == ""
}

func validProject(repository string) bool {
	if len(repository) > 4096 || !strings.Contains(repository, "/") {
		return false
	}
	for part := range strings.SplitSeq(repository, "/") {
		if !projectSegment.MatchString(part) {
			return false
		}
	}
	return true
}

// Exchange builds the request against an instance obtained from the site configuration.
// repository is GitLab's path_with_namespace. The caller must close the returned body.
func Exchange(ctx context.Context, client *http.Client, instance *url.URL, repository string, op Operation, username, credential string, versionTwo bool, body io.Reader, contentLength int64) (*http.Response, error) {
	if !validInstance(instance) {
		return nil, errors.New("invalid configured GitLab instance")
	}
	if !validProject(repository) {
		return nil, errors.New("invalid GitLab project path")
	}
	if username == "" || credential == "" || strings.Contains(username, ":") {
		return nil, errors.New("missing or invalid GitLab credentials")
	}

	var service string
	switch op {
	case DiscoverFetch, Fetch:
		service = "git-upload-pack"
	case DiscoverPush, Push:
		service = "git-receive-pack"
	default:
		return nil, errors.New("unsupported Git operation")
	}
	method, suffix, media := http.MethodPost, service, "result"
	discovery := op == DiscoverFetch || op == DiscoverPush
	if discovery {
		method, suffix, media = http.MethodGet, "info/refs", "advertisement"
	}
	if discovery != (body == nil) {
		return nil, errors.New("unexpected body for Git operation")
	}
	endpoint := instance.JoinPath(repository+".git", suffix)
	if discovery {
		endpoint.RawQuery = "service=" + service
	}
	req, err := http.NewRequestWithContext(ctx, method, endpoint.String(), body)
	if err != nil {
		return nil, errors.New("invalid GitLab request")
	}
	if !discovery && contentLength >= 0 {
		req.ContentLength = contentLength
	}
	req.SetBasicAuth(username, credential)
	expectedMedia := "application/x-" + service + "-" + media
	req.Header.Set("Accept", expectedMedia)
	if !discovery {
		req.Header.Set("Content-Type", "application/x-"+service+"-request")
	}
	if versionTwo {
		req.Header.Set("Git-Protocol", "version=2")
	}

	// Never forward a credential or replay a receive-pack body on redirect.
	scopedClient := http.Client{Transport: client.Transport, Timeout: client.Timeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := scopedClient.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errors.New("GitLab transport unavailable")
	}
	if res.StatusCode != http.StatusOK {
		res.Body.Close()
		return nil, &UpstreamError{Status: res.StatusCode}
	}
	contentType, _, err := mime.ParseMediaType(res.Header.Get("Content-Type"))
	if err != nil || contentType != expectedMedia {
		res.Body.Close()
		return nil, errors.New("unexpected GitLab response type")
	}
	return res, nil
}
