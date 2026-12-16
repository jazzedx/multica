package relaygit

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// The activity reader requests at most four pages of 25 entries and 4 MiB per response.
const MaxActivityBody = 4 << 20

var activitySHA = regexp.MustCompile(`^(?:[0-9a-f]{40}|[0-9a-f]{64})$`)

// ValidRepositoryActivity checks a project-scoped GET before dispatch and again at the relay.
func ValidRepositoryActivity(repository, suffix string) bool {
	if !validProject(repository) || len(suffix) > 512 || strings.Contains(suffix, "#") {
		return false
	}
	path, rawQuery, _ := strings.Cut(suffix, "?")
	q, err := url.ParseQuery(rawQuery)
	if err != nil || strings.HasPrefix(rawQuery, "&") || strings.HasSuffix(rawQuery, "&") || strings.Contains(rawQuery, "&&") {
		return false
	}
	for _, values := range q {
		if len(values) != 1 {
			return false
		}
	}
	page := q.Get("page")
	paged := len(page) == 1 && page[0] >= '1' && page[0] <= '4' && q.Get("per_page") == "25"
	switch path {
	case "/repository/commits":
		since, err1 := time.Parse(time.RFC3339Nano, q.Get("since"))
		until, err2 := time.Parse(time.RFC3339Nano, q.Get("until"))
		return paged && len(q) == 6 && q.Get("stat") == "true" && q.Get("with_stats") == "true" && err1 == nil && err2 == nil && since.Before(until) && until.Sub(since) <= 366*24*time.Hour
	case "/merge_requests":
		// A pipeline board reads two shapes here: the merged window (bounded by
		// updated_after) and its open-pull section, which GitLab scopes with
		// state=opened. Both are read-only project listings of the same size.
		if q.Get("scope") != "all" || q.Get("sort") != "desc" {
			return false
		}
		switch q.Get("state") {
		case "merged":
			_, err := time.Parse(time.RFC3339Nano, q.Get("updated_after"))
			return paged && len(q) == 7 && q.Get("order_by") == "updated_at" && err == nil
		case "opened":
			return paged && len(q) == 6 && q.Get("order_by") == "created_at"
		}
		return false
	}
	if tail, ok := strings.CutPrefix(path, "/repository/commits/"); ok {
		sha, resource, subresource := strings.Cut(tail, "/")
		if !activitySHA.MatchString(sha) {
			return false
		}
		if !subresource {
			return len(q) == 1 && q.Get("stat") == "true"
		}
		return paged && len(q) == 2 && (resource == "diff" || resource == "merge_requests" && page == "1")
	}
	if tail, ok := strings.CutPrefix(path, "/merge_requests/"); ok {
		iid, resource, _ := strings.Cut(tail, "/")
		n, err := strconv.Atoi(iid)
		return paged && len(q) == 2 && err == nil && n > 0 && strconv.Itoa(n) == iid && (resource == "diffs" || resource == "commits")
	}
	return false
}

// activityGET receives a validated suffix and an instance from the local resource configuration.
func activityGET(ctx context.Context, client *http.Client, instance *url.URL, input Request, credential string) (*http.Response, error) {
	path, rawQuery, _ := strings.Cut(input.ActivityPath, "?")
	q, _ := url.ParseQuery(rawQuery)
	endpoint := instance.JoinPath("api/v4/projects", url.PathEscape(input.Repository), path)
	endpoint.RawQuery = q.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint.String(), nil)
	if err != nil {
		return nil, errors.New("invalid GitLab endpoint")
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Authorization", "Bearer "+credential)
	res, err := client.Do(req)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return nil, context.DeadlineExceeded
		}
		return nil, errors.New("GitLab request failed")
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		status := res.StatusCode
		if (status == 401 || status == 403) && res.Header.Get("X-RateLimit-Remaining") == "0" {
			status = http.StatusTooManyRequests
		}
		return nil, &UpstreamError{Status: status}
	}
	data, err := io.ReadAll(io.LimitReader(res.Body, MaxActivityBody+1))
	if errors.Is(err, context.DeadlineExceeded) {
		return nil, context.DeadlineExceeded
	}
	if err != nil {
		return nil, errors.New("invalid GitLab response")
	}
	if len(data) > MaxActivityBody {
		return nil, &UpstreamError{Status: http.StatusRequestEntityTooLarge}
	}
	result := jsonResponse(data)
	// Preserve repoactivity's Link precedence and distinguish unknown pagination from a known last page.
	link := res.Header.Get("Link")
	_, hasNextHeader := res.Header["X-Next-Page"]
	if page, err := strconv.Atoi(q.Get("page")); err == nil && (link != "" || hasNextHeader) {
		next := ""
		if link != "" && strings.Contains(link, `rel="next"`) || link == "" && res.Header.Get("X-Next-Page") != "" {
			next = strconv.Itoa(page + 1)
		}
		result.Header.Set("X-Next-Page", next)
	}
	return result, nil
}
