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
	// allowFiles lets a project-scoped answer cite a file the agent read from
	// the project's Git repository / local directory. The server cannot see
	// those files, so only the path shape is validated.
	allowFiles bool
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
			Path  string `json:"path"`
			Quote string `json:"quote"`
		}
		if err := json.Unmarshal(itemRaw, &item); err != nil {
			continue
		}
		if strings.EqualFold(strings.TrimSpace(item.Type), "file") {
			if !catalog.allowFiles {
				continue
			}
			rawPath := strings.TrimSpace(item.Path)
			if rawPath == "" {
				rawPath = strings.TrimSpace(item.ID)
			}
			path, ok := normalizeCitedFilePath(rawPath)
			if !ok {
				continue
			}
			key := "FILE:" + strings.ToUpper(path)
			if seenCitations[key] {
				continue
			}
			seenCitations[key] = true
			citations = append(citations, projectCitation{
				Type:  "file",
				ID:    path,
				Title: path,
				Quote: truncateRunes(strings.TrimSpace(item.Quote), maxFileCitationQuoteRunes),
			})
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

const (
	maxCitedFilePathRunes     = 300
	maxFileCitationQuoteRunes = 500
)

// normalizeCitedFilePath keeps file citations to a repository-relative path:
// backslashes become slashes, "./" prefixes and duplicate slashes collapse,
// and absolute paths, drive letters and parent traversal are rejected so the
// page never renders a host path the agent read locally.
func normalizeCitedFilePath(raw string) (string, bool) {
	path := strings.TrimSpace(strings.ReplaceAll(raw, "\\", "/"))
	if path == "" || strings.HasPrefix(path, "/") || strings.Contains(path, ":") {
		return "", false
	}
	segments := make([]string, 0, 8)
	for _, segment := range strings.Split(path, "/") {
		switch segment {
		case "", ".":
			continue
		case "..":
			return "", false
		}
		segments = append(segments, segment)
	}
	if len(segments) == 0 {
		return "", false
	}
	normalized := strings.Join(segments, "/")
	if utf8.RuneCountInString(normalized) > maxCitedFilePathRunes {
		return "", false
	}
	return normalized, true
}
