package workbench

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func sampleProjectFacts() projectFacts {
	return projectFacts{
		ProjectTitle: "智能客服项目",
		Zone:         "research.knowledge",
		Materials: []projectFact{
			{
				ID:     "MAT-001",
				Title:  "客户访谈纪要",
				Meta:   "访谈纪要；来源：客户访谈；采集时间：2026-12-01；处理状态：已处理",
				Body:   "客户希望微信渠道也能查询订单。",
				Status: "已处理",
				Source: "客户访谈",
			},
		},
		Knowledge: []projectFact{
			{
				ID:       "BR-001",
				Title:    "退款时限",
				Body:     "签收后 7 天内可退款。",
				Status:   "已确认",
				Source:   "MAT-001",
				Category: "业务规则",
			},
			{
				ID:       "OQ-001",
				Title:    "发票规则",
				Body:     "是否支持电子发票待确认。",
				Status:   "待确认",
				Source:   "MAT-001",
				Category: "待确认问题",
			},
		},
	}
}

func TestRetrieveProjectContextFindsKnowledgeBeyondOldTruncation(t *testing.T) {
	facts := projectFacts{
		ProjectTitle: "智能客服项目",
		Knowledge: []projectFact{{
			ID:       "BR-002",
			Title:    "退款条件",
			Body:     "开头填充标记。" + strings.Repeat("背景描述内容。", 1200) + "退款时限：签收后 7 天内可退款。",
			Status:   "已确认",
			Source:   "MAT-001",
			Category: "业务规则",
		}},
	}

	retrieval := retrieveProjectContext(facts, "退款时限是多久？")
	if len(retrieval.Knowledge) == 0 {
		t.Fatal("retrieval returned no knowledge chunk for a matching question")
	}
	found := false
	for _, chunk := range retrieval.Knowledge {
		if strings.Contains(chunk.Text, "签收后 7 天内可退款。") {
			found = true
		}
		if runes := utf8.RuneCountInString(chunk.Text); runes > retrievalChunkRunes {
			t.Fatalf("chunk has %d runes, want at most %d", runes, retrievalChunkRunes)
		}
	}
	if !found {
		t.Fatalf("retrieval = %+v, want the chunk carrying the buried fact", retrieval.Knowledge)
	}

	prompt := facts.prompt("退款时限是多久？")
	if !strings.Contains(prompt, "签收后 7 天内可退款。") {
		t.Fatalf("prompt lost the buried fact:\n%s", prompt)
	}
	if strings.Contains(prompt, "开头填充标记。") {
		t.Fatalf("prompt included the unrelated start of the entry:\n%s", prompt)
	}
	if runes := utf8.RuneCountInString(prompt); runes > 5000 {
		t.Fatalf("prompt has %d runes, want a bounded retrieved context", runes)
	}
}

func TestRetrieveProjectContextMatchesNaturalLanguageQuestion(t *testing.T) {
	facts := sampleProjectFacts()
	retrieval := retrieveProjectContext(facts, "客户想通过微信查订单，有相关资料吗？")
	if len(retrieval.Materials) == 0 {
		t.Fatal("materials retrieval returned nothing for a natural-language question")
	}
	if retrieval.Materials[0].ID != "MAT-001" {
		t.Fatalf("top material = %s, want MAT-001", retrieval.Materials[0].ID)
	}
	prompt := facts.prompt("客户想通过微信查订单，有相关资料吗？")
	if !strings.Contains(prompt, "客户希望微信渠道也能查询订单。") {
		t.Fatalf("prompt does not carry the retrieved material chunk:\n%s", prompt)
	}
}

func TestRetrieveProjectContextPrefersExplicitIDMention(t *testing.T) {
	facts := sampleProjectFacts()
	facts.Knowledge = append(facts.Knowledge, projectFact{
		ID:       "BR-003",
		Title:    "发票开具说明",
		Body:     "发票规则：按月汇总开具电子发票。",
		Status:   "已确认",
		Source:   "MAT-001",
		Category: "业务规则",
	})
	retrieval := retrieveProjectContext(facts, "OQ-001 是什么？")
	if len(retrieval.Knowledge) == 0 {
		t.Fatal("retrieval returned no knowledge chunk for an explicit id question")
	}
	if retrieval.Knowledge[0].ID != "OQ-001" {
		t.Fatalf("top knowledge = %s, want the explicitly mentioned OQ-001", retrieval.Knowledge[0].ID)
	}
	prompt := facts.prompt("OQ-001 是什么？")
	if !strings.Contains(prompt, "OQ-001") || !strings.Contains(prompt, "待确认") {
		t.Fatalf("prompt does not carry the unconfirmed entry status:\n%s", prompt)
	}
}

