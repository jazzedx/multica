package requirementmgmt

import (
	"fmt"
	"regexp"
	"strings"
)

// MULT-150 P3: AI-first entry. This file owns the availability/degraded
// contract, the four-signal channel router with one human override, the
// natural-language intake draft (L0 + L1 Story) and clarification updates.
//
// Every missing value is carried as PendingMark ("待确认"); nothing is
// inferred just to fill a slot. Every response shape carries an explicit
// AIStatus: when the AI layer is unavailable the result has no draft and no
// channel conclusion instead of fabricated content.

const (
	PendingMark = "待确认"

	AIReasonUnconfigured = "服务端未配置模型，AI 能力已降级"
	AIReasonUnavailable  = "AI 服务暂时不可用，已降级"
	AIReasonTimeout      = "AI 服务响应超时，已降级"
	AIReasonBadOutput    = "AI 返回内容无法解析，已降级"

	// ChannelSignalUnknown is the explicit unknown value; omitted/unknown
	// signals never lead to a lightweight conclusion on their own.
	ChannelSignalUnknown = "unknown"

	ConfidenceHigh   = "high"
	ConfidenceMedium = "medium"
	ConfidenceLow    = "low"
)

// AIStatus is the explicit availability/degradation shape shared by every P3
// AI capability response. Degraded responses never carry a conclusion.
type AIStatus struct {
	Available bool   `json:"available"`
	Degraded  bool   `json:"degraded"`
	Reason    string `json:"reason,omitempty"`
	Retryable bool   `json:"retryable,omitempty"`
}

// AvailableAIStatus is the healthy state used by deterministic unit tests and
// callers that already verified the AI layer is configured.
func AvailableAIStatus() AIStatus {
	return AIStatus{Available: true}
}

// DegradedAIStatus builds the explicit degraded state. Retryable is false for
// an unconfigured deployment and true for transient failures/timeouts.
func DegradedAIStatus(reason string, retryable bool) AIStatus {
	if strings.TrimSpace(reason) == "" {
		reason = AIReasonUnavailable
	}
	return AIStatus{Available: false, Degraded: true, Reason: reason, Retryable: retryable}
}

// AIStatusFromConfigured derives the endpoint status from whether the server
// has a configured model. A nil/false model is an explicit degraded state.
func AIStatusFromConfigured(configured bool) AIStatus {
	if configured {
		return AvailableAIStatus()
	}
	return DegradedAIStatus(AIReasonUnconfigured, false)
}

// ChannelSignals are the four channel-routing signals frozen for P3.
type ChannelSignals struct {
	// ImpactScope: single_role / single_module / multi_role / multi_module / unknown.
	ImpactScope                string   `json:"impactScope,omitempty"`
	AffectedRoles              []string `json:"affectedRoles,omitempty"`
	AffectedModules            []string `json:"affectedModules,omitempty"`
	AffectsDataModelOrContract *bool    `json:"affectsDataModelOrContract,omitempty"`
	NeedsUED                   *bool    `json:"needsUED,omitempty"`
	// RiskLevel: low / medium / high / unknown.
	RiskLevel string `json:"riskLevel,omitempty"`
}

// RouteDecision is the AI router output. A human can override it once.
type RouteDecision struct {
	Channel           string   `json:"channel"`
	Confidence        string   `json:"confidence,omitempty"`
	Reasons           []string `json:"reasons"`
	SuggestedChannel  string   `json:"suggestedChannel,omitempty"`
	SuggestionReasons []string `json:"suggestionReasons,omitempty"`
	Uncertain         bool     `json:"uncertain"`
	Available         bool     `json:"available"`
	Degraded          bool     `json:"degraded"`
	Reason            string   `json:"reason,omitempty"`
	Retryable         bool     `json:"retryable,omitempty"`
	Overridden        bool     `json:"overridden,omitempty"`
	OriginalChannel   string   `json:"originalChannel,omitempty"`
	OverriddenBy      string   `json:"overriddenBy,omitempty"`
}

func normalizeImpactScope(signals ChannelSignals) string {
	scope := strings.ToLower(strings.TrimSpace(signals.ImpactScope))
	switch scope {
	case "single_role", "single_module", "multi_role", "multi_module", "unknown":
		return scope
	}
	roles := nonEmptyStrings(signals.AffectedRoles)
	modules := nonEmptyStrings(signals.AffectedModules)
	if len(roles) > 1 || len(modules) > 1 {
		return "multi_module"
	}
	if len(roles) == 1 || len(modules) == 1 {
		return "single_role"
	}
	return ChannelSignalUnknown
}

