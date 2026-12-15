package externalwiki

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// Doer is the HTTP client a read is made with. The station passes its own
// client (with its TLS and proxy settings); the server passes a bounded one.
type Doer interface {
	Do(*http.Request) (*http.Response, error)
}

const (
	// replyBytes bounds one JSON reply. A page tree or a converted page body
	// fits comfortably; an oversized reply fails the read instead of the host.
	replyBytes = 8 << 20
	// attempts bounds how often one read is tried. Every read here is an
	// idempotent GET, and the wiki sites answer a heavy tree read with a
	// transient 5xx often enough that one failure must not end a run.
	attempts = 3
	// requestTimeout bounds one HTTP request.
	requestTimeout = 45 * time.Second
)

// retryable reports whether a failed read is worth repeating.
func retryable(err error) bool {
	if errors.Is(err, ErrCredentialRejected) {
		return false
	}
	var failure *Failure
	if errors.As(err, &failure) {
		return failure.Status == http.StatusTooManyRequests || failure.Status >= http.StatusInternalServerError
	}
	return errors.Is(err, ErrUnreachable)
}

func retryDelay(attempt int) time.Duration {
	return time.Duration(attempt) * 400 * time.Millisecond
}

// getWithRetry fetches one JSON object, retrying a transient failure.
func getWithRetry(ctx context.Context, client Doer, site, path string, headers map[string]string) (map[string]any, error) {
	var lastErr error
	for attempt := 1; attempt <= attempts; attempt++ {
		reply, err := getOnce(ctx, client, site, path, headers)
		if err == nil {
			return reply, nil
		}
		lastErr = err
		if attempt == attempts || !retryable(err) {
			break
		}
		timer := time.NewTimer(retryDelay(attempt))
		select {
		case <-ctx.Done():
			timer.Stop()
			return nil, ErrUnreachable
		case <-timer.C:
		}
	}
	return nil, lastErr
}

// getOnce performs one JSON read and returns the parsed object, unwrapping the
// envelope a provider puts around it.
func getOnce(ctx context.Context, client Doer, site, path string, headers map[string]string) (map[string]any, error) {
	response, err := do(ctx, client, site, path, headers, "")
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(response.Body, replyBytes+1))
	if err != nil || len(raw) > replyBytes {
		return nil, ErrUnreachable
	}
	var reply map[string]any
	if json.Unmarshal(raw, &reply) != nil {
		return nil, ErrUnreachable
	}
	return unwrap(reply)
}

// getBytes fetches one bounded binary body.
func getBytes(ctx context.Context, client Doer, site, path string, headers map[string]string, limit int64) ([]byte, string, error) {
	response, err := do(ctx, client, site, path, headers, "application/octet-stream")
	if err != nil {
		return nil, "", err
	}
	defer response.Body.Close()
	data, err := io.ReadAll(io.LimitReader(response.Body, limit+1))
	if err != nil {
		return nil, "", ErrUnreachable
	}
	if int64(len(data)) > limit {
		return nil, "", ErrTooLarge
	}
	contentType := response.Header.Get("Content-Type")
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	return data, contentType, nil
}

// do performs one GET and maps a non-2xx answer onto the error vocabulary the
// callers explain. accept names the Accept header; a JSON read parses the body
// itself.
// PermissionDenied is a platform refusing a read because the connection lacks a
// scope the platform requires. It is not a rejected credential: the same token
// works as soon as the scope is granted, so the two must not read alike.
type PermissionDenied struct {
	Message string
}

func (e *PermissionDenied) Error() string { return e.Message }

// permissionMessage reads the scope a refused reply names. Feishu answers an
// ungranted scope with code 9999xxxx and DingTalk with a Forbidden.AccessDenied
// code; both put the scope and how to apply for it in the message. An empty
// answer means the refusal is not about a scope.
func permissionMessage(raw []byte) string {
	if len(raw) == 0 || len(raw) > 8<<10 {
		return ""
	}
	var probe map[string]any
	if json.Unmarshal(raw, &probe) != nil {
		return ""
	}
	code := text(probe["code"])
	message := text(probe["msg"], probe["message"])
	if message == "" {
		return ""
	}
	// Feishu: "Access denied. One of the following scopes is required: [...]".
	// DingTalk: code Forbidden.AccessDenied.AccessTokenPermissionDenied.
	if strings.Contains(code, "AccessDenied") || strings.Contains(code, "PermissionDenied") ||
		strings.Contains(message, "Access denied") || strings.Contains(message, "所需的权限") {
		return clip(message, 500)
	}
	// A numeric permission code (Feishu 99991672 and neighbours) is far above
	// any operational error code the platform uses.
	if number, ok := probe["code"].(float64); ok && number >= 99991000 {
		return clip(message, 500)
	}
	return ""
}

func do(ctx context.Context, client Doer, site, path string, headers map[string]string, accept string) (*http.Response, error) {
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, site+path, nil)
	if err != nil {
		cancel()
		return nil, ErrUnreachable
	}
	if accept == "" {
		accept = "application/json"
	}
	request.Header.Set("Accept", accept)
	for name, value := range headers {
		request.Header.Set(name, value)
	}
	response, err := client.Do(request)
	if err != nil {
		cancel()
		return nil, ErrUnreachable
	}
	if response.StatusCode == http.StatusUnauthorized || response.StatusCode == http.StatusForbidden {
		raw, _ := io.ReadAll(io.LimitReader(response.Body, 8<<10))
		response.Body.Close()
		cancel()
		if message := permissionMessage(raw); message != "" {
			return nil, &PermissionDenied{Message: message}
		}
		return nil, ErrCredentialRejected
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		status := response.StatusCode
		response.Body.Close()
		cancel()
		return nil, &Failure{Status: upstreamStatus(status), Message: fmt.Sprintf("the knowledge base returned HTTP %d", status)}
	}
	// The caller closes the body; releasing the timeout with it keeps one
	// response from holding a context open for the rest of the run.
	response.Body = &cancelReadCloser{ReadCloser: response.Body, cancel: cancel}
	return response, nil
}