func TestRetrieveProjectContextReturnsEmptyWhenQuestionDoesNotMatch(t *testing.T) {
	facts := sampleProjectFacts()
	retrieval := retrieveProjectContext(facts, "量子色动力学怎么解释？")
	if len(retrieval.Knowledge) != 0 || len(retrieval.Materials) != 0 {
		t.Fatalf("retrieval = %+v, want no chunks for an unrelated question", retrieval)
	}
	prompt := facts.prompt("量子色动力学怎么解释？")
	for _, want := range []string{
		"未检索到与本次提问相关的知识条目。",
		"未检索到与本次提问相关的素材片段。",
		"BR-001",
		"OQ-001",
		"MAT-001",
		"量子色动力学怎么解释？",
	} {
		if !strings.Contains(prompt, want) {
			t.Fatalf("prompt does not carry %q:\n%s", want, prompt)
		}
	}
	for _, unwanted := range []string{
		"签收后 7 天内可退款。",
		"客户希望微信渠道也能查询订单。",
	} {
		if strings.Contains(prompt, unwanted) {
			t.Fatalf("prompt dumped unrelated body %q:\n%s", unwanted, prompt)
		}
	}
}

func TestRetrieveProjectContextSkipsMaterialWithoutText(t *testing.T) {
	facts := projectFacts{
		ProjectTitle: "智能客服项目",
		Materials: []projectFact{{
			ID:     "MAT-003",
			Title:  "微信订单会议录音",
			Meta:   "会议录音；来源：会议；采集时间：2026-12-03；处理状态：待处理",
			Body:   "   ",
			Status: "待处理",
		}},
	}
	retrieval := retrieveProjectContext(facts, "微信订单怎么处理？")
	if len(retrieval.Materials) != 0 {
		t.Fatalf("retrieval = %+v, want no material chunk without searchable text", retrieval.Materials)
	}
	prompt := facts.prompt("微信订单怎么处理？")
	if !strings.Contains(prompt, "MAT-003") {
		t.Fatalf("material index lost MAT-003:\n%s", prompt)
	}
	if !strings.Contains(prompt, "未检索到与本次提问相关的素材片段。") {
		t.Fatalf("prompt should state that no material text was retrieved:\n%s", prompt)
	}
}

func TestChunkTextSplitsAtBoundariesWithOverlap(t *testing.T) {
	text := strings.Repeat("一二三四五六七八九十。", 8)
	chunks := chunkText(text, 50, 10)
	if len(chunks) != 3 {
		t.Fatalf("chunks = %d, want 3", len(chunks))
	}
	for index, chunk := range chunks {
		if runes := utf8.RuneCountInString(chunk); runes > 50 {
			t.Fatalf("chunk %d has %d runes, want at most 50", index, runes)
		}
		if index < len(chunks)-1 && !strings.HasSuffix(chunk, "。") {
			t.Fatalf("chunk %d does not end at a sentence boundary: %q", index, chunk)
		}
	}
	first := []rune(chunks[0])
	second := []rune(chunks[1])
	if string(first[len(first)-10:]) != string(second[:10]) {
		t.Fatalf("chunk overlap mismatch: %q vs %q", string(first[len(first)-10:]), string(second[:10]))
	}
	if got := chunkText("  短文本  ", 500, 60); len(got) != 1 || got[0] != "短文本" {
		t.Fatalf("short text chunks = %v, want [短文本]", got)
	}
	if got := chunkText("   ", 500, 60); len(got) != 0 {
		t.Fatalf("blank text chunks = %v, want none", got)
	}
}

func TestTokenizeQueryExtractsIDsAndChineseBigrams(t *testing.T) {
	tokens := map[string]float64{}
	for _, token := range tokenizeQuery("BR-001 退款时限是多久？") {
		tokens[token.text] = token.weight
	}
	for _, want := range []string{"br-001", "退款时限", "退款", "款时", "时限"} {
		if _, ok := tokens[want]; !ok {
			t.Fatalf("tokens = %v, want %q", tokens, want)
		}
	}
	if tokens["br-001"] <= tokens["退款时限"] || tokens["退款时限"] < tokens["退款"] {
		t.Fatalf("token weights = %v, want id boost and phrase bonus", tokens)
	}
	if got := tokenizeQuery("   "); len(got) != 0 {
		t.Fatalf("blank question tokens = %v, want none", got)
	}
}