func normalizeRiskLevel(level string) string {
	switch strings.ToLower(strings.TrimSpace(level)) {
	case "low":
		return "low"
	case "medium":
		return "medium"
	case "high":
		return "high"
	case "":
		return ChannelSignalUnknown
	default:
		return ChannelSignalUnknown
	}
}

func nonEmptyStrings(values []string) []string {
	out := make([]string, 0, len(values))
	for _, value := range values {
		if trimmed := strings.TrimSpace(value); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

// RouteChannel applies the four frozen signals: impact surface, data model or
// external contract, UED need, and risk level. Any heavy signal selects the
// standard channel with the triggered reasons. All four signals known and low
// selects the lightweight channel. Unknown signals default to standard and
// keep the "按轻量处理" suggestion for a single human confirmation.
func RouteChannel(signals ChannelSignals, ai AIStatus) RouteDecision {
	if !ai.Available {
		return RouteDecision{
			Reasons:   []string{},
			Available: false,
			Degraded:  ai.Degraded,
			Reason:    ai.Reason,
			Retryable: ai.Retryable,
		}
	}
	impact := normalizeImpactScope(signals)
	risk := normalizeRiskLevel(signals.RiskLevel)
	reasons := []string{}
	uncertainSignals := []string{}

	switch impact {
	case "multi_role":
		reasons = append(reasons, "影响面涉及多角色")
	case "multi_module":
		reasons = append(reasons, "影响面涉及多模块")
	case "single_role", "single_module":
	case ChannelSignalUnknown:
		uncertainSignals = append(uncertainSignals, "影响面")
	}
	if signals.AffectsDataModelOrContract == nil {
		uncertainSignals = append(uncertainSignals, "是否涉及数据模型或外部契约")
	} else if *signals.AffectsDataModelOrContract {
		reasons = append(reasons, "涉及数据模型或外部契约")
	}
	if signals.NeedsUED == nil {
		uncertainSignals = append(uncertainSignals, "是否需要 UED")
	} else if *signals.NeedsUED {
		reasons = append(reasons, "需要 UED 设计")
	}
	switch risk {
	case "high":
		reasons = append(reasons, "风险等级高")
	case "medium":
		reasons = append(reasons, "风险等级中")
	case "low":
	case ChannelSignalUnknown:
		uncertainSignals = append(uncertainSignals, "风险等级")
	}

	if len(reasons) > 0 {
		return RouteDecision{
			Channel:    ChannelStandard,
			Confidence: ConfidenceHigh,
			Reasons:    reasons,
			Uncertain:  len(uncertainSignals) > 0,
			Available:  true,
		}
	}
	if len(uncertainSignals) == 0 {
		return RouteDecision{
			Channel:    ChannelLightweight,
			Confidence: ConfidenceHigh,
			Reasons:    []string{"影响面单一角色/模块、不涉及数据模型或外部契约、无需 UED、风险低"},
			Available:  true,
		}
	}
	return RouteDecision{
		Channel:           ChannelStandard,
		Confidence:        ConfidenceLow,
		Reasons:           append([]string{"存在不确定信号，默认标准通道"}, "不确定项："+strings.Join(uncertainSignals, "、")),
		SuggestedChannel:  ChannelLightweight,
		SuggestionReasons: []string{"按轻量处理建议：已知信号均未触发标准通道条件，可由人确认一次覆盖"},
		Uncertain:         true,
		Available:         true,
	}
}

// ApplyChannelOverride lets a human override the router's result once. A
// second override is rejected; the original router result and reasons stay on
// the decision for audit.
func ApplyChannelOverride(decision RouteDecision, channel, actor string) (RouteDecision, []string) {
	if !decision.Available {
		return decision, []string{"AI 分流不可用，无法覆盖"}
	}
	target := strings.ToLower(strings.TrimSpace(channel))
	if target != ChannelStandard && target != ChannelLightweight {
		return decision, []string{"通道只能是 standard 或 lightweight"}
	}
	if decision.Overridden {
		return decision, []string{"分流结果已人工覆盖，不能再覆盖"}
	}
	updated := decision
	updated.OriginalChannel = decision.Channel
	updated.Channel = target
	updated.Confidence = ConfidenceHigh
	updated.Overridden = true
	updated.OverriddenBy = strings.TrimSpace(actor)
	if updated.OverriddenBy == "" {
		updated.OverriddenBy = "人工"
	}
	updated.Reasons = append(append([]string{}, decision.Reasons...), fmt.Sprintf("人工覆盖通道为 %s", target))
	if target == ChannelLightweight {
		updated.SuggestedChannel = ""
		updated.SuggestionReasons = nil
	}
	return updated, nil
}

var (
	intakeMultiRolePattern = regexp.MustCompile(`多角色|多个角色|跨角色|管理员和|客户和|运营和|多类用户|不同角色`)
	intakeMultiModule      = regexp.MustCompile(`多模块|跨模块|多系统|跨系统|端到端|多个模块|多个系统`)
	intakeContractPattern  = regexp.MustCompile(`(?i)数据模型|表结构|数据库|迁移|外部契约|外部系统|第三方|接口|API|字段变更|字段新增`)
	intakeUEDPattern       = regexp.MustCompile(`(?i)交互设计|设计稿|UED|原型|视觉设计|界面改版|弹窗层|交互方案`)
	intakeHighRiskPattern  = regexp.MustCompile(`高风险|权限|支付|资金|合规|安全|核心链路|不可逆|敏感数据|生产事故|高可用`)
	intakeMediumRisk       = regexp.MustCompile(`中风险|重要|多人协作|依赖外部`)
	intakeUncertainPattern = regexp.MustCompile(`不确定|尚不清楚|待确认|可能涉及|需要进一步确认|未知`)
	intakeLightHint        = regexp.MustCompile(`轻量|小改动|简单修改|无需设计|不需要设计|不涉及数据模型|不涉及接口|单一角色|单角色`)
)

func boolPtr(value bool) *bool { return &value }

// ExtractChannelSignals derives the four routing signals from natural-language
// input. Uncertain wording keeps the corresponding signals unknown so the
// router falls back to the standard channel with a lightweight suggestion.
func ExtractChannelSignals(text string) ChannelSignals {
	text = strings.TrimSpace(text)
	signals := ChannelSignals{
		ImpactScope:                "single_role",
		AffectsDataModelOrContract: boolPtr(false),
		NeedsUED:                   boolPtr(false),
		RiskLevel:                  "low",
	}
	if intakeMultiRolePattern.MatchString(text) {
		signals.ImpactScope = "multi_role"
		signals.AffectedRoles = []string{"多角色"}
	}
	if intakeMultiModule.MatchString(text) {
		signals.ImpactScope = "multi_module"
		signals.AffectedModules = []string{"多模块"}
	}
	if intakeContractPattern.MatchString(text) {
		signals.AffectsDataModelOrContract = boolPtr(true)
	}
	if intakeUEDPattern.MatchString(text) {
		signals.NeedsUED = boolPtr(true)
	}
	if intakeHighRiskPattern.MatchString(text) {
		signals.RiskLevel = "high"
	} else if intakeMediumRisk.MatchString(text) {
		signals.RiskLevel = "medium"
	}
	if intakeUncertainPattern.MatchString(text) && !intakeLightHint.MatchString(text) {
		signals.ImpactScope = ChannelSignalUnknown
		signals.AffectsDataModelOrContract = nil
		signals.NeedsUED = nil
		signals.RiskLevel = ChannelSignalUnknown
	}
	return signals
}

// IntakeProject is a visible project candidate for automatic project selection.
type IntakeProject struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

// IntakeInput is the natural-language entry payload. Projects and labels are
// optional candidate sets the caller can already see; the entry never invents
// an id outside them.
type IntakeInput struct {
	Text              string          `json:"text"`
	ProjectID         string          `json:"projectId,omitempty"`
	Projects          []IntakeProject `json:"projects,omitempty"`
	Labels            []string        `json:"labels,omitempty"`
	Source            string          `json:"source,omitempty"`
	Materials         []string        `json:"materials,omitempty"`
	Knowledge         []string        `json:"knowledge,omitempty"`
	Signals           *ChannelSignals `json:"signals,omitempty"`
	ChannelOverride   string          `json:"channelOverride,omitempty"`
	ChannelOverrideBy string          `json:"channelOverrideBy,omitempty"`
}

// DraftField is a single generated field. Pending fields hold PendingMark.
type DraftField struct {
	Value   string `json:"value"`
	Pending bool   `json:"pending"`
}

func pendingField() DraftField {
	return DraftField{Value: PendingMark, Pending: true}
}

func confirmedField(value string) DraftField {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return pendingField()
	}
	return DraftField{Value: trimmed, Pending: false}
}

type NFRDraft struct {
	Name    string `json:"name"`
	Value   string `json:"value"`
	Pending bool   `json:"pending"`
}

type GWTDraft struct {
	ID    string     `json:"id"`
	ReqID string     `json:"reqId"`
	Given DraftField `json:"given"`
	When  DraftField `json:"when"`
	Then  DraftField `json:"then"`
}

type KeyStateDraft struct {
	Name    string `json:"name"`
	Value   string `json:"value"`
	Pending bool   `json:"pending"`
}

type L0Draft struct {
	Level          string     `json:"level"`
	Title          DraftField `json:"title"`
	Goal           DraftField `json:"goal"`
	Scope          DraftField `json:"scope"`
	Exclusions     DraftField `json:"exclusions"`
	NFRs           []NFRDraft `json:"nfrs"`
	SuccessMetrics DraftField `json:"successMetrics"`
	Provenance     DraftField `json:"provenance"`
}

type StoryDraft struct {
	Level      string          `json:"level"`
	Title      DraftField      `json:"title"`
	Acceptance []GWTDraft      `json:"acceptance"`
	KeyStates  []KeyStateDraft `json:"keyStates"`
}

// IntakeDraftResult is the structured draft plus routing/project/label choices
// and the explicit degraded-state fields.
type IntakeDraftResult struct {
	Available       bool          `json:"available"`
	Degraded        bool          `json:"degraded"`
	Reason          string        `json:"reason,omitempty"`
	Retryable       bool          `json:"retryable,omitempty"`
	Channel         string        `json:"channel,omitempty"`
	ChannelDecision RouteDecision `json:"channelDecision"`
	ProjectID       string        `json:"projectId,omitempty"`
	ProjectTitle    string        `json:"projectTitle,omitempty"`
	ProjectPending  bool          `json:"projectPending"`
	Labels          []string      `json:"labels"`
	Source          string        `json:"source"`
	L0              L0Draft       `json:"l0"`
	Story           StoryDraft    `json:"story"`
	Pending         []string      `json:"pending"`
}

var (
	intakeKeyPattern   = regexp.MustCompile(`^(标题|需求名称|名称|目标|范围|排除项|成功标准|衡量标准|验收指标|来源|Story|故事)[：:]\s*(.*)$`)
	intakeInlineKey    = regexp.MustCompile(`(目标|范围|排除项|成功标准|衡量标准|来源|Story)[：:]\s*([^。\n；;]+)`)
	intakeGWTInline    = regexp.MustCompile(`(?i)(GWT-\d+)?[：:]?\s*Given\s*[：:]?\s*(.*?)\s*When\s*[：:]?\s*(.*?)\s*Then\s*[：:]?\s*(.*)$`)
	intakeBulletPrefix = regexp.MustCompile(`^\s*(?:[-*+]\s*|\d+[.)、]\s*)`)
)

var intakeNFRAliases = map[string][]string{
	NFRFunctionalSuitability: {"功能性", "功能"},
	NFRPerformanceEfficiency: {"性能效率", "性能"},
	NFRCompatibility:         {"兼容性", "兼容"},
	NFRUsability:             {"易用性", "易用"},
	NFRReliability:           {"可靠性", "可靠"},
	NFRSecurity:              {"信息安全性", "安全性", "安全"},
}

var intakeKeyStateNames = []string{"正常", "空状态", "加载中", "异常", "边界"}

func firstLine(text string) string {
	for _, raw := range strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n") {
		line := strings.TrimSpace(intakeBulletPrefix.ReplaceAllString(raw, ""))
		if line != "" {
			return line
		}
	}
	return ""
}

