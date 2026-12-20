package workbench

import (
	"math"
	"regexp"
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Project-scoped retrieval for the research assistant. Multica's doc search
// matches whole phrases (LIKE) across the whole workspace, which neither
// scopes to one project nor handles a natural-language question well. Here we
// chunk the parsed project materials and knowledge entries, score them with
// CJK bigrams plus ASCII/ID terms, and pass only the top chunks to the model.
// The knowledge-base documents remain the only source of truth.

const (
	retrievalChunkRunes          = 500
	retrievalChunkOverlap        = 60
	maxRetrievedKnowledgeChunks  = 6
	maxRetrievedMaterialChunks   = 5
	maxKnowledgeChunksPerEntry   = 2
	maxMaterialChunksPerMaterial = 3
	maxKnowledgeContextRunes     = 4500
	maxMaterialContextRunes      = 4500
	indexMaxMaterials            = 40
	indexMaxKnowledge            = 60
	indexMaxRunes                = 2400
)

var (
	explicitKnowledgeIDPattern = regexp.MustCompile(`(?i)\b(?:MAT|BP|BR|TM|RL|PN|OQ)-\d{3,}\b`)

	// Question scaffolding that carries no retrieval signal. Replacing it with
	// a space splits the remaining Han text so bigrams come from content words.
	hanQuestionReplacer = strings.NewReplacer(
		"请问一下", " ", "请问", " ", "一下", " ",
		"是什么", " ", "是多久", " ", "怎么样", " ", "怎么办", " ",
		"什么", " ", "怎么", " ", "如何", " ", "为什么", " ", "为何", " ",
		"有哪些", " ", "哪个", " ", "哪些", " ", "哪里", " ",
		"是否", " ", "能否", " ", "可以", " ", "有没有", " ",
		"多少", " ", "多久", " ", "这个", " ", "那个", " ", "这些", " ", "那些", " ",
		"我们", " ", "你们", " ", "他们", " ", "其中", " ",
		"关于", " ", "对于", " ", "以及", " ", "出自", " ", "分别", " ", "具体", " ",
	)

	hanStopChars = func() map[rune]bool {
		set := map[rune]bool{}
		for _, r := range "的了是在和与或及就都也很吗呢啊吧么什怎如何为哪否能可请下这那们你他它其中之对关以等出份些有没多多久个我您帮想要会把被让给从到向于" {
			set[r] = true
		}
		return set
	}()

	asciiQueryStopwords = map[string]bool{
		"the": true, "is": true, "are": true, "was": true, "were": true,
		"a": true, "an": true, "of": true, "to": true, "in": true, "on": true,
		"for": true, "and": true, "or": true, "with": true, "about": true,
		"what": true, "how": true, "why": true, "which": true, "who": true,
		"can": true, "could": true, "would": true, "should": true,
		"please": true, "me": true, "my": true, "we": true, "it": true,
	}
)

type queryToken struct {
	text   string
	weight float64
}

type retrievedChunk struct {
	ID         string
	Title      string
	Meta       string
	Status     string
	Text       string
	ChunkIndex int
	ChunkTotal int
	score      float64
}

type projectRetrieval struct {
	Materials []retrievedChunk
	Knowledge []retrievedChunk
	Truncated bool
}

// retrieveProjectContext selects the most relevant material and knowledge
// chunks for one question. Ranking is lexical and deterministic; an empty
// result is valid and lets the prompt say that the knowledge base cannot
// answer instead of dumping the whole project.
func retrieveProjectContext(f projectFacts, question string) projectRetrieval {
	tokens := tokenizeQuery(question)
	if len(tokens) == 0 {
		return projectRetrieval{}
	}
	questionLower := strings.ToLower(question)

	knowledgeDocs := make([]retrievedChunk, 0)
	for _, entry := range f.Knowledge {
		chunks := chunkText(entry.Body, retrievalChunkRunes, retrievalChunkOverlap)
		if len(chunks) == 0 {
			chunks = []string{""}
		}
		metaParts := []string{}
		if strings.TrimSpace(entry.Category) != "" {
			metaParts = append(metaParts, "类型："+strings.TrimSpace(entry.Category))
		}
		if strings.TrimSpace(entry.Source) != "" {
			metaParts = append(metaParts, "来源："+strings.TrimSpace(entry.Source))
		}
		if len(entry.Related) > 0 {
			metaParts = append(metaParts, "关联需求："+strings.Join(entry.Related, "、"))
		}
		meta := strings.Join(metaParts, "；")
		status := projectStatusLabel(entry.Status, "待确认")
		tags := strings.ToLower(strings.Join([]string{
			entry.ID, entry.Title, entry.Category, status, entry.Source,
			strings.Join(entry.Related, " "), "知识条目",
		}, " "))
		metaScore := 0.0
		var fallback *retrievedChunk
		matched := make([]retrievedChunk, 0, len(chunks))
		for index, text := range chunks {
			chunk := retrievedChunk{
				ID:         entry.ID,
				Title:      entry.Title,
				Meta:       meta,
				Status:     status,
				Text:       text,
				ChunkIndex: index + 1,
				ChunkTotal: len(chunks),
			}
			if index == 0 {
				metaScore = scoreChunkMeta(chunk, tags, tokens, questionLower)
			}
			normalizer := math.Sqrt(1 + float64(utf8.RuneCountInString(text))/400)
			if textScore := scoreChunkText(strings.ToLower(text), tokens); textScore > 0 {
				chunk.score = (textScore + metaScore) / normalizer
				matched = append(matched, chunk)
				continue
			}
			if fallback == nil && metaScore > 0 {
				candidate := chunk
				candidate.score = metaScore / normalizer
				fallback = &candidate
			}
		}
		if len(matched) > 0 {
			knowledgeDocs = append(knowledgeDocs, matched...)
		} else if fallback != nil {
			knowledgeDocs = append(knowledgeDocs, *fallback)
		}
	}

	materialDocs := make([]retrievedChunk, 0)
	for _, material := range f.Materials {
		chunks := chunkText(material.Body, retrievalChunkRunes, retrievalChunkOverlap)
		if len(chunks) == 0 {
			// A material without searchable text only appears in the index;
			// there is no body to cite as evidence.
			continue
		}
		status := projectStatusLabel(material.Status, "待处理")
		tags := strings.ToLower(strings.Join([]string{
			material.ID, material.Title, material.Meta, status,
			strings.Join(material.Related, " "), "原始素材",
		}, " "))
		metaScore := 0.0
		var fallback *retrievedChunk
		matched := make([]retrievedChunk, 0, len(chunks))
		for index, text := range chunks {
			chunk := retrievedChunk{
				ID:         material.ID,
				Title:      material.Title,
				Meta:       material.Meta,
				Status:     status,
				Text:       text,
				ChunkIndex: index + 1,
				ChunkTotal: len(chunks),
			}
			if index == 0 {
				metaScore = scoreChunkMeta(chunk, tags, tokens, questionLower)
			}
			normalizer := math.Sqrt(1 + float64(utf8.RuneCountInString(text))/400)
			if textScore := scoreChunkText(strings.ToLower(text), tokens); textScore > 0 {
				chunk.score = (textScore + metaScore) / normalizer
				matched = append(matched, chunk)
				continue
			}
			if fallback == nil && metaScore > 0 {
				candidate := chunk
				candidate.score = metaScore / normalizer
				fallback = &candidate
			}
		}
		if len(matched) > 0 {
			materialDocs = append(materialDocs, matched...)
		} else if fallback != nil {
			materialDocs = append(materialDocs, *fallback)
		}
	}

	knowledge, knowledgeTruncated := selectChunks(knowledgeDocs, maxRetrievedKnowledgeChunks, maxKnowledgeChunksPerEntry, maxKnowledgeContextRunes)
	materials, materialTruncated := selectChunks(materialDocs, maxRetrievedMaterialChunks, maxMaterialChunksPerMaterial, maxMaterialContextRunes)
	return projectRetrieval{
		Knowledge: knowledge,
		Materials: materials,
		Truncated: knowledgeTruncated || materialTruncated,
	}
}

func selectChunks(candidates []retrievedChunk, maxChunks, maxPerParent, maxRunes int) ([]retrievedChunk, bool) {
	sort.SliceStable(candidates, func(i, j int) bool {
		if candidates[i].score != candidates[j].score {
			return candidates[i].score > candidates[j].score
		}
		if candidates[i].ID != candidates[j].ID {
			return candidates[i].ID < candidates[j].ID
		}
		return candidates[i].ChunkIndex < candidates[j].ChunkIndex
	})
	selected := make([]retrievedChunk, 0, maxChunks)
	perParent := map[string]int{}
	totalRunes := 0
	truncated := false
	for _, candidate := range candidates {
		if len(selected) >= maxChunks {
			truncated = true
			break
		}
		if perParent[candidate.ID] >= maxPerParent {
			truncated = true
			continue
		}
		cost := utf8.RuneCountInString(candidate.Text)
		if totalRunes+cost > maxRunes && len(selected) > 0 {
			truncated = true
			break
		}
		selected = append(selected, candidate)
		perParent[candidate.ID]++
		totalRunes += cost
	}
	return selected, truncated
}

// scoreChunkText scores only the chunk body, so a long entry's unrelated
// chunks are not selected just because its title matched.
func scoreChunkText(textLower string, tokens []queryToken) float64 {
	score := 0.0
	for _, token := range tokens {
		hits := strings.Count(textLower, token.text)
		if hits > 3 {
			hits = 3
		}
		score += token.weight * float64(hits)
	}
	return score
}

// scoreChunkMeta scores entry/material metadata (id, title, tags, status).
// It is computed once per parent; callers only use it as a fallback chunk when
// no chunk body matched, and as a ranking boost otherwise.
func scoreChunkMeta(chunk retrievedChunk, tags string, tokens []queryToken, questionLower string) float64 {
	titleLower := strings.ToLower(chunk.Title)
	metaHaystack := titleLower + "\n" + tags

	score := 0.0
	for _, token := range tokens {
		hits := strings.Count(metaHaystack, token.text)
		if hits > 2 {
			hits = 2
		}
		score += token.weight * 2 * float64(hits)
	}
	if score == 0 {
		return 0
	}
	if idLower := strings.ToLower(chunk.ID); idLower != "" && strings.Contains(questionLower, idLower) {
		score += 12
	}
	if utf8.RuneCountInString(chunk.Title) >= 2 && strings.Contains(questionLower, titleLower) {
		score += 8
	}
	return score
}

func tokenizeQuery(question string) []queryToken {
	question = strings.TrimSpace(question)
	if question == "" {
		return nil
	}
	weights := map[string]float64{}
	add := func(token string, weight float64) {
		token = strings.TrimSpace(token)
		if token == "" {
			return
		}
		if current, ok := weights[token]; !ok || weight > current {
			weights[token] = weight
		}
	}

	for _, id := range explicitKnowledgeIDPattern.FindAllString(strings.ToUpper(question), -1) {
		add(strings.ToLower(id), 10)
	}

	var ascii strings.Builder
	var han []rune
	flushASCII := func() {
		if ascii.Len() == 0 {
			return
		}
		token := ascii.String()
		ascii.Reset()
		if len([]rune(token)) < 2 || asciiQueryStopwords[token] {
			return
		}
		add(token, 2)
	}
	flushHan := func() {
		if len(han) == 0 {
			return
		}
		raw := string(han)
		han = han[:0]
		cleaned := hanQuestionReplacer.Replace(raw)
		for _, segment := range strings.Fields(cleaned) {
			runes := []rune(segment)
			if len(runes) == 1 {
				if !hanStopChars[runes[0]] {
					add(segment, 1)
				}
				continue
			}
			if len(runes) <= 4 {
				add(segment, 1.5)
			}
			for i := 0; i+1 < len(runes); i++ {
				if hanStopChars[runes[i]] && hanStopChars[runes[i+1]] {
					continue
				}
				add(string(runes[i:i+2]), 1)
			}
		}
	}

	for _, r := range strings.ToLower(question) {
		switch {
		case isHanRune(r):
			flushASCII()
			han = append(han, r)
		case unicode.IsLetter(r) || unicode.IsDigit(r):
			flushHan()
			ascii.WriteRune(r)
		default:
			flushASCII()
			flushHan()
		}
	}
	flushASCII()
	flushHan()

	tokens := make([]queryToken, 0, len(weights))
	for text, weight := range weights {
		tokens = append(tokens, queryToken{text: text, weight: weight})
	}
	sort.Slice(tokens, func(i, j int) bool { return tokens[i].text < tokens[j].text })
	return tokens
}

func isHanRune(r rune) bool {
	return unicode.Is(unicode.Han, r)
}

// chunkText splits long prose into overlapping chunks at paragraph/sentence
// boundaries. The overlap keeps a fact that straddles a boundary retrievable
// from either side.
func chunkText(text string, maxRunes, overlap int) []string {
	text = strings.TrimSpace(text)
	if text == "" {
		return nil
	}
	if maxRunes <= 0 || utf8.RuneCountInString(text) <= maxRunes {
		return []string{text}
	}
	if overlap < 0 || overlap >= maxRunes {
		overlap = 0
	}
	runes := []rune(text)
	chunks := make([]string, 0, len(runes)/maxRunes+1)
	start := 0
	for start < len(runes) {
		end := start + maxRunes
		if end >= len(runes) {
			end = len(runes)
		} else {
			// Prefer a boundary in the last 40% of the window so chunks do not
			// split a sentence mid-way.
			for i := end - 1; i > start+maxRunes*6/10 && i > start; i-- {
				if isChunkBoundary(runes[i]) {
					end = i + 1
					break
				}
			}
		}
		if piece := strings.TrimSpace(string(runes[start:end])); piece != "" {
			chunks = append(chunks, piece)
		}
		if end >= len(runes) {
			break
		}
		next := end - overlap
		if next <= start {
			next = end
		}
		start = next
	}
	return chunks
}

func isChunkBoundary(r rune) bool {
	switch r {
	case '\n', '。', '；', ';', '.', '！', '？', '!', '?':
		return true
	default:
		return false
	}
}
