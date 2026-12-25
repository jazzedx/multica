package handler

import (
	"context"
	"strings"
	"unicode"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/mozillazg/go-pinyin"
)

// Code author identity resolution (VTX-438)
//
// A git commit carries an author name and email chosen on the developer's
// machine, while Multica knows the same person by their workspace account
// name, email, git identity or GitHub login. Boards used to match the two by
// exact normalized name/email only (plus a unique email-local prefix), which
// leaves many authors unmatched in workspaces whose git names mix Chinese
// display names with pinyin account logins: 刘松林 commits as
// liusl@tysoft.com while the account is liusl; 张 奥军 commits as zhangaj;
// 杨晶 commits as yangj@tysoft.com while the account is yangjing.
//
// The rule library below is derived from the intePLM-v20 workspace sample: a
// Chinese name maps to every mix of full pinyin syllables and their initials,
// so 刘松林 yields liusonglin / lsl / liusl (surname full + given initials),
// 张 奥军 yields zhangaj, 王 林海 yields wanglh, 汪 洋 yields wangy and
// 秦申学 yields qinsx. An incomplete pinyin is accepted only when it uniquely
// prefixes one member's identity (yangj -> yangjing). Anything still
// ambiguous, or not matched at all, is left for the admin's manual binding.

// codeAuthorMember is one workspace member's git-facing identities.
type codeAuthorMember struct {
	UserID      string
	Name        string
	Email       string
	GitName     string
	GitEmail    string
	GitHubLogin string
}

// codeAuthorMatch is the platform user a git author resolved to.
type codeAuthorMatch struct {
	UserID   string
	UserName string
	Match    string // "manual" or "rule"
}

// codeAuthorResolver mirrors the identity keys of every workspace member and
// the admin's manual bindings. A key shared by two members is dropped from the
// rule lookup instead of being pinned on whichever row was read last.
type codeAuthorResolver struct {
	owners    map[string]string
	ambiguous map[string]struct{}
	names     map[string]string
	bindings  map[string]string
}

func newCodeAuthorResolver() *codeAuthorResolver {
	return &codeAuthorResolver{
		owners:    map[string]string{},
		ambiguous: map[string]struct{}{},
		names:     map[string]string{},
		bindings:  map[string]string{},
	}
}

// addMember records the identities a member answers to by rule.
func (r *codeAuthorResolver) addMember(m codeAuthorMember) {
	if r == nil || m.UserID == "" {
		return
	}
	if name := strings.TrimSpace(m.Name); name != "" {
		r.names[m.UserID] = name
	} else if _, ok := r.names[m.UserID]; !ok {
		r.names[m.UserID] = m.UserID
	}
	for _, key := range codeAuthorIdentityKeys(m) {
		if key == "" {
			continue
		}
		if previous, exists := r.owners[key]; exists && previous != m.UserID {
			r.ambiguous[key] = struct{}{}
			continue
		}
		r.owners[key] = m.UserID
	}
}

// addBinding records an admin's manual binding, which wins over every rule.
func (r *codeAuthorResolver) addBinding(author, userID string) {
	if r == nil || userID == "" {
		return
	}
	if key := normalizeCodeAuthor(author); key != "" {
		r.bindings[key] = userID
	}
}

func (r *codeAuthorResolver) matchFor(userID, source string) codeAuthorMatch {
	name := r.names[userID]
	if name == "" {
		name = userID
	}
	return codeAuthorMatch{UserID: userID, UserName: name, Match: source}
}