func stripInlinePrefix(line string) string {
	line = strings.TrimSpace(intakeBulletPrefix.ReplaceAllString(line, ""))
	if match := intakeKeyPattern.FindStringSubmatch(line); match != nil {
		return strings.TrimSpace(match[2])
	}
	return line
}

// parseDraftText extracts the explicitly labelled parts of the natural-language
// input. It never guesses an unlabelled value: absent parts stay pending.
type parsedIntakeText struct {
	title          string
	goal           string
	scope          string
	exclusions     string
	success        string
	source         string
	storyTitle     string
	nfrs           map[string]string
	keyStates      map[string]string
	gwts           []GWTDraft
	explicitFields map[string]bool
}

func lineValueAfterSeparator(body, keyword string) (string, bool) {
	trimmed := strings.TrimSpace(body)
	lower := strings.ToLower(trimmed)
	if !strings.HasPrefix(lower, keyword) {
		return "", false
	}
	rest := trimmed[len(keyword):]
	rest = strings.TrimLeft(rest, " \t：:")
	if rest == strings.TrimSpace(body) {
		return "", false
	}
	value := strings.TrimSpace(rest)
	if value == "" {
		return "", false
	}
	return value, true
}

func parseIntakeText(text string) parsedIntakeText {
	parsed := parsedIntakeText{
		nfrs:           map[string]string{},
		keyStates:      map[string]string{},
		explicitFields: map[string]bool{},
	}
	normalized := strings.ReplaceAll(text, "\r\n", "\n")
	lines := strings.Split(normalized, "\n")
	pendingGiven, pendingWhen, pendingThen := "", "", ""
	flushBlock := func() {
		if pendingGiven != "" || pendingWhen != "" || pendingThen != "" {
			parsed.gwts = append(parsed.gwts, GWTDraft{
				ID:    fmt.Sprintf("GWT-%03d", len(parsed.gwts)+1),
				ReqID: "REQ-001",
				Given: confirmedField(pendingGiven),
				When:  confirmedField(pendingWhen),
				Then:  confirmedField(pendingThen),
			})
		}
		pendingGiven, pendingWhen, pendingThen = "", "", ""
	}
	for _, raw := range lines {
		line := strings.TrimSpace(raw)
		if line == "" {
			continue
		}
		body := strings.TrimSpace(intakeBulletPrefix.ReplaceAllString(line, ""))
		if match := intakeKeyPattern.FindStringSubmatch(body); match != nil {
			key := match[1]
			value := strings.TrimSpace(match[2])
			switch key {
			case "标题", "需求名称", "名称":
				if parsed.title == "" {
					parsed.title = value
					parsed.explicitFields["title"] = true
				}
			case "目标":
				parsed.goal = value
				parsed.explicitFields["goal"] = true
			case "范围":
				parsed.scope = value
				parsed.explicitFields["scope"] = true
			case "排除项":
				parsed.exclusions = value
				parsed.explicitFields["exclusions"] = true
			case "成功标准", "衡量标准", "验收指标":
				parsed.success = value
				parsed.explicitFields["success"] = true
			case "来源":
				parsed.source = value
				parsed.explicitFields["source"] = true
			case "Story", "故事":
				parsed.storyTitle = value
				parsed.explicitFields["storyTitle"] = true
			}
			continue
		}
		if match := intakeGWTInline.FindStringSubmatch(body); match != nil {
			flushBlock()
			gwt := GWTDraft{
				ID:    strings.ToUpper(strings.TrimSpace(match[1])),
				ReqID: "REQ-001",
				Given: confirmedField(match[2]),
				When:  confirmedField(match[3]),
				Then:  confirmedField(match[4]),
			}
			if gwt.ID == "" {
				gwt.ID = fmt.Sprintf("GWT-%03d", len(parsed.gwts)+1)
			}
			parsed.gwts = append(parsed.gwts, gwt)
			continue
		}
		if value, ok := lineValueAfterSeparator(body, "given"); ok {
			pendingGiven = value
			continue
		}
		if value, ok := lineValueAfterSeparator(body, "when"); ok {
			pendingWhen = value
			continue
		}
		if value, ok := lineValueAfterSeparator(body, "then"); ok {
			pendingThen = value
			continue
		}
	}
	flushBlock()
	for _, raw := range lines {
		body := strings.TrimSpace(intakeBulletPrefix.ReplaceAllString(raw, ""))
		if body == "" {
			continue
		}
		for nfr, aliases := range intakeNFRAliases {
			if parsed.nfrs[nfr] != "" {
				continue
			}
			for _, alias := range aliases {
				if idx := strings.Index(body, alias); idx >= 0 {
					rest := body[idx+len(alias):]
					rest = strings.TrimLeft(rest, " ：:是为")
					if rest != "" {
						parsed.nfrs[nfr] = rest
					} else {
						parsed.nfrs[nfr] = "已在输入中提及"
					}
					break
				}
			}
		}
		for _, state := range intakeKeyStateNames {
			if parsed.keyStates[state] != "" {
				continue
			}
			pattern := regexp.MustCompile(state + `(?:状态)?[：:]\s*(.+)$`)
			if match := pattern.FindStringSubmatch(body); match != nil {
				parsed.keyStates[state] = strings.TrimSpace(match[1])
			}
		}
	}
	// Inline labels not at line start (e.g. "目标：提升导出效率，范围：审批导出").
	for _, match := range intakeInlineKey.FindAllStringSubmatch(normalized, -1) {
		key := match[1]
		value := strings.TrimSpace(match[2])
		if value == "" {
			continue
		}
		switch key {
		case "目标":
			if parsed.goal == "" {
				parsed.goal = value
				parsed.explicitFields["goal"] = true
			}
		case "范围":
			if parsed.scope == "" {
				parsed.scope = value
				parsed.explicitFields["scope"] = true
			}
		case "排除项":
			if parsed.exclusions == "" {
				parsed.exclusions = value
				parsed.explicitFields["exclusions"] = true
			}
		case "成功标准", "衡量标准":
			if parsed.success == "" {
				parsed.success = value
				parsed.explicitFields["success"] = true
			}
		case "来源":
			if parsed.source == "" {
				parsed.source = value
				parsed.explicitFields["source"] = true
			}
		case "Story":
			if parsed.storyTitle == "" {
				parsed.storyTitle = value
				parsed.explicitFields["storyTitle"] = true
			}
		}
	}
	return parsed
}

