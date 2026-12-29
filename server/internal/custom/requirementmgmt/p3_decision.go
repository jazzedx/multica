package requirementmgmt

import (
	"fmt"
	"hash/fnv"
	"regexp"
	"sort"
	"strings"
)

// MULT-276: gate precheck confirm items carry real questions + options, and a
// human's choice is persisted as a `/note` timeline marker. The timeline stays
// the single source of truth; no table or migration is added.

const GateDecisionAckOptionID = "ack"

type GatePrecheckOption struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

type GateDecision struct {
	GateID    string `json:"gateId"`
	ItemID    string `json:"itemId"`
	OptionID  string `json:"optionId"`
	Label     string `json:"label,omitempty"`
	Question  string `json:"question,omitempty"`
	ActorID   string `json:"actorId,omitempty"`
	CreatedAt string `json:"createdAt,omitempty"`
}

type GateChoiceInput struct {
	ItemID   string `json:"itemId"`
	OptionID string `json:"optionId"`
}

type GateDispute struct {
	GateID string `json:"gateId"`
	ItemID string `json:"itemId"`
	Text   string `json:"text"`
}

type GateQuestion struct {
	ItemID   string               `json:"itemId"`
	Key      string               `json:"key"`
	Source   string               `json:"source"`
	Question string               `json:"question"`
	Detail   string               `json:"detail,omitempty"`
	Category string               `json:"category"`
	Options  []GatePrecheckOption `json:"options"`
}

var (
	gateDecisionMarker     = regexp.MustCompile(`<!--\s*pipeline:gate-decision\s+gate=(\S+)\s+item=(\S+)\s+option=(\S+)\s*-->`)
	gateDecisionBodyLine   = regexp.MustCompile(`门禁「[^」]*」待确认项决策：\s*(.+?)\s+→\s+(.+?)\s*（已核对）`)
	gateDisputedMarker     = regexp.MustCompile(`<!--\s*pipeline:gate-disputed\s+gate=(\S+)\s+item=(\S+)\s*-->`)
	gateDisputedBodyLine   = regexp.MustCompile(`门禁「[^」]*」待确认项：\s*(.+)$`)
	gateDeclarationLine    = regexp.MustCompile(`^\s*[-*]\s*待确认[：:]\s*(.+?)\s*[｜|]\s*选项[：:]\s*(.+)$`)
	legacyGateConfirmItem  = regexp.MustCompile(`^(gate_\d+)-(disputed|confirm)-\d+$`)
	gateQuestionOptionMax  = 6
	gateDeclarationSources = map[string]bool{
		GateRange:    true,
		GatePRD:      true,
		GateDesign:   true,
		GateContract: true,
	}
	gateKnowledgeQuestions = map[string]bool{
		GateRange:    true,
		GateContract: true,
	}
)

func hashHex8(value string) string {
	h := fnv.New32a()
	_, _ = h.Write([]byte(value))
	return fmt.Sprintf("%08x", h.Sum32())
}

// GateTitle returns the display title of any G1–G9 gate.
func GateTitle(gateID string) string {
	gateID = strings.TrimSpace(gateID)
	if title, ok := DevGateTitle(gateID); ok {
		return title
	}
	return gatePrecheckTitle(gateID)
}

// ReadGateDecisions reads the newest recorded decision per gateId:itemId from
// the root timeline. Workbench/analysis comments are ignored, and malformed
// markers are tolerated and skipped.
func ReadGateDecisions(contents []string) map[string]GateDecision {
	decisions := map[string]GateDecision{}
	for _, content := range contents {
		if !strings.Contains(content, "pipeline:gate-decision") {
			continue
		}
		if strings.Contains(content, "workbench:chat") ||
			strings.Contains(content, "analysis:session") ||
			strings.Contains(content, "analysis:decision") ||
			strings.Contains(content, "analysis:split-suggestions") {
			continue
		}
		bodyQuestion := ""
		bodyLabel := ""
		if match := gateDecisionBodyLine.FindStringSubmatch(content); match != nil {
			bodyQuestion = strings.TrimSpace(match[1])
			bodyLabel = strings.TrimSpace(match[2])
		}
		for _, match := range gateDecisionMarker.FindAllStringSubmatch(content, -1) {
			gateID := strings.TrimSpace(match[1])
			itemID := strings.TrimSpace(match[2])
			optionID := strings.TrimSpace(match[3])
			if gateID == "" || itemID == "" || optionID == "" {
				continue
			}
			decisions[gateID+":"+itemID] = GateDecision{
				GateID:   gateID,
				ItemID:   itemID,
				OptionID: optionID,
				Label:    bodyLabel,
				Question: bodyQuestion,
			}
		}
	}
	return decisions
}

