package execenv

import (
	"strconv"
	"strings"
)

// FoldGitConfigEnv moves the GIT_CONFIG_COUNT / GIT_CONFIG_KEY_<n> /
// GIT_CONFIG_VALUE_<n> entries an agent would see into GIT_CONFIG_PARAMETERS,
// the same command-line scope git reads for `git -c`. Agent shells commonly
// drop variables whose names contain KEY; losing GIT_CONFIG_KEY_<n> while
// GIT_CONFIG_COUNT survives makes every git command fail. Git reads the
// counted entries before GIT_CONFIG_PARAMETERS, so they are placed first.
// Malformed counted entries are left as they are for git to report.
func FoldGitConfigEnv(env map[string]string, inherited []string) {
	base := make(map[string]string)
	for _, entry := range inherited {
		if key, value, ok := strings.Cut(entry, "="); ok && strings.HasPrefix(key, "GIT_CONFIG_") {
			base[key] = value
		}
	}
	lookup := func(key string) (string, bool) {
		if value, ok := env[key]; ok {
			return value, true
		}
		value, ok := base[key]
		return value, ok
	}
	raw, ok := lookup("GIT_CONFIG_COUNT")
	if !ok {
		return
	}
	count, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil || count <= 0 {
		return
	}
	pairs := make([]string, 0, count+1)
	for i := 0; i < count; i++ {
		key, ok := lookup("GIT_CONFIG_KEY_" + strconv.Itoa(i))
		if !ok || key == "" {
			return
		}
		value, ok := lookup("GIT_CONFIG_VALUE_" + strconv.Itoa(i))
		if !ok {
			return
		}
		pairs = append(pairs, gitSingleQuote(key)+"="+gitSingleQuote(value))
	}
	if params, ok := lookup("GIT_CONFIG_PARAMETERS"); ok && strings.TrimSpace(params) != "" {
		pairs = append(pairs, params)
	}
	for i := 0; i < count; i++ {
		delete(env, "GIT_CONFIG_KEY_"+strconv.Itoa(i))
		delete(env, "GIT_CONFIG_VALUE_"+strconv.Itoa(i))
	}
	if _, inheritedCount := base["GIT_CONFIG_COUNT"]; inheritedCount {
		env["GIT_CONFIG_COUNT"] = "0"
	} else {
		delete(env, "GIT_CONFIG_COUNT")
	}
	env["GIT_CONFIG_PARAMETERS"] = strings.Join(pairs, " ")
}

func gitSingleQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}
