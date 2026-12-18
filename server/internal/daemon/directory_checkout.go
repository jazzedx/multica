package daemon

import (
	"context"
	"crypto/rand"
	"fmt"
	"github.com/multica-ai/multica/server/internal/gitlabgroup"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"path/filepath"
	"strings"
	"time"
)

type directoryCheckout struct {
	Remote     string `json:"remote"`
	Repository string `json:"repository"`
	Branch     string `json:"branch"`
}

// The daemon handles authentication itself. Git sees a one-use loopback
// address, never a daemon token or the member's upstream credentials.
func (c *Client) checkoutDirectory(ctx context.Context, runtimeID string, req DirectoryListingRequest) directoryListingReport {
	fail := func(reason string) directoryListingReport { return directoryListingReport{Error: reason} }
	job := req.Checkout
	if validateLocalPath(req.Path) != nil {
		return fail("choose an existing writable, unprotected directory")
	}
	root, err := filepath.EvalSymlinks(req.Path)
	if err != nil {
		return fail("cannot resolve destination")
	}
	remote, err := url.Parse(job.Remote)
	if err != nil || remote.Scheme != "https" || remote.Host == "" || remote.User != nil || remote.RawQuery != "" || remote.Fragment != "" || !strings.HasSuffix(remote.Path, "/"+job.Repository+".git") {
		return fail("invalid repository URL")
	}
	endpoint, err := url.Parse(strings.TrimRight(c.baseURL, "/") + "/")
	if err != nil || endpoint.Host == "" {
		return fail("invalid server URL")
	}
	endpoint = endpoint.JoinPath("/api/daemon/runtimes", runtimeID, "checkout", req.ID, job.Repository+".git")
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return fail("cannot start Git transfer")
	}
	prefix := "/" + rand.Text() + ".git"
	proxy := &httputil.ReverseProxy{
		Transport: c.bundleClient.Transport,
		Rewrite: func(r *httputil.ProxyRequest) {
			upstream := *endpoint
			upstream.Path += strings.TrimPrefix(r.In.URL.Path, prefix)
			upstream.RawQuery = r.In.URL.RawQuery
			r.Out.URL = &upstream
			r.Out.Host = upstream.Host
			r.Out.Header = make(http.Header)
			for _, key := range []string{"Git-Protocol", "Content-Type", "Content-Encoding", "Accept"} {
				if value := r.In.Header.Get(key); value != "" {
					r.Out.Header.Set(key, value)
				}
			}
			r.Out.Header.Set("Authorization", "Bearer "+c.Token())
			c.setIdentityHeaders(r.Out)
		},
	}
	server := &http.Server{ReadHeaderTimeout: 5 * time.Second, Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Host != listener.Addr().String() || !((r.Method == "GET" && r.URL.RequestURI() == prefix+"/info/refs?service=git-upload-pack") || (r.Method == "POST" && r.URL.RequestURI() == prefix+"/git-upload-pack")) {
			http.NotFound(w, r)
			return
		}
		proxy.ServeHTTP(w, r)
	})}
	go func() { _ = server.Serve(listener) }()
	defer server.Close()
	transport := fmt.Sprintf("http://%s%s", listener.Addr(), prefix)
	status, code, detail := gitlabgroup.Sync(ctx, root, job.Repository, job.Remote, job.Branch, transport, "")
	if status == "failed" {
		return fail(detail)
	}
	return directoryListingReport{Listing: &DirectoryListing{Path: root, CheckoutStatus: status, CheckoutCode: code, Detail: detail}}
}
