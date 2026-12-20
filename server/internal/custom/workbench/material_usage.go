package workbench

import (
	"regexp"
	"strings"
)

// materialExcerptRunes caps the server-selected excerpt attached to a
// material usage item. The excerpt is the retrieved chunk (or the leading
// text when retrieval had no match) so the page can expand a cited material
// even when the model supplied no verbatim quote.
const materialExcerptRunes = 500

// maxQuestionMaterials caps material scope on question answers (workshop and
// requirement analysis); the draft/gap intents keep their smaller cap.
const maxQuestionMaterials = 40

var citedMaterialIDPattern = regexp.MustCompile(`(?i)\bMAT-\d{3,}\b`)

// materialContextItem is one material available to a workbench answer. The
// status is the material's 处理状态; only 已处理 counts as confirmed. A
// pending material stays visible and citable, but is marked unconfirmed so it
// is never presented as an agreed basis.
type materialContextItem struct {
	ID        string `json:"id"`
	Title     string `json:"title"`
	Status    string `json:"status"`
	Confirmed bool   `json:"confirmed"`
	Source    string `json:"source,omitempty"`
	Excerpt   string `json:"excerpt,omitempty"`
}

// materialUsage is returned with project and analysis answers so the page can
// show which available materials were actually cited, which were not, and
// whether any context was cut by the server bounds.
type materialUsage struct {
	Available       []materialContextItem `json:"available"`
	Used            []string              `json:"used"`
	Unused          []string              `json:"unused"`
	Truncated       bool                  `json:"truncated"`
	TruncationNotes []string              `json:"truncationNotes,omitempty"`
}

func materialConfirmed(status string) bool {
	return strings.TrimSpace(status) == "已处理"
}

func materialStatusLabel(status string) string {
	if trimmed := strings.TrimSpace(status); trimmed != "" {
		return trimmed
	}
	return "待处理"
}

// normalizeMaterialUsageIDs keeps only ids present in available, preserving
// the available order and dropping duplicates.
func normalizeMaterialUsageIDs(usedIDs []string, available []materialContextItem) []string {
	usedSet := make(map[string]bool, len(usedIDs))
	for _, raw := range usedIDs {
		if id := strings.ToUpper(strings.TrimSpace(raw)); id != "" {
			usedSet[id] = true
		}
	}
	used := make([]string, 0, len(usedSet))
	seen := make(map[string]bool, len(usedSet))
	for _, item := range available {
		key := strings.ToUpper(strings.TrimSpace(item.ID))
		if key == "" || !usedSet[key] || seen[key] {
			continue
		}
		seen[key] = true
		used = append(used, item.ID)
	}
	return used
}

func buildMaterialUsage(
	available []materialContextItem,
	usedIDs []string,
	truncated bool,
	notes []string,
) materialUsage {
	if available == nil {
		available = []materialContextItem{}
	}
	used := normalizeMaterialUsageIDs(usedIDs, available)
	usedSet := make(map[string]bool, len(used))
	for _, id := range used {
		usedSet[strings.ToUpper(id)] = true
	}
	unused := make([]string, 0, len(available))
	for _, item := range available {
		if !usedSet[strings.ToUpper(strings.TrimSpace(item.ID))] {
			unused = append(unused, item.ID)
		}
	}
	cleanNotes := make([]string, 0, len(notes))
	for _, note := range notes {
		if trimmed := strings.TrimSpace(note); trimmed != "" {
			cleanNotes = append(cleanNotes, trimmed)
		}
	}
	return materialUsage{
		Available:       available,
		Used:            used,
		Unused:          unused,
		Truncated:       truncated || len(cleanNotes) > 0,
		TruncationNotes: cleanNotes,
	}
}

func materialCitationIDs(citations []projectCitation) []string {
	ids := make([]string, 0, len(citations))
	for _, citation := range citations {
		if citation.Type == "material" && strings.TrimSpace(citation.ID) != "" {
			ids = append(ids, citation.ID)
		}
	}
	return ids
}

// materialIDsReferencedInText finds material IDs from the available set that
// the model mentioned in its output.
func materialIDsReferencedInText(texts []string, available []materialContextItem) []string {
	if len(available) == 0 {
		return nil
	}
	textSet := map[string]bool{}
	for _, text := range texts {
		for _, match := range citedMaterialIDPattern.FindAllString(text, -1) {
			textSet[strings.ToUpper(strings.TrimSpace(match))] = true
		}
	}
	if len(textSet) == 0 {
		return nil
	}
	used := make([]string, 0, len(textSet))
	for _, item := range available {
		if textSet[strings.ToUpper(strings.TrimSpace(item.ID))] {
			used = append(used, item.ID)
		}
	}
	return used
}