// GateDisputedItemID returns a stable numeric item id for a disputed
// no-option confirm item, independent of the other checklist items around it.
func GateDisputedItemID(gateID, text string) string {
	h := fnv.New32a()
	_, _ = h.Write([]byte(strings.TrimSpace(text)))
	return strings.TrimSpace(gateID) + "-disputed-" + fmt.Sprintf("%d", h.Sum32())
}

// GateDisputedComment renders the `/note` marker that persists a disputed
// no-option confirm item so a later sign-off can require its acknowledgement.
func GateDisputedComment(gateID, text string) string {
	gateID = strings.TrimSpace(gateID)
	gateTitle := GateTitle(gateID)
	if gateTitle == "" {
		gateTitle = gateID
	}
	trimmed := strings.TrimSpace(text)
	itemID := GateDisputedItemID(gateID, trimmed)
	return strings.Join([]string{
		"/note",
		fmt.Sprintf("<!-- pipeline:gate-disputed gate=%s item=%s -->", gateID, itemID),
		"",
		fmt.Sprintf("门禁「%s」待确认项：%s", gateTitle, trimmed),
	}, "\n")
}

// ReadGateDisputes reads persisted disputed no-option confirm items from the
// root timeline (newest duplicate collapsed by gateId:itemId).
func ReadGateDisputes(contents []string) []GateDispute {
	disputes := []GateDispute{}
	seen := map[string]bool{}
	for _, content := range contents {
		if !strings.Contains(content, "pipeline:gate-disputed") {
			continue
		}
		if strings.Contains(content, "workbench:chat") ||
			strings.Contains(content, "analysis:session") ||
			strings.Contains(content, "analysis:decision") ||
			strings.Contains(content, "analysis:split-suggestions") {
			continue
		}
		text := ""
		if match := gateDisputedBodyLine.FindStringSubmatch(content); match != nil {
			text = strings.TrimSpace(match[1])
		}
		for _, match := range gateDisputedMarker.FindAllStringSubmatch(content, -1) {
			gateID := strings.TrimSpace(match[1])
			itemID := strings.TrimSpace(match[2])
			if gateID == "" || itemID == "" {
				continue
			}
			key := gateID + ":" + itemID
			if seen[key] {
				continue
			}
			seen[key] = true
			disputes = append(disputes, GateDispute{GateID: gateID, ItemID: itemID, Text: text})
		}
	}
	return disputes
}

// GateDecisionComment renders the `/note` comment persisted when a human picks
// an option for one confirm item.
func GateDecisionComment(gateID, gateTitle string, q GateQuestion, opt GatePrecheckOption) string {
	gateID = strings.TrimSpace(gateID)
	if strings.TrimSpace(gateTitle) == "" {
		gateTitle = GateTitle(gateID)
	}
	question := strings.TrimSpace(q.Question)
	if question == "" {
		question = "待确认项"
	}
	label := strings.TrimSpace(opt.Label)
	if label == "" {
		label = strings.TrimSpace(opt.ID)
	}
	return strings.Join([]string{
		"/note",
		fmt.Sprintf("<!-- pipeline:gate-decision gate=%s item=%s option=%s -->", gateID, q.ItemID, opt.ID),
		"",
		fmt.Sprintf("门禁「%s」待确认项决策：%s → %s（已核对）", gateTitle, question, label),
	}, "\n")
}

func declarationOptions(raw string) []GatePrecheckOption {
	parts := strings.FieldsFunc(raw, func(r rune) bool {
		return r == '/' || r == '／' || r == '、'
	})
	options := []GatePrecheckOption{}
	seen := map[string]bool{}
	for _, part := range parts {
		label := strings.TrimSpace(part)
		if label == "" || seen[label] {
			continue
		}
		seen[label] = true
		options = append(options, GatePrecheckOption{ID: "opt-" + hashHex8(label), Label: label})
		if len(options) >= gateQuestionOptionMax {
			break
		}
	}
	return options
}

func declarationCategory(question string) string {
	if containsAnyText(question, "范围", "移动端", "尺寸") {
		return MissingCategoryScope
	}
	return MissingCategoryAcceptance
}