// resolve maps a git author (name plus any known emails) to a member. The
// admin's manual binding is tried first, then exact identity keys, then a
// unique incomplete pinyin / abbreviated-login prefix.
func (r *codeAuthorResolver) resolve(author string, emails ...string) (codeAuthorMatch, bool) {
	if r == nil {
		return codeAuthorMatch{}, false
	}
	nameKey := normalizeCodeAuthor(author)
	if nameKey != "" {
		if userID, ok := r.bindings[nameKey]; ok {
			return r.matchFor(userID, "manual"), true
		}
	}
	candidates := codeAuthorCandidates(author, emails...)
	for _, key := range candidates {
		if _, bad := r.ambiguous[key]; bad {
			continue
		}
		if userID, ok := r.owners[key]; ok {
			return r.matchFor(userID, "rule"), true
		}
	}
	for _, key := range candidates {
		if userID, ok := r.uniquePrefixOwner(key); ok {
			return r.matchFor(userID, "rule"), true
		}
	}
	return codeAuthorMatch{}, false
}

// uniquePrefixOwner finds the one member an incomplete pinyin or abbreviated
// login names. A prefix shared by two members (liu -> liuh / liusl / liusm)
// stays unmatched rather than guessed.
func (r *codeAuthorResolver) uniquePrefixOwner(key string) (string, bool) {
	if len(key) < 3 || strings.Contains(key, "@") || !isASCIIKey(key) {
		return "", false
	}
	matched := ""
	for ownerKey, userID := range r.owners {
		if _, bad := r.ambiguous[ownerKey]; bad {
			continue
		}
		prefix := strings.HasPrefix(ownerKey, key) ||
			(isASCIIKey(ownerKey) && len(ownerKey) >= 3 && strings.HasPrefix(key, ownerKey))
		if !prefix {
			continue
		}
		if matched != "" && matched != userID {
			return "", false
		}
		matched = userID
	}
	return matched, matched != ""
}

func isASCIIKey(value string) bool {
	if value == "" {
		return false
	}
	for _, r := range value {
		if r > unicode.MaxASCII || !(unicode.IsLetter(r) || unicode.IsDigit(r) || r == '.' || r == '_' || r == '-') {
			return false
		}
	}
	return true
}

// codeAuthorIdentityKeys lists the normalized keys a member answers to:
// account name, email and its local part, explicit git identity, linked GitHub
// login, and pinyin shorthand of Chinese names.
func codeAuthorIdentityKeys(m codeAuthorMember) []string {
	keys := make([]string, 0, 16)
	seen := map[string]bool{}
	add := func(value string) {
		key := normalizeCodeAuthor(value)
		if key == "" || seen[key] {
			return
		}
		seen[key] = true
		keys = append(keys, key)
	}
	add(m.Name)
	add(m.Email)
	add(m.GitName)
	add(m.GitEmail)
	add(m.GitHubLogin)
	for _, email := range []string{m.Email, m.GitEmail} {
		if local, _, found := strings.Cut(email, "@"); found {
			add(local)
		}
	}
	for _, name := range []string{m.Name, m.GitName} {
		for _, variant := range pinyinNameVariants(name) {
			add(variant)
		}
	}
	return keys
}

// codeAuthorCandidates lists the normalized keys a git author can be looked up
// by: email, email local part, author name, and pinyin shorthand of a Chinese
// name.
func codeAuthorCandidates(author string, emails ...string) []string {
	keys := make([]string, 0, 16)
	seen := map[string]bool{}
	add := func(value string) {
		key := normalizeCodeAuthor(value)
		if key == "" || seen[key] {
			return
		}
		seen[key] = true
		keys = append(keys, key)
	}
	for _, email := range emails {
		add(email)
		if local, _, found := strings.Cut(email, "@"); found {
			add(local)
		}
	}
	add(author)
	for _, variant := range pinyinNameVariants(author) {
		add(variant)
	}
	return keys
}

