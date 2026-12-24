// Package gitenv parses and repairs the environment-scoped Git configuration
// carried in GIT_CONFIG_COUNT / GIT_CONFIG_KEY_<n> / GIT_CONFIG_VALUE_<n> and
// GIT_CONFIG_PARAMETERS.
//
// The daemon inherits its process environment from whatever launched it — a
// terminal, an agent task shell, the desktop app. That environment can carry
// an env-scoped Git configuration that does not match itself: a count with a
// missing or empty key (for example after a shell dropped names containing
// KEY), or a GIT_CONFIG_PARAMETERS entry with an empty key. Git then exits
// with "error: empty config key" or "error: missing config key GIT_CONFIG_KEY_0"
// before it contacts a remote, so every clone, fetch and worktree fails.
//
// The helpers here keep the well-formed entries, drop the malformed ones and
// renumber the counted entries from zero, so a broken inherited environment
// cannot take every Git command down with it.
package gitenv

import (
	"strconv"
	"strings"
)

// Pair is one Git configuration entry.
type Pair struct {
	Key   string
	Value string
}

// IsCountedKey reports whether name belongs to the counted Git config block
// (GIT_CONFIG_COUNT, GIT_CONFIG_KEY_<n>, GIT_CONFIG_VALUE_<n>). Matching is
// case-insensitive because Windows resolves environment names that way.
func IsCountedKey(name string) bool {
	upper := strings.ToUpper(name)
	if upper == "GIT_CONFIG_COUNT" {
		return true
	}
	if rest, ok := strings.CutPrefix(upper, "GIT_CONFIG_KEY_"); ok && isDigits(rest) {
		return true
	}
	if rest, ok := strings.CutPrefix(upper, "GIT_CONFIG_VALUE_"); ok && isDigits(rest) {
		return true
	}
	return false
}

func isDigits(s string) bool {
	if s == "" {
		return false
	}
	for _, c := range s {
		if c < '0' || c > '9' {
			return false
		}
	}
	return true
}

// countedFrom collects the well-formed counted entries from rawCount, keys and
// values. Only indices below the declared count are considered; a pair is kept
// when its key is non-empty and its value is present.
func countedFrom(rawCount string, keys, values map[int]string) []Pair {
	count, err := strconv.Atoi(strings.TrimSpace(rawCount))
	if err != nil || count <= 0 {
		return nil
	}
	pairs := make([]Pair, 0, count)
	for i := 0; i < count; i++ {
		key, hasKey := keys[i]
		if !hasKey || !validKey(key) {
			continue
		}
		value, hasValue := values[i]
		if !hasValue {
			continue
		}
		pairs = append(pairs, Pair{Key: key, Value: value})
	}
	return pairs
}

// validKey reports whether a config key is usable. Git rejects an empty key
// and a key containing a newline; other validation is left to Git.
func validKey(key string) bool {
	if strings.TrimSpace(key) == "" {
		return false
	}
	return !strings.ContainsAny(key, "\r\n")
}

func parseCounted(env []string) (rawCount string, keys, values map[int]string) {
	keys = make(map[int]string)
	values = make(map[int]string)
	for _, entry := range env {
		name, value, ok := strings.Cut(entry, "=")
		if !ok {
			continue
		}
		upper := strings.ToUpper(name)
		switch {
		case upper == "GIT_CONFIG_COUNT":
			rawCount = value
		case strings.HasPrefix(upper, "GIT_CONFIG_KEY_"):
			if idx, err := strconv.Atoi(strings.TrimPrefix(upper, "GIT_CONFIG_KEY_")); err == nil {
				keys[idx] = value
			}
		case strings.HasPrefix(upper, "GIT_CONFIG_VALUE_"):
			if idx, err := strconv.Atoi(strings.TrimPrefix(upper, "GIT_CONFIG_VALUE_")); err == nil {
				values[idx] = value
			}
		}
	}
	return rawCount, keys, values
}

// Counted returns the well-formed counted Git config entries in env, in index
// order.
func Counted(env []string) []Pair {
	rawCount, keys, values := parseCounted(env)
	return countedFrom(rawCount, keys, values)
}

// ResolveCounted returns the well-formed counted entries visible to a child
// process whose explicit environment is overrides and whose inherited
// environment is inherited. A key set in overrides wins over inherited, the
// same precedence Git applies to the child environment.
func ResolveCounted(overrides map[string]string, inherited []string) []Pair {
	base := make(map[string]string)
	for _, entry := range inherited {
		name, value, ok := strings.Cut(entry, "=")
		if !ok || !strings.HasPrefix(strings.ToUpper(name), "GIT_CONFIG_") {
			continue
		}
		base[strings.ToUpper(name)] = value
	}
	lookup := func(name string) (string, bool) {
		for k, v := range overrides {
			if strings.EqualFold(k, name) {
				return v, true
			}
		}
		v, ok := base[strings.ToUpper(name)]
		return v, ok
	}
	rawCount, _ := lookup("GIT_CONFIG_COUNT")
	count, err := strconv.Atoi(strings.TrimSpace(rawCount))
	if err != nil || count <= 0 {
		return nil
	}
	pairs := make([]Pair, 0, count)
	for i := 0; i < count; i++ {
		key, ok := lookup("GIT_CONFIG_KEY_" + strconv.Itoa(i))
		if !ok || !validKey(key) {
			continue
		}
		value, ok := lookup("GIT_CONFIG_VALUE_" + strconv.Itoa(i))
		if !ok {
			continue
		}
		pairs = append(pairs, Pair{Key: key, Value: value})
	}
	return pairs
}