func knowledgeEntryPending(input GatePrecheckInput, upperID string) (GateKnowledgeEntry, bool) {
	if len(input.KnowledgeEntries) == 0 {
		return GateKnowledgeEntry{}, false
	}
	entry, ok := input.KnowledgeEntries[upperID]
	if !ok {
		return GateKnowledgeEntry{}, false
	}
	switch strings.TrimSpace(entry.Status) {
	case "已确认", "已废弃":
		return GateKnowledgeEntry{}, false
	}
	return entry, true
}

// GateQuestions derives the deterministic confirm questions for one gate:
// explicit `- 待确认：…｜选项：A / B` declarations in the requirement body or
// stage docs, plus unresolved OQ / pending knowledge entries referenced by the
// source trace. It never calls the model, so sign-off validation works even
// when the AI layer is degraded.
func GateQuestions(input GatePrecheckInput) []GateQuestion {
	gateID := strings.TrimSpace(input.GateID)
	questions := []GateQuestion{}
	seen := map[string]bool{}
	addQuestion := func(q GateQuestion) {
		if q.ItemID == "" || q.Question == "" || len(q.Options) == 0 || seen[q.ItemID] {
			return
		}
		seen[q.ItemID] = true
		questions = append(questions, q)
	}

	if gateDeclarationSources[gateID] {
		texts := []string{input.Description, input.PRDContent}
		if gateID == GateDesign {
			texts = append(texts, input.UEDContent)
		}
		for _, text := range texts {
			normalized := strings.ReplaceAll(text, "\r\n", "\n")
			for _, rawLine := range strings.Split(normalized, "\n") {
				match := gateDeclarationLine.FindStringSubmatch(rawLine)
				if match == nil {
					continue
				}
				question := strings.TrimSpace(match[1])
				if question == "" {
					continue
				}
				options := declarationOptions(match[2])
				if len(options) < 2 {
					continue
				}
				category := declarationCategory(question)
				key := "prd"
				if category == MissingCategoryScope {
					key = "scope"
				}
				addQuestion(GateQuestion{
					ItemID:   gateID + "-q-" + hashHex8(question),
					Key:      key,
					Source:   "declaration",
					Question: question,
					Category: category,
					Options:  options,
				})
			}
		}
	}

	if gateKnowledgeQuestions[gateID] {
		trace := ParseSourceTrace(input.Description)
		decision := ParseAnalysisDecision(input.Description, input.Comments)
		for _, rawID := range trace.Knowledge {
			id := strings.TrimSpace(rawID)
			if id == "" || !g5DecisionKnowledgeID.MatchString(id) {
				continue
			}
			upper := strings.ToUpper(id)
			entry, ok := knowledgeEntryPending(input, upper)
			if !ok {
				continue
			}
			if dispositionRecorded(decision, id) {
				continue
			}
			title := strings.TrimSpace(entry.Title)
			if strings.HasPrefix(upper, "OQ-") {
				question := fmt.Sprintf("未决问题 %s 如何处理？", upper)
				if title != "" {
					question = fmt.Sprintf("未决问题 %s「%s」如何处理？", upper, title)
				} else {
					question = fmt.Sprintf("请选择 %s 的处理结论", upper)
				}
				addQuestion(GateQuestion{
					ItemID:   gateID + "-oq-" + upper,
					Key:      "oq",
					Source:   "oq",
					Question: question,
					Category: MissingCategoryKnowledge,
					Options: []GatePrecheckOption{
						{ID: "close", Label: "关闭"},
						{ID: "defer", Label: "延后"},
						{ID: "transfer", Label: "转需求"},
					},
				})
				continue
			}
			question := fmt.Sprintf("待确认知识 %s 是否采用？", upper)
			if title != "" {
				question = fmt.Sprintf("待确认知识 %s「%s」是否采用？", upper, title)
			}
			addQuestion(GateQuestion{
				ItemID:   gateID + "-knowledge-" + upper,
				Key:      "knowledge",
				Source:   "knowledge",
				Question: question,
				Category: MissingCategoryKnowledge,
				Options: []GatePrecheckOption{
					{ID: "confirm", Label: "确认采用"},
					{ID: "waive", Label: "显式豁免"},
				},
			})
		}
	}
	return questions
}

func findGateOption(options []GatePrecheckOption, optionID string) (GatePrecheckOption, bool) {
	for _, option := range options {
		if option.ID == optionID {
			return option, true
		}
	}
	return GatePrecheckOption{}, false
}

