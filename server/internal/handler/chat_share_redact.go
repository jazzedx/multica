package handler

import (
	"regexp"
	"strings"
	"unicode/utf8"

	"github.com/multica-ai/multica/server/pkg/redact"
)

const (
	shareWhitespace    = " \t\r\n\f\v"
	shareURLBreaks     = shareWhitespace + "<>\"'"
	redactedShareURL   = "[URL]"
	redactedShareValue = "[REDACTED]"
)

var (
	chatShareURLStart = regexp.MustCompile(`(?i)(?:https?://|file:/{1,3}|data:[a-z]+/|/api/attachments/|/api/files/|multica://)`)
	// A Markdown link or image target that is one of the URLs above.
	chatShareLinkTarget = regexp.MustCompile(`\]\([ \t]*<?` + chatShareURLStart.String())
	chatShareSensitive  = regexp.MustCompile(`(?im)(?:密码|口令|密钥|令牌|验证码|提取码|访问码|password|passwd|token|api[_ -]?key|secret|authorization|cookie)["']?\s*[:=：]\s*[^\r\n]+`)
	// The markers redact.Text writes, which are the only ones holding a space.
	shareRedactMarker = regexp.MustCompile(`\[REDACTED(?: [A-Z0-9]+)+\]`)
	gluedRedactMarker = regexp.MustCompile(`\[REDACTED(?:` + shareMarkerGlue + `[A-Z0-9]+)+\]`)
)

// shareMarkerGlue stands in for the spaces of a redact.Text marker while URLs
// are replaced. Stored message text cannot hold a NUL byte.
const shareMarkerGlue = "\x00"

// redactShareText runs redact.Text before the URL rule, so a named credential
// inside a URL ("?password=...") is masked up to white space whatever the URL
// rule later decides about where the URL ends. The markers redact.Text writes
// contain spaces, which would end a URL early and leave its later parameters
// readable, so they are glued while URLs are replaced.
func redactShareText(content string) string {
	text := shareRedactMarker.ReplaceAllStringFunc(redact.Text(content), func(marker string) string {
		return strings.ReplaceAll(marker, " ", shareMarkerGlue)
	})
	text = gluedRedactMarker.ReplaceAllStringFunc(redactShareURLs(text), func(marker string) string {
		return strings.ReplaceAll(marker, shareMarkerGlue, " ")
	})
	return strings.TrimSpace(chatShareSensitive.ReplaceAllString(text, redactedShareValue))
}

// redactShareURLs replaces every URL and leaves the text around it alone.
// Markdown targets go first and as a whole, so "[label](url)" stays a link.
func redactShareURLs(text string) string {
	var out strings.Builder
	for {
		target := chatShareLinkTarget.FindStringIndex(text)
		if target == nil {
			out.WriteString(redactBareShareURLs(text))
			return out.String()
		}
		out.WriteString(redactBareShareURLs(text[:target[0]]))
		rest := text[target[0]+len("]("):]
		if end := shareLinkTargetEnd(rest); end > 0 {
			out.WriteString("](" + redactedShareURL)
			text = rest[end:]
			continue
		}
		// Not a complete link. Treat what follows as ordinary text.
		out.WriteString("](")
		start := chatShareURLStart.FindStringIndex(rest)[0]
		end := start + shareURLEnd(rest[start:], true)
		out.WriteString(rest[:start] + redactedShareURL)
		text = rest[end:]
	}
}

func redactBareShareURLs(text string) string {
	var out strings.Builder
	for {
		start := chatShareURLStart.FindStringIndex(text)
		if start == nil {
			out.WriteString(text)
			return out.String()
		}
		out.WriteString(text[:start[0]] + redactedShareURL)
		text = text[start[0]+shareURLEnd(text[start[0]:], true):]
	}
}