func selectIntakeProject(input IntakeInput, text string) (id, title string, pending bool) {
	if projectID := strings.TrimSpace(input.ProjectID); projectID != "" {
		for _, project := range input.Projects {
			if strings.TrimSpace(project.ID) == projectID {
				return projectID, strings.TrimSpace(project.Title), false
			}
		}
		return projectID, "", false
	}
	for _, project := range input.Projects {
		title := strings.TrimSpace(project.Title)
		id := strings.TrimSpace(project.ID)
		if title != "" && id != "" && strings.Contains(text, title) {
			return id, title, false
		}
	}
	return PendingMark, "", true
}

func selectIntakeSource(input IntakeInput, parsed parsedIntakeText, text string) string {
	if source := strings.TrimSpace(input.Source); source != "" {
		return source
	}
	if source := strings.TrimSpace(parsed.source); source != "" {
		return source
	}
	switch {
	case strings.Contains(text, "客户"):
		return "客户"
	case strings.Contains(text, "用户反馈"):
		return "用户反馈"
	case strings.Contains(text, "工单"):
		return "工单"
	case strings.Contains(text, "内部"), strings.Contains(text, "工程师"):
		return "内部"
	default:
		return PendingMark
	}
}

func joinedOrPending(values []string) DraftField {
	cleaned := nonEmptyStrings(values)
	if len(cleaned) == 0 {
		return pendingField()
	}
	return confirmedField(strings.Join(cleaned, "、"))
}