func knowledgeEntryIDFromQuestion(q GateQuestion, gateID string) string {
	switch q.Source {
	case "oq":
		return strings.TrimPrefix(q.ItemID, gateID+"-oq-")
	case "knowledge":
		return strings.TrimPrefix(q.ItemID, gateID+"-knowledge-")
	}
	return ""
}

// GateConfirmItems turns the derived questions into confirm precheck items,
// carrying the recorded decision (server-derived selected option) or the
// legacy analysis disposition when present.
func GateConfirmItems(input GatePrecheckInput, decisions map[string]GateDecision) []GatePrecheckItem {
	questions := GateQuestions(input)
	if len(questions) == 0 {
		return []GatePrecheckItem{}
	}
	gateID := strings.TrimSpace(input.GateID)
	decision := ParseAnalysisDecision(input.Description, input.Comments)
	items := make([]GatePrecheckItem, 0, len(questions))
	for _, q := range questions {
		item := GatePrecheckItem{
			ID:                   q.ItemID,
			Key:                  q.Key,
			Checklist:            q.Question,
			Category:             q.Category,
			Status:               PrecheckMissing,
			Detail:               q.Detail,
			Evidence:             []GateEvidenceLink{},
			RequiresConfirmation: true,
			Question:             q.Question,
			Options:              append([]GatePrecheckOption{}, q.Options...),
		}
		if recorded, ok := decisions[gateID+":"+q.ItemID]; ok {
			if opt, ok := findGateOption(q.Options, recorded.OptionID); ok {
				item.Status = PrecheckPass
				item.SelectedOptionID = opt.ID
				item.SelectedOptionLabel = opt.Label
			}
		} else if entryID := knowledgeEntryIDFromQuestion(q, gateID); entryID != "" {
			if disposition, ok := decision.Dispositions[strings.ToUpper(entryID)]; ok && strings.TrimSpace(disposition.Decision) != "" {
				item.Status = PrecheckPass
				item.SelectedOptionLabel = strings.TrimSpace(disposition.Decision)
			}
		}
		items = append(items, item)
	}
	return items
}

// GateDecisionProblems reports the server-derived confirm items that still
// lack a valid recorded option, used to block gate sign-off with HTTP 409.
func GateDecisionProblems(input GatePrecheckInput, decisions map[string]GateDecision) []string {
	gateID := strings.TrimSpace(input.GateID)
	input.GateID = gateID
	problems := []string{}
	unconfirmed := map[string]bool{}
	for _, q := range GateQuestions(input) {
		recorded, ok := decisions[gateID+":"+q.ItemID]
		if !ok || strings.TrimSpace(recorded.OptionID) == "" {
			problems = append(problems, "门禁待确认项未确认："+q.Question)
			unconfirmed[q.ItemID] = true
			continue
		}
		if _, ok := findGateOption(q.Options, recorded.OptionID); !ok {
			problems = append(problems, fmt.Sprintf("门禁待确认项选项无效：%s → %s", q.Question, recorded.OptionID))
		}
	}
	disputes := append([]GateDispute{}, ReadGateDisputes(input.Comments)...)
	for _, raw := range input.Disputed {
		text := strings.TrimSpace(raw)
		if text == "" {
			continue
		}
		disputes = append(disputes, GateDispute{
			GateID: gateID,
			ItemID: GateDisputedItemID(gateID, text),
			Text:   text,
		})
	}
	seenDispute := map[string]bool{}
	for _, dispute := range disputes {
		if dispute.GateID != gateID || dispute.ItemID == "" || seenDispute[dispute.ItemID] || unconfirmed[dispute.ItemID] {
			continue
		}
		seenDispute[dispute.ItemID] = true
		recorded, ok := decisions[gateID+":"+dispute.ItemID]
		if !ok || strings.TrimSpace(recorded.OptionID) == "" {
			problems = append(problems, "门禁待确认项未确认：待确认项")
			continue
		}
		if recorded.OptionID != GateDecisionAckOptionID {
			problems = append(problems, fmt.Sprintf("门禁待确认项选项无效：待确认项 → %s", recorded.OptionID))
		}
	}
	return problems
}