// cancelReadCloser releases a request's timeout context when the body closes.
type cancelReadCloser struct {
	io.ReadCloser
	cancel context.CancelFunc
}

func (c *cancelReadCloser) Close() error {
	err := c.ReadCloser.Close()
	c.cancel()
	return err
}

// upstreamStatus keeps the status a caller acts on and collapses the rest to a
// bad gateway, so a provider's 404 is not read as the caller's own mistake.
func upstreamStatus(status int) int {
	switch {
	case status == http.StatusTooManyRequests:
		return http.StatusTooManyRequests
	case status == http.StatusGatewayTimeout:
		return http.StatusGatewayTimeout
	case status >= http.StatusInternalServerError:
		return status
	default:
		return http.StatusBadGateway
	}
}

// postJSON sends a JSON body and returns the parsed reply. It is used only for
// the sign-in calls the hosted platforms require; every read is a GET.
func postJSON(ctx context.Context, client Doer, site, path string, body any) (map[string]any, error) {
	payload, err := json.Marshal(body)
	if err != nil {
		return nil, ErrUnreachable
	}
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, http.MethodPost, site+path, bytes.NewReader(payload))
	if err != nil {
		return nil, ErrUnreachable
	}
	request.Header.Set("Content-Type", "application/json; charset=utf-8")
	request.Header.Set("Accept", "application/json")
	response, err := client.Do(request)
	if err != nil {
		return nil, ErrUnreachable
	}
	defer response.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(response.Body, replyBytes+1))
	if err != nil || len(raw) > replyBytes {
		return nil, ErrUnreachable
	}
	var reply map[string]any
	if json.Unmarshal(raw, &reply) != nil {
		return nil, ErrUnreachable
	}
	if response.StatusCode == http.StatusUnauthorized || response.StatusCode == http.StatusForbidden {
		return nil, ErrCredentialRejected
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return nil, &Failure{Status: upstreamStatus(response.StatusCode), Message: fmt.Sprintf("the knowledge base returned HTTP %d", response.StatusCode)}
	}
	return reply, nil
}

// unwrap returns the payload an API documents, peeling the envelopes the
// providers use. ONES wraps every OpenAPI reply in {"result":"SUCCESS","data":
// {...}}; Feishu and DingTalk use {"code":0,"data":{...}}.
func unwrap(reply map[string]any) (map[string]any, error) {
	if result, ok := reply["result"].(string); ok && (result == "SUCCESS" || result == "FAIL") {
		return unwrapOnes(reply)
	}
	if code, ok := number(reply["code"]); ok {
		if code != 0 {
			message := text(reply["msg"], reply["message"], reply["errmsg"])
			if message == "" {
				message = fmt.Sprintf("the platform refused the read (code %d)", int(code))
			}
			return nil, &Failure{Status: http.StatusBadGateway, Message: clip(message, 300)}
		}
		if data, ok := reply["data"].(map[string]any); ok {
			return data, nil
		}
		return reply, nil
	}
	return reply, nil
}

// unwrapOnes handles the ONES envelope: SUCCESS carries the payload in data, a
// FAIL envelope becomes an error naming what ONES refused.
func unwrapOnes(reply map[string]any) (map[string]any, error) {
	switch text(reply["result"]) {
	case "SUCCESS":
		if data, ok := reply["data"].(map[string]any); ok {
			return data, nil
		}
		return reply, nil
	case "FAIL":
		message := text(reply["message"], reply["error"], reply["reason"])
		if message == "" {
			if inner, ok := reply["data"].(map[string]any); ok {
				message = text(inner["message"], inner["error"], inner["reason"])
			}
		}
		if message == "" {
			message = text(reply["code"])
		}
		if message == "" {
			message = "the request was refused"
		}
		return nil, &Failure{Status: http.StatusBadGateway, Message: "ONES refused the read: " + clip(message, 300)}
	}
	return reply, nil
}

// rows reads a list of objects from one of the shapes the upstream APIs use for
// a collection.
func rows(values ...any) []map[string]any {
	out := make([]map[string]any, 0, 16)
	for _, value := range values {
		list, ok := value.([]any)
		if !ok {
			continue
		}
		for _, item := range list {
			if row, ok := item.(map[string]any); ok {
				out = append(out, row)
			}
		}
	}
	return out
}

// text returns the first non-empty string among the candidate fields.
func text(values ...any) string {
	for _, value := range values {
		if s, ok := value.(string); ok && strings.TrimSpace(s) != "" {
			return strings.TrimSpace(s)
		}
	}
	return ""
}

// number reads an integral JSON number.
func number(value any) (float64, bool) {
	if f, ok := value.(float64); ok {
		return f, true
	}
	return 0, false
}

func clip(value string, limit int) string {
	if len(value) <= limit {
		return value
	}
	runes := []rune(value)
	if len(runes) <= limit {
		return value
	}
	return string(runes[:limit])
}

// basicAuth / bearerAuth build the Authorization header a provider needs.
func bearerAuth(token string) map[string]string {
	return map[string]string{"Authorization": "Bearer " + token}
}

func basicAuth(username, secret string) map[string]string {
	return map[string]string{"Authorization": "Basic " + basicToken(username, secret)}
}

// paginateURL appends query values to a path.
func paginateURL(path string, values url.Values) string {
	if len(values) == 0 {
		return path
	}
	return path + "?" + values.Encode()
}