// GenerateIntakeDraft builds the L0 + Story structured draft from natural
// language. When the AI layer is unavailable it returns only the degraded
// state — no draft, no channel, no pending conclusions.
func GenerateIntakeDraft(input IntakeInput, ai AIStatus) IntakeDraftResult {
	if !ai.Available {
		return IntakeDraftResult{
			Available:       false,
			Degraded:        true,
			Reason:          ai.Reason,
			Retryable:       ai.Retryable,
			ChannelDecision: RouteChannel(ChannelSignals{}, ai),
			Labels:          []string{},
			Pending:         []string{},
		}
	}
	text := strings.TrimSpace(input.Text)
	parsed := parseIntakeText(text)
	signals := ExtractChannelSignals(text)
	if input.Signals != nil {
		signals = *input.Signals
	}
	decision := RouteChannel(signals, AvailableAIStatus())
	if override := strings.TrimSpace(input.ChannelOverride); override != "" {
		if updated, problems := ApplyChannelOverride(decision, override, input.ChannelOverrideBy); len(problems) == 0 {
			decision = updated
		}
	}
	channel := decision.Channel

	projectID, projectTitle, projectPending := selectIntakeProject(input, text)
	source := selectIntakeSource(input, parsed, text)
	labels := []string{"需求", "来源:" + source}

	title := parsed.title
	if title == "" {
		first := strings.TrimSpace(intakeBulletPrefix.ReplaceAllString(firstLine(text), ""))
		if first != "" && intakeKeyPattern.FindStringSubmatch(first) == nil {
			title = first
			if idx := strings.IndexAny(title, "。；;"); idx > 0 {
				title = strings.TrimSpace(title[:idx])
			}
		}
	}
	l0Title := confirmedField(title)
	if title == "" {
		l0Title = pendingField()
	}
	scope := confirmedField(parsed.scope)
	if parsed.scope == "" {
		scope = pendingField()
	}
	exclusions := confirmedField(parsed.exclusions)
	if parsed.exclusions == "" {
		exclusions = pendingField()
	}
	goal := confirmedField(parsed.goal)
	if parsed.goal == "" {
		goal = pendingField()
	}
	success := confirmedField(parsed.success)
	if parsed.success == "" {
		success = pendingField()
	}
	provenance := joinedOrPending(append(append([]string{}, input.Materials...), input.Knowledge...))
	if !provenance.Pending {
		provenance = confirmedField("来源：" + source + "；来源追溯：" + provenance.Value)
	} else {
		provenance = pendingField()
	}

	nfrs := make([]NFRDraft, 0, len(requiredNFRs))
	for _, name := range requiredNFRs {
		value, ok := parsed.nfrs[name]
		if !ok || strings.TrimSpace(value) == "" {
			nfrs = append(nfrs, NFRDraft{Name: name, Value: PendingMark, Pending: true})
			continue
		}
		nfrs = append(nfrs, NFRDraft{Name: name, Value: strings.TrimSpace(value), Pending: false})
	}

	storyTitle := confirmedField(parsed.storyTitle)
	if parsed.storyTitle == "" {
		if !l0Title.Pending {
			storyTitle = l0Title
		} else {
			storyTitle = pendingField()
		}
	}
	acceptance := parsed.gwts
	if len(acceptance) == 0 {
		acceptance = []GWTDraft{{
			ID:    "GWT-001",
			ReqID: "REQ-001",
			Given: pendingField(),
			When:  pendingField(),
			Then:  pendingField(),
		}}
	}
	keyStates := make([]KeyStateDraft, 0, len(intakeKeyStateNames))
	for _, name := range intakeKeyStateNames {
		value, ok := parsed.keyStates[name]
		if !ok || strings.TrimSpace(value) == "" {
			keyStates = append(keyStates, KeyStateDraft{Name: name, Value: PendingMark, Pending: true})
			continue
		}
		keyStates = append(keyStates, KeyStateDraft{Name: name, Value: strings.TrimSpace(value), Pending: false})
	}

	result := IntakeDraftResult{
		Available:       true,
		Channel:         channel,
		ChannelDecision: decision,
		ProjectID:       projectID,
		ProjectTitle:    projectTitle,
		ProjectPending:  projectPending,
		Labels:          labels,
		Source:          source,
		L0: L0Draft{
			Level:          LevelEpic,
			Title:          l0Title,
			Goal:           goal,
			Scope:          scope,
			Exclusions:     exclusions,
			NFRs:           nfrs,
			SuccessMetrics: success,
			Provenance:     provenance,
		},
		Story: StoryDraft{
			Level:      LevelFeatureStory,
			Title:      storyTitle,
			Acceptance: acceptance,
			KeyStates:  keyStates,
		},
	}
	result.Pending = draftPendingLabels(result)
	return result
}

