package relaygit

import (
	"net/netip"
	"net/url"
	"regexp"
	"strconv"
	"strings"

	"github.com/multica-ai/multica/server/internal/pullrequest"
	"github.com/multica-ai/multica/server/internal/serverconn"
	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

var dnsLabel = regexp.MustCompile(`^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$`)
var instanceSegment = regexp.MustCompile(`^[A-Za-z0-9._~-]+$`)

// ValidWorkspaceInstance validates the instance base before a managed GitLab request.
// DNS results are checked again by the transport on every connection.
func ValidWorkspaceInstance(raw string) bool {
	if len(raw) > 4096 || !strings.HasPrefix(raw, "https://") || strings.ContainsAny(raw, "?#%\\") {
		return false
	}
	u, err := url.Parse(raw)
	if err != nil || !validInstance(u) || u.String() != raw {
		return false
	}
	host := u.Hostname()
	authority := host
	if ip, err := netip.ParseAddr(host); err == nil {
		if ip.String() != host || !serverconn.AllowedTargetIP(ip) {
			return false
		}
		if ip.Is6() {
			authority = "[" + host + "]"
		}
	} else {
		dnsName := strings.ToLower(host)
		if len(host) > 253 || dnsName == "localhost" || strings.HasSuffix(dnsName, ".localhost") {
			return false
		}
		for label := range strings.SplitSeq(host, ".") {
			if !dnsLabel.MatchString(label) {
				return false
			}
		}
	}
	if port := u.Port(); port != "" {
		n, err := strconv.Atoi(port)
		if err != nil || n < 1 || n > 65535 || strconv.Itoa(n) != port {
			return false
		}
		authority += ":" + port
	}
	if authority != u.Host {
		return false
	}
	if u.Path != "" {
		for segment := range strings.SplitSeq(strings.TrimPrefix(u.Path, "/"), "/") {
			if segment == "." || segment == ".." || !instanceSegment.MatchString(segment) {
				return false
			}
		}
	}
	return true
}

// MaxAPIBody bounds the encoded API request carried by an api operation.
const MaxAPIBody = pullrequest.MaxAPIRequestBytes + 4096

func validAPIRequest(r relayprotocol.Request) bool {
	return r.Operation == string(API) && r.Repository == "" && !r.VersionTwo && r.Query == "" && r.ContentLength > 0 && r.ContentLength <= MaxAPIBody
}

// ValidAPIRequest reports whether r is a well-formed api operation.
func ValidAPIRequest(r relayprotocol.Request) bool { return validAPIRequest(r) }

func giteaAPI(provider string) bool { return provider == "gitea" || provider == "forgejo" }

// ValidProviderRequest limits Gitea and Forgejo calls to the operations their
// adapter implements; GitLab password-grant login and activity stay GitLab-only.
func ValidProviderRequest(r relayprotocol.Request) bool {
	switch {
	case r.Provider == "":
		return true
	case !giteaAPI(r.Provider) || r.Kind != "gitlab" || r.Auth.Mode == "personal" || r.Auth.Token != "":
		return false
	}
	switch Operation(r.Operation) {
	case WhoAmI, ListProjects, DiscoverFetch, DiscoverPush, Fetch, Push, MergeRequests, API:
		return true
	}
	return false
}

// ValidWorkspaceRequest limits each operation to the fields its GitLab adapter consumes.
func ValidWorkspaceRequest(r relayprotocol.Request) bool {
	if r.Kind != "gitlab" || r.Adapter != "" || !ValidWorkspaceInstance(r.Target) || len(r.Auth.Headers) != 0 || r.Auth.Secret == "" || !ValidProviderRequest(r) {
		return false
	}
	switch r.Auth.Mode {
	case "fixed", "token":
		if r.Auth.Username != "" && r.Auth.Username != "oauth2" {
			return false
		}
	case "personal":
		if r.Auth.Username == "" {
			return false
		}
	default:
		return false
	}
	if r.Operation != string(RepositoryActivity) && r.ActivityPath != "" || r.Operation != string(ListProjects) && r.Query != "" {
		return false
	}
	switch Operation(r.Operation) {
	case WhoAmI, ListProjects, TokenScopes:
		return r.Repository == "" && !r.VersionTwo && r.ContentLength == 0 && len(r.Query) <= 512
	case RepositoryActivity:
		return !r.VersionTwo && r.ContentLength == 0 && ValidRepositoryActivity(r.Repository, r.ActivityPath)
	case DiscoverFetch, DiscoverPush:
		return r.ContentLength == 0 && validProject(r.Repository)
	case Fetch, Push:
		return r.ContentLength >= -1 && validProject(r.Repository)
	case MergeRequests:
		return !r.VersionTwo && r.ContentLength > 0 && r.ContentLength <= pullrequest.MaxRequestBytes && validProject(r.Repository)
	case API:
		return validAPIRequest(r)
	}
	return false
}