// shareLinkTargetEnd returns the length of the destination that opens s, just
// after "](", or 0 when the link is not closed. The closing parenthesis and an
// optional title are not part of it.
func shareLinkTargetEnd(s string) int {
	body := strings.TrimLeft(s, " \t")
	lead := len(s) - len(body)
	if strings.HasPrefix(body, "<") {
		if end := strings.IndexAny(body, ">\r\n"); end > 0 && body[end] == '>' {
			return lead + end + 1
		}
		return 0
	}
	end := shareURLEnd(body, false)
	if end < len(body) && body[end] == ')' {
		return lead + end
	}
	// A title or padding may separate the destination from the parenthesis.
	after := strings.TrimLeft(body[end:], " \t")
	if after != body[end:] && after != "" && strings.ContainsRune(`)"'(`, rune(after[0])) {
		return lead + end
	}
	return 0
}

// shareURLEnd returns the length of the URL that opens s.
//
// It always ends at white space, a quote or an angle bracket. It ends earlier,
// at a parenthesis it did not open or, in running text, at CJK punctuation, only
// when nothing after that character looks like part of a URL (see
// nextShareURLStructure). An ASCII ")" directly before an ASCII letter or digit
// never ends it.
//
// Guaranteed: when a URL ends early, the rest of its run, up to white space or
// the next Markdown link target, holds no user info separator, query, fragment,
// parameter, path segment, escape, file extension or host part. Ordinary text
// that contains one of those is removed with the URL.
//
// Not guaranteed: a value with an unescaped terminator in it and only plain
// characters after that. "?sig=ab，cd" leaves "，cd" and "?sig=a)-cd" leaves
// ")-cd", because both read exactly like text that follows a link. A quote
// always ends a URL, so "user:pa'ss@host" leaves "'ss@host". Values of named
// credentials (password=, token=, secret= and the like) are not affected:
// redact.Text has masked them up to white space before this runs.
func shareURLEnd(s string, prose bool) int {
	depth, structure := 0, -1
	for i, r := range s {
		switch {
		case strings.ContainsRune(shareURLBreaks, r):
			return i
		case r == '(':
			depth++
			continue
		case r == ')' && depth > 0:
			depth--
			continue
		case r == ')':
			if isASCIIAlnumAt(s, i+1) {
				continue
			}
		case prose && isCJKPunctuation(r):
		default:
			continue
		}
		// The last answer still holds until the scan has passed it.
		if structure < i {
			structure = nextShareURLStructure(s, i+utf8.RuneLen(r))
		}
		if structure < 0 {
			return i
		}
	}
	return len(s)
}

// nextShareURLStructure returns the first position at or after from that marks
// the text as part of a URL, or -1 when the run holds none. The run ends at white
// space or where a Markdown link target of any kind opens, so a link that
// follows is never taken for the tail of this one. Quotes do not end it, so a
// quote inside a password cannot hide the "@" behind it.
func nextShareURLStructure(s string, from int) int {
	for i := from; i < len(s); i++ {
		switch c := s[i]; {
		case strings.IndexByte(shareWhitespace, c) >= 0:
			return -1
		case strings.IndexByte("@?&#=/%", c) >= 0, c == '.' && isASCIIAlnumAt(s, i+1):
			return i
		case c == ']' && i+1 < len(s) && s[i+1] == '(':
			return -1
		}
	}
	return -1
}

func isASCIIAlnumAt(s string, i int) bool {
	if i >= len(s) {
		return false
	}
	c := s[i]
	return c >= '0' && c <= '9' || c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z'
}

func isCJKPunctuation(r rune) bool {
	switch {
	case r >= 0x3000 && r <= 0x3003, r >= 0x3008 && r <= 0x3011, r >= 0x3014 && r <= 0x301F:
		return true
	case r >= 0xFF01 && r <= 0xFF0F, r >= 0xFF1A && r <= 0xFF20, r >= 0xFF3B && r <= 0xFF40, r >= 0xFF5B && r <= 0xFF65:
		return true
	}
	return strings.ContainsRune("“”‘’…—", r)
}
