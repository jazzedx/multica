package kbsync

import (
	"net/url"
	"regexp"
	"strings"
)

// AssetKeyPrefix marks a link the converter could not resolve to a URL yet.
const AssetKeyPrefix = "kbsync-asset:"

var (
	assetImageRE = regexp.MustCompile(`!\[([^\]]*)\]\(` + regexp.QuoteMeta(AssetKeyPrefix) + `([^)\s]+)\)`)
	assetLinkRE  = regexp.MustCompile(`\[([^\]]*)\]\(` + regexp.QuoteMeta(AssetKeyPrefix) + `([^)\s]+)\)`)
)

// AssetKeys lists the distinct asset keys one Markdown body references.
func AssetKeys(markdown string) []string {
	seen := make(map[string]bool)
	var keys []string
	for _, match := range assetImageRE.FindAllStringSubmatch(markdown, -1) {
		if !seen[match[2]] {
			seen[match[2]] = true
			keys = append(keys, match[2])
		}
	}
	for _, match := range assetLinkRE.FindAllStringSubmatch(markdown, -1) {
		if !seen[match[2]] {
			seen[match[2]] = true
			keys = append(keys, match[2])
		}
	}
	return keys
}

// RewriteAssetLinks replaces each asset placeholder with the stored URL. A
// placeholder with no URL keeps its text: an image becomes its alt text, a
// link keeps its label, so a failed download never leaves broken Markdown.
func RewriteAssetLinks(markdown string, urls map[string]string) string {
	markdown = assetImageRE.ReplaceAllStringFunc(markdown, func(match string) string {
		groups := assetImageRE.FindStringSubmatch(match)
		alt, key := groups[1], groups[2]
		if target, ok := urls[key]; ok {
			return "![" + alt + "](" + target + ")"
		}
		if strings.TrimSpace(alt) == "" {
			return ""
		}
		return "*[" + alt + "]*"
	})
	return assetLinkRE.ReplaceAllStringFunc(markdown, func(match string) string {
		groups := assetLinkRE.FindStringSubmatch(match)
		label, key := groups[1], groups[2]
		if target, ok := urls[key]; ok {
			return "[" + label + "](" + target + ")"
		}
		return label
	})
}

// assetPlaceholder builds the link a converter leaves for the engine.
func assetPlaceholder(key string) string { return AssetKeyPrefix + key }

// safeLink returns raw when it is an absolute http(s) URL and an empty string
// otherwise, so a remote page cannot smuggle a javascript: or data: link into
// a doc body.
func safeLink(raw string) string {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return ""
	}
	return parsed.String()
}
