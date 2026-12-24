package execenv

import (
	"strings"

	"github.com/multica-ai/multica/server/internal/gitenv"
)

// FoldGitConfigEnv moves the GIT_CONFIG_COUNT / GIT_CONFIG_KEY_<n> /
// GIT_CONFIG_VALUE_<n> entries an agent would see into GIT_CONFIG_PARAMETERS,
// the same command-line scope git reads for `git -c`. Agent shells commonly
// drop variables whose names contain KEY; losing GIT_CONFIG_KEY_<n> while
// GIT_CONFIG_COUNT survives makes every git command fail. Git reads the
// counted entries before GIT_CONFIG_PARAMETERS, so they are placed first.
//
// Malformed counted entries (an empty key, a missing value, or a count that
// does not match) and malformed GIT_CONFIG_PARAMETERS entries are dropped
// instead of being handed to git, so an inherited broken config cannot make
// every command fail with "error: empty config key".
func FoldGitConfigEnv(env map[string]string, inherited []string) {
	baseHasCount, baseHasParams := false, false
	for _, entry := range inherited {
		name, _, ok := strings.Cut(entry, "=")
		if !ok {
			continue
		}
		switch strings.ToUpper(name) {
		case "GIT_CONFIG_COUNT":
			baseHasCount = true
		case "GIT_CONFIG_PARAMETERS":
			baseHasParams = true
		}
	}
	_, envHasCount := lookupEnvFold(env, "GIT_CONFIG_COUNT")
	params, envHasParams := lookupEnvFold(env, "GIT_CONFIG_PARAMETERS")
	if !envHasParams {
		for _, entry := range inherited {
			if name, value, ok := strings.Cut(entry, "="); ok && strings.EqualFold(name, "GIT_CONFIG_PARAMETERS") {
				params = value
				break
			}
		}
	}
	if !envHasCount && !baseHasCount && !envHasParams && !baseHasParams {
		return
	}
	pairs := gitenv.ResolveCounted(env, inherited)
	filtered := gitenv.SanitizeParameters(params)

	for key := range env {
		if gitenv.IsCountedKey(key) || strings.EqualFold(key, "GIT_CONFIG_PARAMETERS") {
			delete(env, key)
		}
	}
	if baseHasCount {
		env["GIT_CONFIG_COUNT"] = "0"
	}
	if len(pairs) > 0 {
		parts := make([]string, 0, len(pairs)+1)
		for _, p := range pairs {
			parts = append(parts, gitSingleQuote(p.Key)+"="+gitSingleQuote(p.Value))
		}
		if filtered != "" {
			parts = append(parts, filtered)
		}
		env["GIT_CONFIG_PARAMETERS"] = strings.Join(parts, " ")
	} else if envHasParams || baseHasParams {
		// An empty value overrides a malformed inherited GIT_CONFIG_PARAMETERS
		// in the merged child environment.
		env["GIT_CONFIG_PARAMETERS"] = filtered
	}
}

func lookupEnvFold(env map[string]string, name string) (string, bool) {
	for k, v := range env {
		if strings.EqualFold(k, name) {
			return v, true
		}
	}
	return "", false
}

func gitSingleQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}
