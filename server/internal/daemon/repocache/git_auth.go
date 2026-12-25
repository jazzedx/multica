package repocache

import (
	"context"
	wire "github.com/multica-ai/multica/server/pkg/relayprotocol"
	"net/url"
	"regexp"
	"strconv"
	"strings"
)

// gitHTTPAuth is the code-host Authorization header for one git remote.
// authorization is the header value without the "Authorization:" prefix,
// for example "token …". It is a secret.
type gitHTTPAuth struct {
	origin        string
	relayURL      string
	authorization string
}

type gitAuthKey struct{}

func withGitHTTPAuth(ctx context.Context, repoURL, authorization string) context.Context {
	origin := gitHTTPOrigin(repoURL)
	authorization = strings.TrimSpace(authorization)
	if origin == "" || authorization == "" {
		return ctx
	}
	auth := gitHTTPAuth{origin: origin, authorization: authorization}
	if strings.HasPrefix(authorization, "Bearer ") && wire.GitTaskID(repoURL) != "" {
		auth.relayURL = repoURL
	}
	return context.WithValue(ctx, gitAuthKey{}, auth)
}

func gitHTTPOrigin(raw string) string {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || u.Host == "" {
		return ""
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return ""
	}
	return u.Scheme + "://" + u.Host
}

// gitEnvWithAuth is gitEnvForContext plus the connected code host's
// Authorization header, if any. When the context already carries per-remote
// credentials (Managed Bot mode, see withRemoteAuthFor) those win, so a
// remote never receives two Authorization headers.
func gitEnvWithAuth(ctx context.Context) []string {
	env := gitEnvForContext(ctx)
	if ctx == nil {
		return env
	}
	if _, ok := remoteAuthFromContext(ctx); ok {
		return env
	}
	auth, _ := ctx.Value(gitAuthKey{}).(gitHTTPAuth)
	if auth.origin == "" || auth.authorization == "" {
		return env
	}
	// An empty helper resets the list so a stored domain password is not
	// offered to this host. The header is not scoped to the original URL:
	// the machine gitconfig may rewrite that URL onto another host before
	// the request is sent. The machine gitconfig is ignored for this command
	// so that rewrite cannot also pin a different username.
	headerKey := "http.extraHeader"
	if auth.relayURL != "" {
		headerKey = "http." + auth.relayURL + ".extraHeader"
		env = appendGitConfig(env, "http.followRedirects", "false")
	}
	env = appendGitConfig(env, "credential.helper", "", headerKey, "Authorization: "+auth.authorization)
	env = setEnv(env, "GIT_CONFIG_NOSYSTEM", "1")
	env = setEnv(env, "GIT_CONFIG_GLOBAL", "/dev/null")
	return env
}

func setEnv(env []string, key, value string) []string {
	prefix := key + "="
	for i, entry := range env {
		if strings.HasPrefix(entry, prefix) {
			env[i] = prefix + value
			return env
		}
	}
	return append(env, prefix+value)
}

func appendGitConfig(env []string, pairs ...string) []string {
	if len(pairs) == 0 || len(pairs)%2 != 0 {
		return env
	}
	start, countAt := gitConfigNextIndex(env)
	add := len(pairs) / 2
	out := make([]string, 0, len(env)+1+len(pairs))
	replaced := false
	for i, entry := range env {
		if strings.HasPrefix(entry, "GIT_CONFIG_COUNT=") {
			if i == countAt {
				out = append(out, "GIT_CONFIG_COUNT="+strconv.Itoa(start+add))
				replaced = true
			}
			continue
		}
		out = append(out, entry)
	}
	if !replaced {
		out = append(out, "GIT_CONFIG_COUNT="+strconv.Itoa(start+add))
	}
	for i := 0; i < add; i++ {
		idx := strconv.Itoa(start + i)
		out = append(out,
			"GIT_CONFIG_KEY_"+idx+"="+pairs[i*2],
			"GIT_CONFIG_VALUE_"+idx+"="+pairs[i*2+1],
		)
	}
	return out
}

// gitConfigNextIndex returns the first free GIT_CONFIG_* slot and the slice
// index of the count entry git itself will read (the first one).
func gitConfigNextIndex(env []string) (start, countAt int) {
	countAt = -1
	count := 0
	maxKey := -1
	for i, entry := range env {
		if strings.HasPrefix(entry, "GIT_CONFIG_COUNT=") && countAt < 0 {
			count, _ = strconv.Atoi(strings.TrimPrefix(entry, "GIT_CONFIG_COUNT="))
			countAt = i
		}
		if rest, ok := strings.CutPrefix(entry, "GIT_CONFIG_KEY_"); ok {
			n, _, _ := strings.Cut(rest, "=")
			if v, err := strconv.Atoi(n); err == nil && v > maxKey {
				maxKey = v
			}
		}
	}
	if maxKey+1 > count {
		count = maxKey + 1
	}
	return count, countAt
}

var gitAuthorizationRE = regexp.MustCompile(`(?i)Authorization:\s+(?:Basic\s+\S+|token\s+\S+|Bearer\s+\S+|\S+)`)

func scrubGitSecrets(s string) string {
	return gitAuthorizationRE.ReplaceAllString(s, "Authorization: [redacted]")
}
