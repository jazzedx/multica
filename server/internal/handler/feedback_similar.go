package handler

import (
	"net/http"
	"slices"
	"strings"
	"unicode"

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type feedbackMatch struct {
	DisplayID string `json:"display_id"`
	Title     string `json:"title"`
	Status    string `json:"status"`
	TypeKey   string `json:"type_key"`
	score     int
}

func feedbackWords(text string) []rune {
	return []rune(strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsNumber(r) {
			return unicode.ToLower(r)
		}
		return -1
	}, text))
}

// Character pairs work for titles without word separators. Use sets so a
// repeated character cannot push a weak match past the threshold.
func feedbackPairs(words []rune) map[[2]rune]bool {
	pairs := make(map[[2]rune]bool, len(words))
	for i := 1; i < len(words); i++ {
		pairs[[2]rune{words[i-1], words[i]}] = true
	}
	return pairs
}

func rankFeedbackTitles(query, scene string, rows []db.ListFeedbackTitlesRow) []feedbackMatch {
	best := make([]feedbackMatch, 0, 4)
	words := feedbackWords(query)
	if len(words) < 2 || len(words) > 500 {
		return best
	}
	pairs := feedbackPairs(words)
	for _, row := range rows {
		title := feedbackWords(row.Title)
		score := 0
		if slices.Equal(title, words) {
			score = 100
		} else {
			other := feedbackPairs(title)
			common := 0
			for pair := range other {
				if pairs[pair] {
					common++
				}
			}
			if common < 2 {
				continue
			}
			score = 200 * common / (len(pairs) + len(other))
			if len(words) >= 4 && strings.Contains(string(title), string(words)) {
				score = max(score, 75)
			}
			if score < 45 {
				continue
			}
			score = min(score, 84)
		}
		if scene != "" && row.SceneKey == scene {
			score += 8
		}
		if row.Status != "closed" && row.Status != "declined" {
			score += 4
		}
		match := feedbackMatch{DisplayID: experienceFeedbackDisplayID(row.TypeKey, row.Number), Title: row.Title, Status: row.Status, TypeKey: row.CurrentTypeKey, score: score}
		pos := 0
		for pos < len(best) && best[pos].score >= score {
			pos++
		}
		if pos < 3 {
			best = slices.Insert(best, pos, match)
			best = best[:min(len(best), 3)]
		}
	}
	return best
}

func (h *Handler) similarFeedback(w http.ResponseWriter, r *http.Request, acc experienceFeedbackAccess, title, scene string) {
	var visibleWorkspaceID, visibleUserID pgtype.UUID
	if !acc.readsWholeHub() {
		visibleWorkspaceID = acc.requestWS
		visibleUserID = parseUUID(acc.viewerID)
	}
	rows, err := h.Queries.ListFeedbackTitles(r.Context(), db.ListFeedbackTitlesParams{
		WorkspaceID:        acc.storageWS,
		VisibleWorkspaceID: visibleWorkspaceID,
		VisibleUserID:      visibleUserID,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to check similar feedback")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"matches": rankFeedbackTitles(title, scene, rows)})
}