func draftPendingLabels(result IntakeDraftResult) []string {
	pending := []string{}
	if result.ProjectPending {
		pending = append(pending, "项目")
	}
	if result.Source == PendingMark || result.Source == "" {
		pending = append(pending, "来源")
	}
	if result.L0.Title.Pending {
		pending = append(pending, "L0 标题")
	}
	if result.L0.Goal.Pending {
		pending = append(pending, "L0 目标")
	}
	if result.L0.Scope.Pending {
		pending = append(pending, "L0 范围")
	}
	if result.L0.Exclusions.Pending {
		pending = append(pending, "L0 排除项")
	}
	for _, nfr := range result.L0.NFRs {
		if nfr.Pending {
			pending = append(pending, "L0 NFR："+nfr.Name)
		}
	}
	if result.L0.SuccessMetrics.Pending {
		pending = append(pending, "L0 可衡量成功标准")
	}
	if result.L0.Provenance.Pending {
		pending = append(pending, "L0 来源溯源")
	}
	if result.Story.Title.Pending {
		pending = append(pending, "Story 标题")
	}
	for _, gwt := range result.Story.Acceptance {
		if gwt.Given.Pending {
			pending = append(pending, fmt.Sprintf("%s Given", gwt.ID))
		}
		if gwt.When.Pending {
			pending = append(pending, fmt.Sprintf("%s When", gwt.ID))
		}
		if gwt.Then.Pending {
			pending = append(pending, fmt.Sprintf("%s Then", gwt.ID))
		}
	}
	for _, state := range result.Story.KeyStates {
		if state.Pending {
			pending = append(pending, "Story 关键状态："+state.Name)
		}
	}
	return pending
}

