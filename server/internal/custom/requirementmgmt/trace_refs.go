package requirementmgmt

import (
	"regexp"
	"strings"
)

// TraceRef is one normalized material / knowledge reference extracted from a
// 来源追溯 list item. ID is the canonical identifier (uppercase, paragraph
// anchor stripped for materials); Label keeps the original item text for gap
// diagnostics; DocID is the doc UUID carried by a mention link, when present.
type TraceRef struct {
	ID    string
	Label string
	DocID string
}

// Reference kinds parsed from 来源追溯 list items.
const (
	traceRefKindMaterial  = "material"
	traceRefKindKnowledge = "knowledge"
)

var (
	traceMentionPattern         = regexp.MustCompile(`\[([^\]]*)\]\(mention://doc/([^)\s]+)\)`)
	traceMaterialRefPattern     = regexp.MustCompile(`(?i)\bMAT-\d{3,}(?:#p-\d{2,})?\b`)
	traceKnowledgeRefPattern    = regexp.MustCompile(`(?i)\b(?:BP|BR|TM|RL|PN|OQ)-\d{3,}\b`)
	traceCanonicalMaterialIDPat = regexp.MustCompile(`(?i)^MAT-\d{3,}$`)
)

// ParseTraceRefs splits a 来源追溯 list item by 、,， and extracts one
// canonical reference per item, preserving order and dropping duplicates.
// Items without a recognizable MAT-/knowledge ID fall back to the original
// text as ID while still carrying any mention docId.
func ParseTraceRefs(value string) []TraceRef {
	return parseTraceRefsFor(value, "")
}

func parseTraceRefsFor(value, kind string) []TraceRef {
	parts := strings.FieldsFunc(value, func(r rune) bool {
		return r == '、' || r == ',' || r == '，'
	})
	refs := make([]TraceRef, 0, len(parts))
	seen := map[string]bool{}
	for _, part := range parts {
		label := strings.TrimSpace(part)
		if label == "" {
			continue
		}
		docID := ""
		if mention := traceMentionPattern.FindStringSubmatch(label); mention != nil {
			docID = strings.TrimSpace(mention[2])
		}
		id := canonicalTraceRefID(label, kind)
		if id == "" {
			id = label
		}
		key := strings.ToUpper(label)
		if seen[key] {
			continue
		}
		seen[key] = true
		refs = append(refs, TraceRef{ID: id, Label: label, DocID: docID})
	}
	return refs
}

func canonicalTraceRefID(label, kind string) string {
	if kind != traceRefKindKnowledge {
		if match := traceMaterialRefPattern.FindString(label); match != "" {
			upper := strings.ToUpper(match)
			if idx := strings.Index(upper, "#P-"); idx >= 0 {
				upper = upper[:idx]
			}
			return upper
		}
	}
	if kind != traceRefKindMaterial {
		if match := traceKnowledgeRefPattern.FindString(label); match != "" {
			return strings.ToUpper(match)
		}
	}
	return ""
}

// CanonicalTraceMaterialID reports whether id is already a normalized MAT-NNN
// identifier (no legacy free text).
func CanonicalTraceMaterialID(id string) bool {
	return traceCanonicalMaterialIDPat.MatchString(strings.TrimSpace(id))
}