// SanitizedEnv returns env with its env-scoped Git configuration replaced by a
// consistent counted block and filtered GIT_CONFIG_PARAMETERS. All other
// entries keep their original order.
func SanitizedEnv(env []string) []string {
	rawCount, keys, values := parseCounted(env)
	pairs := countedFrom(rawCount, keys, values)
	var parameters string
	out := make([]string, 0, len(env)+1+2*len(pairs))
	for _, entry := range env {
		name, value, ok := strings.Cut(entry, "=")
		if ok && strings.EqualFold(name, "GIT_CONFIG_PARAMETERS") {
			parameters = value
			continue
		}
		if IsCountedKey(name) {
			continue
		}
		out = append(out, entry)
	}
	if len(pairs) > 0 {
		out = append(out, "GIT_CONFIG_COUNT="+strconv.Itoa(len(pairs)))
		for i, p := range pairs {
			out = append(out, "GIT_CONFIG_KEY_"+strconv.Itoa(i)+"="+p.Key, "GIT_CONFIG_VALUE_"+strconv.Itoa(i)+"="+p.Value)
		}
	}
	if filtered := SanitizeParameters(parameters); filtered != "" {
		out = append(out, "GIT_CONFIG_PARAMETERS="+filtered)
	}
	return out
}

// SanitizeParameters drops entries with an empty or malformed key from a
// GIT_CONFIG_PARAMETERS value, keeping the remaining entries verbatim.
func SanitizeParameters(raw string) string {
	kept := make([]string, 0, 4)
	i := 0
	for i < len(raw) {
		for i < len(raw) && isSpace(raw[i]) {
			i++
		}
		if i >= len(raw) {
			break
		}
		start := i
		key, next, ok := dequote(raw, i)
		if !ok || next >= len(raw) || raw[next] != '=' {
			break
		}
		_, end, ok := dequote(raw, next+1)
		if !ok {
			break
		}
		i = end
		if validKey(key) {
			kept = append(kept, raw[start:i])
		}
	}
	return strings.Join(kept, " ")
}

func isSpace(c byte) bool {
	return c == ' ' || c == '\t' || c == '\n' || c == '\r'
}

// dequote parses one single-quoted token starting at raw[start]. A closing
// quote ends the token unless it is followed by a backslash-escaped quote or
// backslash (the escaped-quote form sq_quote_buf emits for a literal quote),
// after which the quoted run continues.
func dequote(raw string, start int) (value string, next int, ok bool) {
	if start >= len(raw) || raw[start] != '\'' {
		return "", start, false
	}
	var b strings.Builder
	i := start + 1
	for {
		if i >= len(raw) {
			return "", start, false
		}
		c := raw[i]
		if c == '\'' {
			i++
			if i+1 < len(raw) && raw[i] == '\\' && (raw[i+1] == '\\' || raw[i+1] == '\'') {
				b.WriteByte(raw[i+1])
				i += 2
				if i >= len(raw) || raw[i] != '\'' {
					return "", start, false
				}
				i++
				continue
			}
			return b.String(), i, true
		}
		b.WriteByte(c)
		i++
	}
}

// WriteCounted replaces the counted Git config entries in env with pairs,
// leaving GIT_CONFIG_PARAMETERS untouched.
func WriteCounted(env map[string]string, pairs []Pair) {
	for k := range env {
		if IsCountedKey(k) {
			delete(env, k)
		}
	}
	if len(pairs) == 0 {
		return
	}
	for i, p := range pairs {
		env["GIT_CONFIG_KEY_"+strconv.Itoa(i)] = p.Key
		env["GIT_CONFIG_VALUE_"+strconv.Itoa(i)] = p.Value
	}
	env["GIT_CONFIG_COUNT"] = strconv.Itoa(len(pairs))
}

// AppendPairs appends pairs to the counted Git config in env, starting after
// any well-formed counted entries already present, and returns the names of
// the added entries.
func AppendPairs(env map[string]string, inherited []string, pairs []Pair) []string {
	existing := ResolveCounted(env, inherited)
	WriteCounted(env, existing)
	keys := make([]string, 0, len(pairs))
	for _, p := range pairs {
		idx := len(existing)
		key := "GIT_CONFIG_KEY_" + strconv.Itoa(idx)
		value := "GIT_CONFIG_VALUE_" + strconv.Itoa(idx)
		env[key] = p.Key
		env[value] = p.Value
		env["GIT_CONFIG_COUNT"] = strconv.Itoa(idx + 1)
		existing = append(existing, p)
		keys = append(keys, key)
	}
	return keys
}
