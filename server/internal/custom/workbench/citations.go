package workbench

import (
	"encoding/json"
	"strings"
	"unicode/utf8"
)

// citationCatalog is the server-side projection a model reply's citations are
// validated against: canonical type/id/title plus each material's searchable
// body for exact-quote extraction.
type citationCatalog struct {
	index  map[string]projectCitation
	bodies map[string]string
}

func newCitationCatalog() citationCatalog {
	return citationCatalog{
		index:  map[string]projectCitation{},
		bodies: map[string]string{},
	}
}

func (c citationCatalog) add(citation projectCitation) {
	id := strings.TrimSpace(citation.ID)
	if id == "" {
		return
	}
	title := strings.TrimSpace(citation.Title)
	if title == "" {
		title = id
	}
	citation.ID = id
	citation.Title = title
	c.index[strings.ToUpper(id)] = citation
}

func (c citationCatalog) addMaterial(id, title, body string) {
	c.add(projectCitation{Type: "material", ID: id, Title: title})
	if key := strings.ToUpper(strings.TrimSpace(id)); key != "" {
		c.bodies[key] = body
	}
}

// parseCitations validates, canonicalizes, dedupes and caps model citations.
// Quotes are only kept when they are an exact substring of the cited
// material's searchable text, with rune offsets into that text.
func parseCitations(rawItems []json.RawMessage, catalog citationCatalog) []projectCitation {
	citations := make([]projectCitation, 0)
	seenCitations := map[string]bool{}
	for _, itemRaw := range rawItems {
		if len(citations) >= maxProjectCitations {
			break
		}
		var item struct {
			Type  string `json:"type"`
			ID    string `json:"id"`
			Quote string `json:"quote"`
		}
		if err := json.Unmarshal(itemRaw, &item); err != nil {
			continue
		}
		canonical, ok := catalog.index[strings.ToUpper(strings.TrimSpace(item.ID))]
		if !ok {
			continue
		}
		key := strings.ToUpper(canonical.ID)
		if seenCitations[key] {
			continue
		}
		seenCitations[key] = true
		if quote := strings.TrimSpace(item.Quote); quote != "" && canonical.Type == "material" {
			if body, exists := catalog.bodies[key]; exists {
				if offset := strings.Index(body, quote); offset >= 0 {
					exact := body[offset : offset+len(quote)]
					canonical.Quote = exact
					canonical.Start = utf8.RuneCountInString(body[:offset])
					canonical.End = canonical.Start + utf8.RuneCountInString(exact)
				}
			}
		}
		citations = append(citations, canonical)
	}
	return citations
}