// ApplyGateDecisionInput validates one itemId/optionId pair against the
// server-derived questions of the gate. Legacy disputed/confirm items accept
// only the `ack` acknowledgement.
func ApplyGateDecisionInput(input GatePrecheckInput, gateID, itemID, optionID string) (GateQuestion, GatePrecheckOption, []string) {
	gateID = strings.TrimSpace(gateID)
	itemID = strings.TrimSpace(itemID)
	optionID = strings.TrimSpace(optionID)
	input.GateID = gateID
	if itemID == "" {
		return GateQuestion{}, GatePrecheckOption{}, []string{"待确认项不能为空"}
	}
	if optionID == "" {
		return GateQuestion{}, GatePrecheckOption{}, []string{"选项不能为空"}
	}
	for _, q := range GateQuestions(input) {
		if q.ItemID != itemID {
			continue
		}
		if opt, ok := findGateOption(q.Options, optionID); ok {
			return q, opt, nil
		}
		return GateQuestion{}, GatePrecheckOption{}, []string{"未知选项：" + optionID}
	}
	if legacyGateConfirmItem.MatchString(itemID) && strings.HasPrefix(itemID, gateID+"-") {
		if optionID == GateDecisionAckOptionID {
			ack := GatePrecheckOption{ID: GateDecisionAckOptionID, Label: "已核对"}
			q := GateQuestion{
				ItemID:   itemID,
				Key:      "confirm",
				Source:   "ack",
				Question: "待确认项",
				Options:  []GatePrecheckOption{ack},
			}
			return q, ack, nil
		}
		return GateQuestion{}, GatePrecheckOption{}, []string{"未知选项：" + optionID}
	}
	return GateQuestion{}, GatePrecheckOption{}, []string{"未知待确认项：" + itemID}
}

func isGateEntryIDChar(b byte) bool {
	return b >= 'A' && b <= 'Z' || b >= 'a' && b <= 'z' || b >= '0' && b <= '9'
}

// containsGateEntryID reports whether text mentions the entry ID as a whole
// token (so BR-001 does not match BR-0011).
func containsGateEntryID(text, id string) bool {
	if id == "" {
		return false
	}
	for start := 0; start < len(text); {
		idx := strings.Index(text[start:], id)
		if idx < 0 {
			return false
		}
		pos := start + idx
		end := pos + len(id)
		beforeOK := pos == 0 || !isGateEntryIDChar(text[pos-1])
		afterOK := end >= len(text) || !isGateEntryIDChar(text[end])
		if beforeOK && afterOK {
			return true
		}
		start = pos + len(id)
	}
	return false
}

func gateOptionLabel(optionID string) string {
	switch optionID {
	case "close":
		return "关闭"
	case "defer":
		return "延后"
	case "transfer":
		return "转需求"
	case "confirm":
		return "确认采用"
	case "waive":
		return "显式豁免"
	case GateDecisionAckOptionID:
		return "已核对"
	}
	return optionID
}

// DecisionDispositionComments synthesizes the analysis:decision comments for
// OQ / pending knowledge decisions so the existing G2/G5 knowledge rules see
// them as disposed without changing the rule function signatures.
func DecisionDispositionComments(decisions map[string]GateDecision) []string {
	keys := make([]string, 0, len(decisions))
	for key := range decisions {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	comments := []string{}
	for _, key := range keys {
		decision := decisions[key]
		gateID := strings.TrimSpace(decision.GateID)
		itemID := strings.TrimSpace(decision.ItemID)
		if gateID == "" || itemID == "" {
			continue
		}
		entryID := ""
		kind := ""
		if strings.HasPrefix(itemID, gateID+"-oq-") {
			kind = "oq"
			entryID = strings.TrimPrefix(itemID, gateID+"-oq-")
		} else if strings.HasPrefix(itemID, gateID+"-knowledge-") {
			kind = "knowledge"
			entryID = strings.TrimPrefix(itemID, gateID+"-knowledge-")
		}
		entryID = strings.TrimSpace(entryID)
		if kind == "" || entryID == "" {
			continue
		}
		gateTitle := GateTitle(gateID)
		if gateTitle == "" {
			gateTitle = gateID
		}
		actor := strings.TrimSpace(decision.ActorID)
		if actor == "" {
			actor = "成员"
		}
		label := strings.TrimSpace(decision.Label)
		if label == "" {
			label = gateOptionLabel(decision.OptionID)
		}
		line := fmt.Sprintf("- %s：%s｜责任人：%s｜说明：门禁「%s」待确认项选择", entryID, label, actor, gateTitle)
		comments = append(comments, "/note\n<!-- analysis:decision requirement=gate-decision -->\n"+line)
	}
	return comments
}