// pinyinNameVariants returns the shorthand spellings of a Han name: every mix
// of a full pinyin syllable and its initial letter (liusonglin, lsl, liusl for
// 刘松林), plus the full and initials-only forms. A non-Han or empty name has
// no pinyin variants.
func pinyinNameVariants(value string) []string {
	syllables := pinyinSyllables(value)
	if len(syllables) == 0 || len(syllables) > 6 {
		return nil
	}
	variants := make([]string, 0, 1<<len(syllables))
	seen := map[string]bool{}
	for mask := 0; mask < 1<<len(syllables); mask++ {
		var b strings.Builder
		for i, syllable := range syllables {
			if mask&(1<<i) != 0 {
				b.WriteString(syllable)
			} else if syllable != "" {
				b.WriteByte(syllable[0])
			}
		}
		key := normalizeCodeAuthor(b.String())
		if key == "" || seen[key] {
			continue
		}
		seen[key] = true
		variants = append(variants, key)
	}
	return variants
}

func pinyinSyllables(value string) []string {
	args := pinyin.NewArgs()
	var syllables []string
	for _, r := range value {
		// Spaces are how Chinese display names separate the surname; skip the
		// separators instead of rejecting the name.
		if r == ' ' || r == '\t' || r == '　' || r == '·' || r == '•' {
			continue
		}
		if !unicode.Is(unicode.Han, r) {
			return nil
		}
		readings := pinyin.SinglePinyin(r, args)
		if len(readings) == 0 {
			return nil
		}
		syllables = append(syllables, strings.ToLower(readings[0]))
	}
	return syllables
}

// codeAuthorKeys lists the normalized identities one member answers to.
func codeAuthorKeys(name, email string) []string {
	keys := make([]string, 0, 3)
	add := func(value string) {
		key := normalizeCodeAuthor(value)
		if key == "" {
			return
		}
		for _, existing := range keys {
			if existing == key {
				return
			}
		}
		keys = append(keys, key)
	}
	add(name)
	add(email)
	if local, _, found := strings.Cut(email, "@"); found {
		add(local)
	}
	return keys
}

// normalizeCodeAuthor folds a git identity to the form both sides compare on:
// trimmed, lowercased, with the inner spaces removed so "Liu Hao" and "liuhao"
// do not become two people.
func normalizeCodeAuthor(value string) string {
	trimmed := strings.ToLower(strings.TrimSpace(value))
	if trimmed == "" {
		return ""
	}
	trimmed = strings.NewReplacer(" ", "", "\t", "", "　", "").Replace(trimmed)
	return strings.TrimPrefix(trimmed, "@")
}

// workspaceCodeAuthorResolver builds the resolver for one workspace: every
// member's identities plus the admin's manual bindings.
func (h *Handler) workspaceCodeAuthorResolver(ctx context.Context, wsID pgtype.UUID) (*codeAuthorResolver, error) {
	resolver := newCodeAuthorResolver()
	if h == nil || h.DB == nil {
		return resolver, nil
	}
	rows, err := h.DB.Query(ctx, `
		SELECT m.user_id::text, u.name, u.email,
		       COALESCE(u.git_name, ''), COALESCE(u.git_email, ''), COALESCE(u.github_login, '')
		FROM member m
		JOIN "user" u ON u.id = m.user_id
		WHERE m.workspace_id = $1::uuid
	`, wsID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var userID, name, email, gitName, gitEmail, githubLogin string
		if err := rows.Scan(&userID, &name, &email, &gitName, &gitEmail, &githubLogin); err != nil {
			return nil, err
		}
		resolver.addMember(codeAuthorMember{
			UserID: userID, Name: name, Email: email,
			GitName: gitName, GitEmail: gitEmail, GitHubLogin: githubLogin,
		})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	bound, err := h.DB.Query(ctx, `
		SELECT author_key, user_id::text
		FROM repository_code_author_binding
		WHERE workspace_id = $1::uuid
	`, wsID)
	if err != nil {
		return nil, err
	}
	defer bound.Close()
	for bound.Next() {
		var authorKey, userID string
		if err := bound.Scan(&authorKey, &userID); err != nil {
			return nil, err
		}
		resolver.addBinding(authorKey, userID)
	}
	if err := bound.Err(); err != nil {
		return nil, err
	}
	return resolver, nil
}
