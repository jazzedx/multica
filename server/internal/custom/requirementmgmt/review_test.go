package requirementmgmt

import (
	"reflect"
	"testing"
)

func TestParseUpstreamRevisionRefs(t *testing.T) {
	content := "- 项目：项目一\n- 上游 revision：PRD doc-prd@3；UED doc-ued@2\n"
	got := ParseUpstreamRevisionRefs(content)
	want := []UpstreamRevisionRef{
		{Label: "PRD", Kind: "prd", DocID: "doc-prd", Revision: 3},
		{Label: "UED", Kind: "ued", DocID: "doc-ued", Revision: 2},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("ParseUpstreamRevisionRefs = %+v, want %+v", got, want)
	}

	knowledge := ParseUpstreamRevisionRefs("- 上游 revision：知识 doc-br@2；知识 doc-oq@1")
	if len(knowledge) != 2 || knowledge[0].Kind != "knowledge" || knowledge[0].DocID != "doc-br" || knowledge[0].Revision != 2 {
		t.Fatalf("knowledge refs = %+v", knowledge)
	}
	if refs := ParseUpstreamRevisionRefs("- 项目：没有上游"); len(refs) != 0 {
		t.Fatalf("missing header refs = %+v, want none", refs)
	}
}

func TestUpstreamStaleProblems(t *testing.T) {
	prdContent := "- 上游 revision：知识 doc-br@1；知识 doc-oq@2"
	currentRevisions := map[string]int64{"doc-br": 2, "doc-oq": 2}
	got := UpstreamStaleProblems("prd", prdContent, nil, currentRevisions)
	want := []string{"PRD 需复核（依据已变更）：上游 知识文档 doc-br revision 1→2"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("PRD stale = %v, want %v", got, want)
	}

	contractContent := "- 上游 revision：PRD doc-prd@2；UED doc-ued@1"
	docIDs := map[string]string{"prd": "doc-prd", "ued": "doc-ued", "contract": "doc-contract"}
	revisions := map[string]int64{"doc-prd": 3, "doc-ued": 2, "doc-contract": 1}
	got = UpstreamStaleProblems("contract", contractContent, docIDs, revisions)
	want = []string{
		"契约与决策 需复核（依据已变更）：上游 PRD doc-prd revision 2→3",
		"契约与决策 需复核（依据已变更）：上游 UED doc-ued revision 1→2",
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("contract stale = %v, want %v", got, want)
	}

	// An upstream doc id replacement is stale even when revisions are unknown.
	replaced := UpstreamStaleProblems(
		"ued",
		"- 上游 revision：PRD old-prd@2",
		map[string]string{"prd": "doc-prd"},
		map[string]int64{"old-prd": 2, "doc-prd": 2},
	)
	if len(replaced) != 1 || replaced[0] != "UED 需复核（依据已变更）：上游 PRD 文档已从 old-prd 变更为 doc-prd" {
		t.Fatalf("replaced upstream = %v", replaced)
	}
}

func TestKnowledgeRevisionStaleProblems(t *testing.T) {
	revised := map[string]string{
		"BR-001": "知识条目 BR-001 已修订（doc-br revision 3）",
	}
	legacy := "- 来源知识条目：BR-001、OQ-001"
	got := KnowledgeRevisionStaleProblems("prd", legacy, revised)
	want := []string{"PRD 需复核（依据已变更）：知识条目 BR-001 已修订（doc-br revision 3）"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("legacy knowledge stale = %v, want %v", got, want)
	}

	// Once the PRD records explicit knowledge doc revisions, that header
	// governs so a re-reviewed draft is not blocked by the same change again.
	explicit := "- 来源知识条目：BR-001\n- 上游 revision：知识 doc-br@2"
	if got := KnowledgeRevisionStaleProblems("prd", explicit, revised); len(got) != 0 {
		t.Fatalf("explicit knowledge upstream stale = %v, want none", got)
	}
}