// IntakeClarificationAnswers returns the outstanding questions for pending
// draft fields so the UI can offer one-click clarification.
func IntakeClarificationQuestions(result IntakeDraftResult) []string {
	if !result.Available {
		return []string{}
	}
	questions := make([]string, 0, len(result.Pending))
	for _, label := range result.Pending {
		questions = append(questions, fmt.Sprintf("请补充「%s」", label))
	}
	return questions
}

// IntakeClarification is one human answer applied to a draft field.
type IntakeClarification struct {
	Field string `json:"field"`
	Value string `json:"value"`
}

// ApplyIntakeClarification fills one pending (or existing) draft field and
// recomputes the pending list. Unknown fields or blank answers are rejected
// without modifying the draft; the draft is never filled with guessed data.
func ApplyIntakeClarification(result IntakeDraftResult, req IntakeClarification) (IntakeDraftResult, []string) {
	if !result.Available {
		return result, []string{"AI 入口处于降级态，不能补充草稿"}
	}
	field := strings.TrimSpace(req.Field)
	value := strings.TrimSpace(req.Value)
	if field == "" {
		return result, []string{"澄清字段不能为空"}
	}
	if value == "" {
		return result, []string{"澄清内容不能为空"}
	}
	updated := result
	updated.L0.NFRs = append([]NFRDraft{}, result.L0.NFRs...)
	updated.Story.Acceptance = append([]GWTDraft{}, result.Story.Acceptance...)
	updated.Story.KeyStates = append([]KeyStateDraft{}, result.Story.KeyStates...)
	updated.Labels = append([]string{}, result.Labels...)

	switch {
	case field == "title" || field == "l0.title":
		updated.L0.Title = confirmedField(value)
	case field == "goal" || field == "l0.goal":
		updated.L0.Goal = confirmedField(value)
	case field == "scope" || field == "l0.scope":
		updated.L0.Scope = confirmedField(value)
	case field == "exclusions" || field == "l0.exclusions":
		updated.L0.Exclusions = confirmedField(value)
	case field == "success" || field == "l0.success":
		updated.L0.SuccessMetrics = confirmedField(value)
	case field == "provenance" || field == "l0.provenance":
		updated.L0.Provenance = confirmedField(value)
	case field == "project":
		updated.ProjectID = value
		updated.ProjectTitle = ""
		updated.ProjectPending = false
	case field == "source":
		updated.Source = value
		updated.Labels = []string{"需求", "来源:" + value}
	case field == "storyTitle" || field == "story.title":
		updated.Story.Title = confirmedField(value)
	case strings.HasPrefix(field, "nfr:"):
		name := strings.TrimSpace(strings.TrimPrefix(field, "nfr:"))
		index := -1
		for i, nfr := range updated.L0.NFRs {
			if nfr.Name == name {
				index = i
				break
			}
		}
		if index < 0 {
			return result, []string{"未知的 NFR 字段：" + name}
		}
		updated.L0.NFRs[index] = NFRDraft{Name: name, Value: value, Pending: false}
	case strings.HasPrefix(field, "gwt:"):
		parts := strings.SplitN(strings.TrimPrefix(field, "gwt:"), ":", 2)
		if len(parts) != 2 {
			return result, []string{"GWT 澄清字段格式应为 gwt:<id>:given|when|then"}
		}
		id := strings.ToUpper(strings.TrimSpace(parts[0]))
		part := strings.ToLower(strings.TrimSpace(parts[1]))
		index := -1
		for i, gwt := range updated.Story.Acceptance {
			if gwt.ID == id {
				index = i
				break
			}
		}
		if index < 0 || (part != "given" && part != "when" && part != "then") {
			return result, []string{"未知的 GWT 澄清字段：" + field}
		}
		switch part {
		case "given":
			updated.Story.Acceptance[index].Given = confirmedField(value)
		case "when":
			updated.Story.Acceptance[index].When = confirmedField(value)
		case "then":
			updated.Story.Acceptance[index].Then = confirmedField(value)
		}
	case strings.HasPrefix(field, "state:"):
		name := strings.TrimSpace(strings.TrimPrefix(field, "state:"))
		index := -1
		for i, state := range updated.Story.KeyStates {
			if state.Name == name {
				index = i
				break
			}
		}
		if index < 0 {
			return result, []string{"未知的关键状态：" + name}
		}
		updated.Story.KeyStates[index] = KeyStateDraft{Name: name, Value: value, Pending: false}
	default:
		return result, []string{"未知的澄清字段：" + field}
	}
	updated.Pending = draftPendingLabels(updated)
	return updated, nil
}

