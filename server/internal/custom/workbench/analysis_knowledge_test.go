package workbench

import "testing"

func TestParseAnalysisExtrasKnowledgeSuggestions(t *testing.T) {
	raw := `{"reply":"发现与已确认规则矛盾的新规则。","knowledgeSuggestions":[` +
		`{"id":"BR-003","categoryKey":"business_rule","title":"超期 30 天禁用","content":"超期超过 30 天禁止申请","source":"素材：MAT-001","relatedRequirements":["REQ-0241"],"kind":"new","conflict":true,"conflictReason":"与已确认规则矛盾"},` +
		`{"id":"","title":"","content":""},` +
		`{"id":"OQ-002","categoryKey":"pending_questions","title":"退款时限？","content":"待确认","kind":"oq"}]}`
	extras := parseAnalysisExtras(raw, analysisFacts{}, "", promptTruncation{})
	if len(extras.KnowledgeSuggestions) != 2 {
		t.Fatalf("knowledge suggestions = %+v, want 2", extras.KnowledgeSuggestions)
	}
	first := extras.KnowledgeSuggestions[0]
	if first.ID != "BR-003" || first.CategoryKey != "business_rule" || first.Title != "超期 30 天禁用" || first.Kind != "new" || !first.Conflict || first.ConflictReason != "与已确认规则矛盾" {
		t.Fatalf("first knowledge suggestion = %+v", first)
	}
	if len(first.RelatedRequirements) != 1 || first.RelatedRequirements[0] != "REQ-0241" {
		t.Fatalf("related requirements = %v", first.RelatedRequirements)
	}
	if extras.KnowledgeSuggestions[1].ID != "OQ-002" || extras.KnowledgeSuggestions[1].Conflict {
		t.Fatalf("second knowledge suggestion = %+v", extras.KnowledgeSuggestions[1])
	}
}

func TestAnalysisPromptAsksForKnowledgeSuggestions(t *testing.T) {
	if !containsSubstring(analysisSystemPrompt, "knowledgeSuggestions") {
		t.Fatal("analysis system prompt does not ask for knowledgeSuggestions")
	}
}

func containsSubstring(haystack, needle string) bool {
	for i := 0; i+len(needle) <= len(haystack); i++ {
		if haystack[i:i+len(needle)] == needle {
			return true
		}
	}
	return false
}