// IntakeDraftMarkdown renders the draft as the issue/PRD hand-off text; every
// pending field is rendered as 「待确认」.
func IntakeDraftMarkdown(result IntakeDraftResult) string {
	if !result.Available {
		return ""
	}
	lines := []string{
		fmt.Sprintf("## L0 包需求：%s", result.L0.Title.Value),
		"",
		fmt.Sprintf("- 目标：%s", result.L0.Goal.Value),
		fmt.Sprintf("- 范围：%s", result.L0.Scope.Value),
		fmt.Sprintf("- 排除项：%s", result.L0.Exclusions.Value),
		fmt.Sprintf("- 可衡量成功标准：%s", result.L0.SuccessMetrics.Value),
		fmt.Sprintf("- 来源溯源：%s", result.L0.Provenance.Value),
		"- NFR 六项：",
	}
	for _, nfr := range result.L0.NFRs {
		lines = append(lines, fmt.Sprintf("  - %s：%s", nfr.Name, nfr.Value))
	}
	lines = append(lines, "", fmt.Sprintf("## L1 Story：%s", result.Story.Title.Value), "", "### 验收标准")
	for _, gwt := range result.Story.Acceptance {
		lines = append(lines, fmt.Sprintf("- %s：Given %s When %s Then %s", gwt.ID, gwt.Given.Value, gwt.When.Value, gwt.Then.Value))
	}
	lines = append(lines, "", "### 关键状态")
	for _, state := range result.Story.KeyStates {
		lines = append(lines, fmt.Sprintf("- %s：%s", state.Name, state.Value))
	}
	lines = append(lines, "", fmt.Sprintf("- 通道：%s", result.Channel))
	return strings.Join(lines, "\n")
}
