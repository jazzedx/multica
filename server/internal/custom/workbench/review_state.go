package workbench

import (
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/multica-ai/multica/server/internal/custom/knowledgebase"
)

// Review-state constants mirror the pure rules in
// packages/custom-requirements/cockpit/research/review-model.ts. The server
// validates, deduplicates and allocates IDs; it never redefines the merge or
// diff rules the frontend already applies before submitting an extraction.
const (
	reviewStatusPending        = "待审核"
	reviewStatusAccepted       = "已接受"
	reviewStatusModified       = "已修改接受"
	reviewStatusRejected       = "已驳回"
	reviewStatusMarkedConflict = "已标记冲突"

	reviewActionAccepted       = "accepted"
	reviewActionModified       = "modified"
	reviewActionRejected       = "rejected"
	reviewActionMarkedConflict = "marked_conflict"
	reviewActionArbitrated     = "arbitrated"

	reviewDecisionKeepExisting  = "keep_existing"
	reviewDecisionAdoptNew      = "adopt_new"
	reviewDecisionMergeBranch   = "merge_branch"
	reviewDecisionDeferCustomer = "defer_customer"

	reviewDiffTitle        = "title"
	reviewDiffContent      = "content"
	reviewDiffKeyPoints    = "keyPoints"
	reviewDiffDetails      = "details"
	reviewDiffEvidenceRefs = "evidenceRefs"
	reviewDiffSecondary    = "secondaryType"
	reviewDiffFlowStage    = "flowStage"

	reviewMaxCandidates      = 200
	reviewMaxProposals       = 200
	reviewMaxRecords         = 500
	reviewMaxDecided         = 200
	reviewMaxTitleRunes      = 500
	reviewMaxContentRunes    = 8000
	reviewMaxQuoteRunes      = 500
	reviewMaxDetailsRunes    = 4000
	reviewMaxRefList         = 100
	reviewMaxKnowledgeWrites = 20
)

// ReviewCounters tracks the highest allocated numeric suffix per entity.
type ReviewCounters struct {
	Candidate int `json:"candidate"`
	Proposal  int `json:"proposal"`
	Record    int `json:"record"`
}

// CandidateFact is one extracted candidate fact from a material.
type CandidateFact struct {
	ID             string `json:"id"`
	MaterialID     string `json:"materialId"`
	Anchor         string `json:"anchor"`
	EvidenceRef    string `json:"evidenceRef"`
	Quote          string `json:"quote"`
	Category       string `json:"category"`
	SecondaryType  string `json:"secondaryType,omitempty"`
	FlowStage      string `json:"flowStage,omitempty"`
	Title          string `json:"title"`
	Content        string `json:"content"`
	Confidence     string `json:"confidence"`
	ConflictWith   string `json:"conflictWith,omitempty"`
	ConflictReason string `json:"conflictReason,omitempty"`
	CreatedAt      string `json:"createdAt"`
	Fingerprint    string `json:"fingerprint"`
}

// ProposalTarget names the knowledge entry a proposal would create or update.
type ProposalTarget struct {
	Kind        string `json:"kind"`
	CategoryKey string `json:"categoryKey"`
	EntryID     string `json:"entryId,omitempty"`
	DocID       string `json:"docId,omitempty"`
	Title       string `json:"title,omitempty"`
}

// ProposalProposed is the page-level content the proposal prepares to write.
type ProposalProposed struct {
	Title         string   `json:"title"`
	Content       string   `json:"content"`
	KeyPoints     []string `json:"keyPoints"`
	Details       string   `json:"details"`
	EvidenceRefs  []string `json:"evidenceRefs"`
	SecondaryType string   `json:"secondaryType,omitempty"`
	FlowStage     string   `json:"flowStage,omitempty"`
}

// ProposalQuote is one source quote backing a proposal.
type ProposalQuote struct {
	Quote       string `json:"quote"`
	EvidenceRef string `json:"evidenceRef"`
}

// ProposalSource groups one material's quotes.
type ProposalSource struct {
	MaterialID string          `json:"materialId"`
	Quotes     []ProposalQuote `json:"quotes"`
}

// ConflictSnapshot is one side of a conflict proposal.
type ConflictSnapshot struct {
	EntryID      string   `json:"entryId,omitempty"`
	Title        string   `json:"title"`
	Content      string   `json:"content"`
	EvidenceRefs []string `json:"evidenceRefs"`
}

// ProposalConflict captures both sides of a conflicting claim.
type ProposalConflict struct {
	Existing ConflictSnapshot `json:"existing"`
	Incoming ConflictSnapshot `json:"incoming"`
	Reason   string           `json:"reason"`
}

// DiffLine is one added or removed field diff line.
type DiffLine struct {
	Field        string   `json:"field"`
	Text         string   `json:"text"`
	EvidenceRefs []string `json:"evidenceRefs"`
}

// ProposalDiff is the reviewable before/after diff.
type ProposalDiff struct {
	Added   []DiffLine `json:"added"`
	Removed []DiffLine `json:"removed"`
}

// ChangeProposal is one merged page-level review proposal.
type ChangeProposal struct {
	ID                string            `json:"id"`
	Target            ProposalTarget    `json:"target"`
	Kind              string            `json:"kind"`
	CandidateIDs      []string          `json:"candidateIds"`
	Sources           []ProposalSource  `json:"sources"`
	Diff              ProposalDiff      `json:"diff"`
	Proposed          ProposalProposed  `json:"proposed"`
	Status            string            `json:"status"`
	RequiresReconfirm bool              `json:"requiresReconfirm"`
	Conflict          *ProposalConflict `json:"conflict,omitempty"`
	Fingerprint       string            `json:"fingerprint"`
}

// ReviewRecord is one persisted review/arbitration decision.
type ReviewRecord struct {
	ID              string `json:"id"`
	ProposalID      string `json:"proposalId"`
	Action          string `json:"action"`
	EntryID         string `json:"entryId"`
	Actor           string `json:"actor"`
	At              string `json:"at"`
	Note            string `json:"note"`
	DecisionCode    string `json:"decisionCode,omitempty"`
	FollowUpEntryID string `json:"followUpEntryId,omitempty"`
}

// ReviewState is the complete server-persisted review document for a project.
type ReviewState struct {
	Version             int              `json:"version"`
	Candidates          []CandidateFact  `json:"candidates"`
	Proposals           []ChangeProposal `json:"proposals"`
	Records             []ReviewRecord   `json:"records"`
	DecidedFingerprints []string         `json:"decidedFingerprints"`
	Counters            ReviewCounters   `json:"counters"`
}

// EmptyReviewState returns the zero-document shape stored by a project with no
// review activity yet.
func EmptyReviewState() ReviewState {
	state := ReviewState{Version: 1}
	normalizeReviewState(&state)
	return state
}

// ParseReviewState parses a stored JSONB review document leniently: unknown
// fields are ignored, missing collections become empty and the document
// version is pinned to 1.
func ParseReviewState(raw []byte) (ReviewState, error) {
	state := EmptyReviewState()
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" || trimmed == "null" {
		return state, nil
	}
	if err := json.Unmarshal([]byte(trimmed), &state); err != nil {
		return ReviewState{}, fmt.Errorf("parse review state: %w", err)
	}
	normalizeReviewState(&state)
	return state, nil
}

// MarshalReviewState serializes a normalized review document.
func MarshalReviewState(state ReviewState) ([]byte, error) {
	normalizeReviewState(&state)
	return json.Marshal(state)
}

func normalizeReviewState(state *ReviewState) {
	state.Version = 1
	if state.Candidates == nil {
		state.Candidates = []CandidateFact{}
	}
	if state.Proposals == nil {
		state.Proposals = []ChangeProposal{}
	}
	if state.Records == nil {
		state.Records = []ReviewRecord{}
	}
	if state.DecidedFingerprints == nil {
		state.DecidedFingerprints = []string{}
	}
	if state.Counters.Candidate < 0 {
		state.Counters.Candidate = 0
	}
	if state.Counters.Proposal < 0 {
		state.Counters.Proposal = 0
	}
	if state.Counters.Record < 0 {
		state.Counters.Record = 0
	}
	for i := range state.Proposals {
		proposal := &state.Proposals[i]
		if proposal.CandidateIDs == nil {
			proposal.CandidateIDs = []string{}
		}
		if proposal.Sources == nil {
			proposal.Sources = []ProposalSource{}
		}
		for j := range proposal.Sources {
			if proposal.Sources[j].Quotes == nil {
				proposal.Sources[j].Quotes = []ProposalQuote{}
			}
		}
		if proposal.Diff.Added == nil {
			proposal.Diff.Added = []DiffLine{}
		}
		if proposal.Diff.Removed == nil {
			proposal.Diff.Removed = []DiffLine{}
		}
		for j := range proposal.Diff.Added {
			if proposal.Diff.Added[j].EvidenceRefs == nil {
				proposal.Diff.Added[j].EvidenceRefs = []string{}
			}
		}
		for j := range proposal.Diff.Removed {
			if proposal.Diff.Removed[j].EvidenceRefs == nil {
				proposal.Diff.Removed[j].EvidenceRefs = []string{}
			}
		}
		if proposal.Proposed.KeyPoints == nil {
			proposal.Proposed.KeyPoints = []string{}
		}
		if proposal.Proposed.EvidenceRefs == nil {
			proposal.Proposed.EvidenceRefs = []string{}
		}
		if proposal.Conflict != nil {
			if proposal.Conflict.Existing.EvidenceRefs == nil {
				proposal.Conflict.Existing.EvidenceRefs = []string{}
			}
			if proposal.Conflict.Incoming.EvidenceRefs == nil {
				proposal.Conflict.Incoming.EvidenceRefs = []string{}
			}
		}
	}
}

// ExtractionCounters carries the caller's next-number hints for one batch.
type ExtractionCounters struct {
	Candidate int `json:"candidate"`
	Proposal  int `json:"proposal"`
}

// ExtractionInput is the request for POST .../research-review/extractions.
type ExtractionInput struct {
	BaseRevision *int64             `json:"baseRevision"`
	MaterialID   string             `json:"materialId"`
	Candidates   []CandidateFact    `json:"candidates"`
	Proposals    []ChangeProposal   `json:"proposals"`
	Counters     ExtractionCounters `json:"counters"`
}

// ExtractionResult reports how many candidates/proposals were applied or
// skipped as duplicates.
type ExtractionResult struct {
	Candidates        int `json:"candidates"`
	Proposals         int `json:"proposals"`
	SkippedCandidates int `json:"skippedCandidates"`
	SkippedProposals  int `json:"skippedProposals"`
}

// ReviewEdited carries optional replacement fields for a modified acceptance.
type ReviewEdited struct {
	Title         *string   `json:"title"`
	Content       *string   `json:"content"`
	KeyPoints     *[]string `json:"keyPoints"`
	Details       *string   `json:"details"`
	EvidenceRefs  *[]string `json:"evidenceRefs"`
	SecondaryType *string   `json:"secondaryType"`
	FlowStage     *string   `json:"flowStage"`
}

// ReviewKnowledgeWrite is one knowledge-entry write executed in the decision's
// database transaction through knowledgebase.WriteEntries.
type ReviewKnowledgeWrite struct {
	CategoryKey      string                              `json:"categoryKey"`
	DocID            string                              `json:"docId"`
	BaseRevision     *int64                              `json:"baseRevision"`
	Action           string                              `json:"action"`
	Entry            *knowledgebase.KnowledgeEntryInput  `json:"entry"`
	Entries          []knowledgebase.KnowledgeEntryInput `json:"entries"`
	EntryID          string                              `json:"entryId"`
	Decision         string                              `json:"decision"`
	DecisionCode     string                              `json:"decisionCode"`
	ConfirmOverwrite bool                                `json:"confirmOverwrite"`
	Message          string                              `json:"message"`
}

// DecisionInput is the request for POST .../research-review/decisions.
type DecisionInput struct {
	BaseRevision    *int64                 `json:"baseRevision"`
	ProposalID      string                 `json:"proposalId"`
	Action          string                 `json:"action"`
	Edited          *ReviewEdited          `json:"edited"`
	Note            string                 `json:"note"`
	DecisionCode    string                 `json:"decisionCode"`
	FollowUpEntryID string                 `json:"followUpEntryId"`
	KnowledgeWrites []ReviewKnowledgeWrite `json:"knowledgeWrites"`
	WrittenEntryIDs []string               `json:"-"`
}

// LegacyImportInput is the request for POST .../research-review/legacy-import.
type LegacyImportInput struct {
	BaseRevision *int64       `json:"baseRevision"`
	Store        *ReviewState `json:"store"`
}

// LegacyImportResult reports the merged counts for a legacy import.
type LegacyImportResult struct {
	Candidates int `json:"candidates"`
	Proposals  int `json:"proposals"`
	Records    int `json:"records"`
	Skipped    int `json:"skipped"`
}

// ReviewActor identifies the server-resolved human acting on the review queue.
type ReviewActor struct {
	Type  string
	ID    string
	Name  string
	Human bool
}

// ReviewDocument is the persisted review document returned to clients.
type ReviewDocument struct {
	ProjectID     string
	Revision      int64
	UpdatedAt     time.Time
	UpdatedByType string
	UpdatedByID   string
	Store         ReviewState
}

// Review errors mapped to HTTP responses by the handler.
var (
	ErrReviewRevisionConflict   = errors.New("review revision conflict")
	ErrReviewProposalNotFound   = errors.New("review proposal not found")
	ErrReviewProposalNotPending = errors.New("review proposal is not pending")
)

// ReviewRevisionConflictError carries the current revision for 409 responses.
type ReviewRevisionConflictError struct {
	CurrentRevision int64
}

func (e *ReviewRevisionConflictError) Error() string { return ErrReviewRevisionConflict.Error() }

// Unwrap lets errors.Is(err, ErrReviewRevisionConflict) match.
func (e *ReviewRevisionConflictError) Unwrap() error { return ErrReviewRevisionConflict }

// ReviewValidationError is a 400 request validation failure.
type ReviewValidationError struct {
	Message string
}

func (e *ReviewValidationError) Error() string { return e.Message }

func validationError(format string, args ...any) error {
	return &ReviewValidationError{Message: fmt.Sprintf(format, args...)}
}

func reviewStatusForAction(action, decisionCode string) string {
	switch action {
	case reviewActionAccepted:
		return reviewStatusAccepted
	case reviewActionModified:
		return reviewStatusModified
	case reviewActionRejected:
		return reviewStatusRejected
	case reviewActionMarkedConflict:
		return reviewStatusMarkedConflict
	case reviewActionArbitrated:
		if decisionCode == reviewDecisionDeferCustomer {
			return reviewStatusMarkedConflict
		}
		return reviewStatusAccepted
	default:
		return reviewStatusPending
	}
}

func isValidReviewAction(action string) bool {
	switch action {
	case reviewActionAccepted, reviewActionModified, reviewActionRejected, reviewActionMarkedConflict, reviewActionArbitrated:
		return true
	default:
		return false
	}
}

func isValidDecisionCode(code string) bool {
	switch code {
	case reviewDecisionKeepExisting, reviewDecisionAdoptNew, reviewDecisionMergeBranch, reviewDecisionDeferCustomer:
		return true
	default:
		return false
	}
}

func isKnownProposalStatus(status string) bool {
	switch status {
	case reviewStatusPending, reviewStatusAccepted, reviewStatusModified, reviewStatusRejected, reviewStatusMarkedConflict:
		return true
	default:
		return false
	}
}

func isValidDiffField(field string) bool {
	switch field {
	case reviewDiffTitle, reviewDiffContent, reviewDiffKeyPoints, reviewDiffDetails, reviewDiffEvidenceRefs, reviewDiffSecondary, reviewDiffFlowStage:
		return true
	default:
		return false
	}
}

func checkRunes(field, value string, limit int) error {
	if utf8.RuneCountInString(value) > limit {
		return validationError("%s exceeds %d characters", field, limit)
	}
	return nil
}

func checkStringList(field string, list []string, maxItems, itemLimit int) error {
	if len(list) > maxItems {
		return validationError("%s exceeds %d items", field, maxItems)
	}
	for _, item := range list {
		if itemLimit > 0 && utf8.RuneCountInString(item) > itemLimit {
			return validationError("%s item exceeds %d characters", field, itemLimit)
		}
	}
	return nil
}

func validateProposalShape(proposal ChangeProposal, requirePending bool) error {
	if strings.TrimSpace(proposal.ID) == "" && requirePending {
		return validationError("proposal id is required")
	}
	if proposal.Kind != "update" && proposal.Kind != "new" && proposal.Kind != "conflict" {
		return validationError("unknown proposal kind: %s", proposal.Kind)
	}
	if proposal.Target.Kind != "update" && proposal.Target.Kind != "new" {
		return validationError("unknown proposal target kind: %s", proposal.Target.Kind)
	}
	if strings.TrimSpace(proposal.Target.CategoryKey) == "" {
		return validationError("proposal target categoryKey is required")
	}
	if requirePending && proposal.Status != reviewStatusPending {
		return validationError("extraction only accepts pending proposals")
	}
	if !isKnownProposalStatus(proposal.Status) {
		return validationError("unknown proposal status: %s", proposal.Status)
	}
	if err := checkRunes("proposal title", proposal.Proposed.Title, reviewMaxTitleRunes); err != nil {
		return err
	}
	if err := checkRunes("proposal content", proposal.Proposed.Content, reviewMaxContentRunes); err != nil {
		return err
	}
	if err := checkRunes("proposal details", proposal.Proposed.Details, reviewMaxDetailsRunes); err != nil {
		return err
	}
	if err := checkStringList("proposal keyPoints", proposal.Proposed.KeyPoints, reviewMaxRefList, reviewMaxTitleRunes); err != nil {
		return err
	}
	if err := checkStringList("proposal evidenceRefs", proposal.Proposed.EvidenceRefs, reviewMaxRefList, 300); err != nil {
		return err
	}
	if len(proposal.CandidateIDs) > reviewMaxRefList {
		return validationError("proposal candidateIds exceeds %d items", reviewMaxRefList)
	}
	if len(proposal.Sources) > reviewMaxCandidates {
		return validationError("proposal sources exceeds %d items", reviewMaxCandidates)
	}
	for _, source := range proposal.Sources {
		if len(source.Quotes) > reviewMaxCandidates {
			return validationError("proposal quotes exceeds %d items", reviewMaxCandidates)
		}
		for _, quote := range source.Quotes {
			if err := checkRunes("proposal quote", quote.Quote, reviewMaxQuoteRunes); err != nil {
				return err
			}
		}
	}
	lines := make([]DiffLine, 0, len(proposal.Diff.Added)+len(proposal.Diff.Removed))
	lines = append(lines, proposal.Diff.Added...)
	lines = append(lines, proposal.Diff.Removed...)
	for _, line := range lines {
		if !isValidDiffField(line.Field) {
			return validationError("unknown diff field: %s", line.Field)
		}
		if err := checkRunes("diff line", line.Text, reviewMaxContentRunes); err != nil {
			return err
		}
	}
	return nil
}

func validateCandidateFact(candidate CandidateFact) error {
	if strings.TrimSpace(candidate.Title) == "" {
		return validationError("candidate title is required")
	}
	if err := checkRunes("candidate title", candidate.Title, reviewMaxTitleRunes); err != nil {
		return err
	}
	if err := checkRunes("candidate content", candidate.Content, reviewMaxContentRunes); err != nil {
		return err
	}
	if err := checkRunes("candidate quote", candidate.Quote, reviewMaxQuoteRunes); err != nil {
		return err
	}
	if candidate.Confidence != "" && candidate.Confidence != "高" && candidate.Confidence != "中" && candidate.Confidence != "低" {
		return validationError("unknown candidate confidence: %s", candidate.Confidence)
	}
	return nil
}

func validateExtractionInput(in ExtractionInput) error {
	if in.BaseRevision == nil || *in.BaseRevision < 0 {
		return validationError("baseRevision is required")
	}
	if len(in.Candidates) > reviewMaxCandidates {
		return validationError("candidates exceeds %d items", reviewMaxCandidates)
	}
	if len(in.Proposals) > reviewMaxProposals {
		return validationError("proposals exceeds %d items", reviewMaxProposals)
	}
	for _, candidate := range in.Candidates {
		if err := validateCandidateFact(candidate); err != nil {
			return err
		}
	}
	for _, proposal := range in.Proposals {
		if err := validateProposalShape(proposal, true); err != nil {
			return err
		}
	}
	return nil
}

func validateDecisionInput(in DecisionInput) error {
	if in.BaseRevision == nil || *in.BaseRevision < 0 {
		return validationError("baseRevision is required")
	}
	if strings.TrimSpace(in.ProposalID) == "" {
		return validationError("proposalId is required")
	}
	if !isValidReviewAction(in.Action) {
		return validationError("unknown review action: %s", in.Action)
	}
	if in.Action == reviewActionArbitrated {
		if !isValidDecisionCode(in.DecisionCode) {
			return validationError("decisionCode is required for arbitrated decisions")
		}
	} else if in.DecisionCode != "" {
		return validationError("decisionCode is only allowed for arbitrated decisions")
	}
	if (in.Action == reviewActionMarkedConflict || in.Action == reviewActionArbitrated) && strings.TrimSpace(in.Note) == "" {
		return validationError("note is required for this action")
	}
	if err := checkRunes("note", in.Note, 2000); err != nil {
		return err
	}
	if len(in.KnowledgeWrites) > reviewMaxKnowledgeWrites {
		return validationError("knowledgeWrites exceeds %d items", reviewMaxKnowledgeWrites)
	}
	for _, write := range in.KnowledgeWrites {
		if strings.TrimSpace(write.CategoryKey) == "" {
			return validationError("knowledge write categoryKey is required")
		}
		if strings.TrimSpace(write.Action) == "" {
			return validationError("knowledge write action is required")
		}
		if write.BaseRevision == nil || *write.BaseRevision < 0 {
			return validationError("knowledge write baseRevision is required")
		}
	}
	if in.Action == reviewActionRejected && len(in.KnowledgeWrites) > 0 {
		return validationError("rejected decisions must not write knowledge entries")
	}
	if in.Action != reviewActionModified && in.Edited != nil {
		return validationError("edited is only allowed for modified decisions")
	}
	if in.Action == reviewActionModified && in.Edited == nil {
		return validationError("edited fields are required for modified acceptance")
	}
	if in.Action == reviewActionArbitrated && in.DecisionCode == reviewDecisionDeferCustomer {
		followUp := strings.ToUpper(strings.TrimSpace(in.FollowUpEntryID))
		if followUp == "" {
			return validationError("defer_customer requires an open question follow-up entry id")
		}
		if !deferFollowUpWriteIDs(in)[followUp] {
			return validationError("defer_customer requires an open question follow-up write")
		}
	}
	return nil
}

// deferFollowUpWriteIDs returns the entry ids carried by open_question upsert
// writes in the request payload. It is available before WriteEntries runs so
// the pre-write validation never depends on WrittenEntryIDs.
func deferFollowUpWriteIDs(in DecisionInput) map[string]bool {
	ids := map[string]bool{}
	for _, write := range in.KnowledgeWrites {
		if strings.TrimSpace(write.CategoryKey) != "open_question" ||
			strings.TrimSpace(write.Action) != knowledgebase.WriteActionUpsert {
			continue
		}
		if write.Entry != nil {
			if id := strings.TrimSpace(write.Entry.ID); id != "" {
				ids[strings.ToUpper(id)] = true
			}
		}
		for _, entry := range write.Entries {
			if id := strings.TrimSpace(entry.ID); id != "" {
				ids[strings.ToUpper(id)] = true
			}
		}
	}
	return ids
}

func validateLegacyStore(store ReviewState) error {
	if len(store.Candidates) > reviewMaxCandidates*5 {
		return validationError("legacy candidates exceeds limit")
	}
	if len(store.Proposals) > reviewMaxProposals*5 {
		return validationError("legacy proposals exceeds limit")
	}
	if len(store.Records) > reviewMaxRecords*4 {
		return validationError("legacy records exceeds limit")
	}
	for _, candidate := range store.Candidates {
		if err := validateCandidateFact(candidate); err != nil {
			return err
		}
	}
	for _, proposal := range store.Proposals {
		if err := validateProposalShape(proposal, false); err != nil {
			return err
		}
	}
	for _, record := range store.Records {
		if !isValidReviewAction(record.Action) {
			return validationError("unknown record action: %s", record.Action)
		}
		if record.DecisionCode != "" && !isValidDecisionCode(record.DecisionCode) {
			return validationError("unknown record decisionCode: %s", record.DecisionCode)
		}
		if err := checkRunes("record note", record.Note, 2000); err != nil {
			return err
		}
	}
	return nil
}

func normalizeCandidateInput(fact CandidateFact, defaultMaterialID, now string) CandidateFact {
	fact.ID = strings.TrimSpace(fact.ID)
	fact.MaterialID = strings.TrimSpace(fact.MaterialID)
	if fact.MaterialID == "" {
		fact.MaterialID = strings.TrimSpace(defaultMaterialID)
	}
	if fact.MaterialID != "" {
		fact.MaterialID = strings.ToUpper(fact.MaterialID)
	}
	if fact.Confidence == "" {
		fact.Confidence = "中"
	}
	if strings.TrimSpace(fact.CreatedAt) == "" {
		fact.CreatedAt = now
	}
	if strings.TrimSpace(fact.Fingerprint) == "" {
		fact.Fingerprint = reviewCandidateFingerprint(fact)
	}
	return fact
}

func normalizeReviewTitle(title string) string {
	return strings.ToLower(strings.Join(strings.Fields(strings.TrimSpace(title)), " "))
}

func collapseReviewWhitespace(text string) string {
	return strings.Join(strings.Fields(strings.TrimSpace(text)), " ")
}

func truncateReviewRunes(text string, limit int) string {
	if utf8.RuneCountInString(text) <= limit {
		return text
	}
	runes := []rune(text)
	return string(runes[:limit])
}

func reviewCandidateFingerprint(fact CandidateFact) string {
	anchor := fact.Anchor
	if anchor == "" {
		anchor = "-"
	}
	return strings.Join([]string{
		strings.ToUpper(strings.TrimSpace(fact.MaterialID)),
		anchor,
		strings.TrimSpace(fact.Category),
		normalizeReviewTitle(fact.Title),
		truncateReviewRunes(collapseReviewWhitespace(fact.Content), 120),
	}, "|")
}

func reviewProposalFingerprint(proposal ChangeProposal, candidates map[string]CandidateFact) string {
	var targetKey string
	if proposal.Target.Kind == "update" {
		targetKey = "update:" + strings.ToUpper(strings.TrimSpace(proposal.Target.EntryID))
	} else {
		targetKey = "new:" + proposal.Target.CategoryKey + ":" + normalizeReviewTitle(proposal.Target.Title)
	}
	parts := make([]string, 0, len(proposal.CandidateIDs))
	for _, id := range proposal.CandidateIDs {
		if fact, ok := candidates[strings.ToUpper(strings.TrimSpace(id))]; ok && fact.Fingerprint != "" {
			parts = append(parts, fact.Fingerprint)
		} else {
			parts = append(parts, id)
		}
	}
	sort.Strings(parts)
	return targetKey + "|" + strings.Join(parts, ",")
}

func parseReviewIDNumber(id, prefix string) int {
	upper := strings.ToUpper(strings.TrimSpace(id))
	prefix = strings.ToUpper(prefix)
	if !strings.HasPrefix(upper, prefix+"-") {
		return 0
	}
	number, err := strconv.Atoi(upper[len(prefix)+1:])
	if err != nil || number < 0 {
		return 0
	}
	return number
}

func formatReviewID(prefix string, number int) string {
	return fmt.Sprintf("%s-%03d", prefix, number)
}

func allocateReviewID(prefix string, used map[string]bool, counter *int) string {
	for {
		*counter = *counter + 1
		id := formatReviewID(prefix, *counter)
		key := strings.ToUpper(id)
		if !used[key] {
			used[key] = true
			return id
		}
	}
}

func candidateMap(state ReviewState) map[string]CandidateFact {
	out := make(map[string]CandidateFact, len(state.Candidates))
	for _, fact := range state.Candidates {
		out[strings.ToUpper(strings.TrimSpace(fact.ID))] = fact
	}
	return out
}

func pruneReviewProposals(proposals []ChangeProposal) []ChangeProposal {
	pending := make([]ChangeProposal, 0, len(proposals))
	decided := make([]ChangeProposal, 0, len(proposals))
	for _, proposal := range proposals {
		if proposal.Status == reviewStatusPending {
			pending = append(pending, proposal)
		} else {
			decided = append(decided, proposal)
		}
	}
	if len(decided) > reviewMaxDecided {
		decided = decided[len(decided)-reviewMaxDecided:]
	}
	return append(pending, decided...)
}

func pruneReviewCandidates(candidates []CandidateFact, proposals []ChangeProposal) []CandidateFact {
	referenced := map[string]bool{}
	for _, proposal := range proposals {
		if proposal.Status != reviewStatusPending {
			continue
		}
		for _, id := range proposal.CandidateIDs {
			referenced[strings.ToUpper(strings.TrimSpace(id))] = true
		}
	}
	tailStart := len(candidates) - reviewMaxCandidates
	if tailStart < 0 {
		tailStart = 0
	}
	out := make([]CandidateFact, 0, len(candidates))
	for index, fact := range candidates {
		if referenced[strings.ToUpper(strings.TrimSpace(fact.ID))] || index >= tailStart {
			out = append(out, fact)
		}
	}
	return out
}

func pruneReviewRecords(records []ReviewRecord) []ReviewRecord {
	if len(records) > reviewMaxRecords {
		return records[len(records)-reviewMaxRecords:]
	}
	return records
}

// ApplyExtraction merges one extraction batch into the document: candidates
// are de-duplicated by fingerprint, conflicts remap to existing candidates,
// and pending proposals are added or updated under stable CP-NNN ids.
func (s *ReviewState) ApplyExtraction(in ExtractionInput, _ string, now time.Time) (ExtractionResult, error) {
	if err := validateExtractionInput(in); err != nil {
		return ExtractionResult{}, err
	}
	nowText := now.UTC().Format(time.RFC3339)
	result := ExtractionResult{}
	candidateByID := candidateMap(*s)
	existingByFingerprint := map[string]string{}
	for _, fact := range s.Candidates {
		if fact.Fingerprint != "" {
			existingByFingerprint[fact.Fingerprint] = fact.ID
		}
	}
	decided := map[string]bool{}
	for _, fp := range s.DecidedFingerprints {
		decided[fp] = true
	}
	usedCandidates := map[string]bool{}
	candidateCounter := s.Counters.Candidate
	if in.Counters.Candidate > candidateCounter {
		candidateCounter = in.Counters.Candidate
	}
	for _, fact := range s.Candidates {
		usedCandidates[strings.ToUpper(strings.TrimSpace(fact.ID))] = true
		if number := parseReviewIDNumber(fact.ID, "CF"); number > candidateCounter {
			candidateCounter = number
		}
	}
	oldToNewCandidate := map[string]string{}
	batchFingerprints := map[string]bool{}
	for _, raw := range in.Candidates {
		fact := normalizeCandidateInput(raw, in.MaterialID, nowText)
		originalID := strings.ToUpper(strings.TrimSpace(raw.ID))
		if existing, duplicate := existingByFingerprint[fact.Fingerprint]; duplicate || decided[fact.Fingerprint] || batchFingerprints[fact.Fingerprint] {
			result.SkippedCandidates++
			if originalID != "" {
				target := existing
				if target == "" {
					// A decided fingerprint with no stored candidate still needs a
					// stable mapping so proposals never point at an unallocated id.
					target = originalID
					existingByFingerprint[fact.Fingerprint] = target
				}
				oldToNewCandidate[originalID] = target
			}
			continue
		}
		chosen := fact.ID
		if chosen == "" || usedCandidates[strings.ToUpper(chosen)] {
			chosen = allocateReviewID("CF", usedCandidates, &candidateCounter)
		} else {
			usedCandidates[strings.ToUpper(chosen)] = true
			if number := parseReviewIDNumber(chosen, "CF"); number > candidateCounter {
				candidateCounter = number
			}
		}
		fact.ID = chosen
		s.Candidates = append(s.Candidates, fact)
		existingByFingerprint[fact.Fingerprint] = chosen
		batchFingerprints[fact.Fingerprint] = true
		if originalID != "" {
			oldToNewCandidate[originalID] = chosen
		}
		candidateByID[strings.ToUpper(chosen)] = fact
		result.Candidates++
	}

	usedProposals := map[string]bool{}
	proposalCounter := s.Counters.Proposal
	if in.Counters.Proposal > proposalCounter {
		proposalCounter = in.Counters.Proposal
	}
	pendingByID := map[string]int{}
	pendingByFingerprint := map[string]int{}
	for index, proposal := range s.Proposals {
		key := strings.ToUpper(strings.TrimSpace(proposal.ID))
		usedProposals[key] = true
		if number := parseReviewIDNumber(proposal.ID, "CP"); number > proposalCounter {
			proposalCounter = number
		}
		if proposal.Status == reviewStatusPending {
			pendingByID[key] = index
			if proposal.Fingerprint != "" {
				pendingByFingerprint[proposal.Fingerprint] = index
			}
		}
	}
	for _, raw := range in.Proposals {
		proposal := raw
		proposal.ID = strings.TrimSpace(proposal.ID)
		proposal.Status = reviewStatusPending
		remapped := make([]string, 0, len(proposal.CandidateIDs))
		for _, id := range proposal.CandidateIDs {
			key := strings.ToUpper(strings.TrimSpace(id))
			if mapped, ok := oldToNewCandidate[key]; ok {
				remapped = append(remapped, mapped)
			} else {
				remapped = append(remapped, id)
			}
		}
		proposal.CandidateIDs = remapped
		if strings.TrimSpace(proposal.Fingerprint) == "" {
			proposal.Fingerprint = reviewProposalFingerprint(proposal, candidateByID)
		}
		proposalKey := strings.ToUpper(proposal.ID)
		existingIndex, sameID := pendingByID[proposalKey]
		existingFP := ""
		if sameID {
			existingFP = s.Proposals[existingIndex].Fingerprint
		}
		if sameID && existingFP == proposal.Fingerprint {
			result.SkippedProposals++
			continue
		}
		if fingerprintIndex, duplicate := pendingByFingerprint[proposal.Fingerprint]; duplicate && (!sameID || fingerprintIndex != existingIndex) {
			result.SkippedProposals++
			continue
		}
		if sameID {
			proposal.ID = s.Proposals[existingIndex].ID
			if existingFP != "" && pendingByFingerprint[existingFP] == existingIndex {
				delete(pendingByFingerprint, existingFP)
			}
			s.Proposals[existingIndex] = proposal
			pendingByFingerprint[proposal.Fingerprint] = existingIndex
			result.Proposals++
			continue
		}
		chosen := proposal.ID
		if chosen == "" || usedProposals[strings.ToUpper(chosen)] {
			chosen = allocateReviewID("CP", usedProposals, &proposalCounter)
		} else {
			usedProposals[strings.ToUpper(chosen)] = true
			if number := parseReviewIDNumber(chosen, "CP"); number > proposalCounter {
				proposalCounter = number
			}
		}
		proposal.ID = chosen
		s.Proposals = append(s.Proposals, proposal)
		index := len(s.Proposals) - 1
		pendingByID[strings.ToUpper(chosen)] = index
		pendingByFingerprint[proposal.Fingerprint] = index
		result.Proposals++
	}

	s.Counters.Candidate = candidateCounter
	s.Counters.Proposal = proposalCounter
	s.Proposals = pruneReviewProposals(s.Proposals)
	s.Candidates = pruneReviewCandidates(s.Candidates, s.Proposals)
	s.Records = pruneReviewRecords(s.Records)
	normalizeReviewState(s)
	return result, nil
}

func editedProposedValue(proposal ProposalProposed, edited *ReviewEdited) ProposalProposed {
	merged := proposal
	if edited == nil {
		return merged
	}
	if edited.Title != nil {
		merged.Title = *edited.Title
	}
	if edited.Content != nil {
		merged.Content = *edited.Content
	}
	if edited.KeyPoints != nil {
		merged.KeyPoints = append([]string(nil), (*edited.KeyPoints)...)
	}
	if edited.Details != nil {
		merged.Details = *edited.Details
	}
	if edited.EvidenceRefs != nil {
		merged.EvidenceRefs = append([]string(nil), (*edited.EvidenceRefs)...)
	}
	if edited.SecondaryType != nil {
		merged.SecondaryType = *edited.SecondaryType
	}
	if edited.FlowStage != nil {
		merged.FlowStage = *edited.FlowStage
	}
	return merged
}

func entryIDForDecisionRecord(proposal ChangeProposal, writes []ReviewKnowledgeWrite, writtenEntryIDs []string) string {
	if strings.TrimSpace(proposal.Target.EntryID) != "" {
		return proposal.Target.EntryID
	}
	for _, write := range writes {
		if write.Entry != nil && strings.TrimSpace(write.Entry.ID) != "" {
			return strings.TrimSpace(write.Entry.ID)
		}
		for _, entry := range write.Entries {
			if strings.TrimSpace(entry.ID) != "" {
				return strings.TrimSpace(entry.ID)
			}
		}
		if strings.TrimSpace(write.EntryID) != "" {
			return strings.TrimSpace(write.EntryID)
		}
	}
	if len(writtenEntryIDs) > 0 {
		return writtenEntryIDs[0]
	}
	return ""
}

func knowledgeWriteEntryIDs(in DecisionInput) map[string]bool {
	ids := map[string]bool{}
	for _, id := range in.WrittenEntryIDs {
		if trimmed := strings.TrimSpace(id); trimmed != "" {
			ids[strings.ToUpper(trimmed)] = true
		}
	}
	for _, write := range in.KnowledgeWrites {
		if write.Entry != nil {
			if id := strings.TrimSpace(write.Entry.ID); id != "" {
				ids[strings.ToUpper(id)] = true
			}
		}
		for _, entry := range write.Entries {
			if id := strings.TrimSpace(entry.ID); id != "" {
				ids[strings.ToUpper(id)] = true
			}
		}
	}
	return ids
}

// ApplyDecision transitions one pending proposal and appends a review record
// carrying the server-resolved actor name and UTC timestamp.
func (s *ReviewState) ApplyDecision(in DecisionInput, actor string, now time.Time) (ReviewRecord, error) {
	if err := validateDecisionInput(in); err != nil {
		return ReviewRecord{}, err
	}
	proposalIndex := -1
	for index, proposal := range s.Proposals {
		if strings.EqualFold(strings.TrimSpace(proposal.ID), strings.TrimSpace(in.ProposalID)) {
			proposalIndex = index
			break
		}
	}
	if proposalIndex < 0 {
		return ReviewRecord{}, ErrReviewProposalNotFound
	}
	proposal := s.Proposals[proposalIndex]
	if proposal.Status != reviewStatusPending {
		return ReviewRecord{}, ErrReviewProposalNotPending
	}
	effectiveDecisionCode := ""
	if in.Action == reviewActionArbitrated {
		effectiveDecisionCode = in.DecisionCode
	}
	updated := proposal
	if in.Action == reviewActionModified {
		if in.Edited == nil {
			return ReviewRecord{}, validationError("edited fields are required for modified acceptance")
		}
		merged := editedProposedValue(proposal.Proposed, in.Edited)
		if strings.TrimSpace(merged.Title) == "" {
			return ReviewRecord{}, validationError("title is required")
		}
		if strings.TrimSpace(merged.Content) == "" {
			return ReviewRecord{}, validationError("content is required")
		}
		updated.Proposed = merged
	}
	updated.Status = reviewStatusForAction(in.Action, effectiveDecisionCode)
	s.Proposals[proposalIndex] = updated

	entryID := entryIDForDecisionRecord(proposal, in.KnowledgeWrites, in.WrittenEntryIDs)
	recordCounter := s.Counters.Record
	for _, record := range s.Records {
		if number := parseReviewIDNumber(record.ID, "RR"); number > recordCounter {
			recordCounter = number
		}
	}
	recordCounter++
	record := ReviewRecord{
		ID:         formatReviewID("RR", recordCounter),
		ProposalID: proposal.ID,
		Action:     in.Action,
		EntryID:    entryID,
		Actor:      strings.TrimSpace(actor),
		At:         now.UTC().Format(time.RFC3339),
		Note:       strings.TrimSpace(in.Note),
	}
	if effectiveDecisionCode != "" {
		record.DecisionCode = effectiveDecisionCode
	}
	if in.Action == reviewActionArbitrated && effectiveDecisionCode == reviewDecisionDeferCustomer {
		record.FollowUpEntryID = strings.TrimSpace(in.FollowUpEntryID)
	}
	s.Records = append(s.Records, record)
	s.Counters.Record = recordCounter

	decided := map[string]bool{}
	for _, fp := range s.DecidedFingerprints {
		if fp != "" {
			decided[fp] = true
		}
	}
	if !(in.Action == reviewActionArbitrated && effectiveDecisionCode == reviewDecisionDeferCustomer) {
		byID := candidateMap(*s)
		for _, id := range proposal.CandidateIDs {
			if fact, ok := byID[strings.ToUpper(strings.TrimSpace(id))]; ok && fact.Fingerprint != "" {
				decided[fact.Fingerprint] = true
			}
		}
	}
	s.DecidedFingerprints = make([]string, 0, len(decided))
	for fp := range decided {
		s.DecidedFingerprints = append(s.DecidedFingerprints, fp)
	}
	sort.Strings(s.DecidedFingerprints)

	s.Proposals = pruneReviewProposals(s.Proposals)
	s.Candidates = pruneReviewCandidates(s.Candidates, s.Proposals)
	s.Records = pruneReviewRecords(s.Records)
	normalizeReviewState(s)
	return record, nil
}

func legacyRecordSignature(record ReviewRecord, proposalID string) string {
	return strings.Join([]string{
		record.Action,
		strings.ToUpper(strings.TrimSpace(proposalID)),
		strings.TrimSpace(record.Actor),
		strings.TrimSpace(record.At),
		strings.TrimSpace(record.Note),
		strings.TrimSpace(record.DecisionCode),
	}, "\x00")
}

// MergeLegacy idempotently merges a browser's legacy localStorage ReviewStore
// into the document: candidates/decided proposals de-duplicate by fingerprint,
// records de-duplicate by decision signature, and colliding IDs are reissued.
func (s *ReviewState) MergeLegacy(legacy ReviewState, now time.Time) LegacyImportResult {
	normalizeReviewState(&legacy)
	result := LegacyImportResult{}
	usedCandidates := map[string]bool{}
	candidateCounter := s.Counters.Candidate
	if legacy.Counters.Candidate > candidateCounter {
		candidateCounter = legacy.Counters.Candidate
	}
	fingerprintToID := map[string]string{}
	for _, fact := range s.Candidates {
		usedCandidates[strings.ToUpper(strings.TrimSpace(fact.ID))] = true
		if number := parseReviewIDNumber(fact.ID, "CF"); number > candidateCounter {
			candidateCounter = number
		}
		if fact.Fingerprint != "" {
			fingerprintToID[fact.Fingerprint] = fact.ID
		}
	}
	candidateMapByID := map[string]CandidateFact{}
	oldCandToNew := map[string]string{}
	for _, raw := range legacy.Candidates {
		fact := normalizeCandidateInput(raw, "", now.UTC().Format(time.RFC3339))
		originalID := strings.ToUpper(strings.TrimSpace(raw.ID))
		if existing, duplicate := fingerprintToID[fact.Fingerprint]; duplicate {
			result.Skipped++
			if originalID != "" {
				oldCandToNew[originalID] = existing
			}
			continue
		}
		chosen := fact.ID
		if chosen == "" || usedCandidates[strings.ToUpper(chosen)] {
			chosen = allocateReviewID("CF", usedCandidates, &candidateCounter)
		} else {
			usedCandidates[strings.ToUpper(chosen)] = true
			if number := parseReviewIDNumber(chosen, "CF"); number > candidateCounter {
				candidateCounter = number
			}
		}
		fact.ID = chosen
		s.Candidates = append(s.Candidates, fact)
		fingerprintToID[fact.Fingerprint] = chosen
		candidateMapByID[strings.ToUpper(chosen)] = fact
		if originalID != "" {
			oldCandToNew[originalID] = chosen
		}
		result.Candidates++
	}

	for _, fact := range s.Candidates {
		if _, known := candidateMapByID[strings.ToUpper(strings.TrimSpace(fact.ID))]; !known {
			candidateMapByID[strings.ToUpper(strings.TrimSpace(fact.ID))] = fact
		}
	}
	usedProposals := map[string]bool{}
	proposalCounter := s.Counters.Proposal
	if legacy.Counters.Proposal > proposalCounter {
		proposalCounter = legacy.Counters.Proposal
	}
	pendingByFingerprint := map[string]string{}
	decidedByKey := map[string]string{}
	for _, proposal := range s.Proposals {
		usedProposals[strings.ToUpper(strings.TrimSpace(proposal.ID))] = true
		if number := parseReviewIDNumber(proposal.ID, "CP"); number > proposalCounter {
			proposalCounter = number
		}
		if proposal.Status == reviewStatusPending {
			if proposal.Fingerprint != "" {
				pendingByFingerprint[proposal.Fingerprint] = proposal.ID
			}
		} else {
			decidedByKey[proposal.Fingerprint+"|"+proposal.Status] = proposal.ID
		}
	}
	oldPropToNew := map[string]string{}
	for _, raw := range legacy.Proposals {
		proposal := raw
		proposal.ID = strings.TrimSpace(proposal.ID)
		originalID := strings.ToUpper(proposal.ID)
		remapped := make([]string, 0, len(proposal.CandidateIDs))
		for _, id := range proposal.CandidateIDs {
			key := strings.ToUpper(strings.TrimSpace(id))
			if mapped, ok := oldCandToNew[key]; ok {
				remapped = append(remapped, mapped)
			} else {
				remapped = append(remapped, id)
			}
		}
		proposal.CandidateIDs = remapped
		if strings.TrimSpace(proposal.Fingerprint) == "" {
			proposal.Fingerprint = reviewProposalFingerprint(proposal, candidateMapByID)
		}
		if proposal.Status == reviewStatusPending {
			if existing, duplicate := pendingByFingerprint[proposal.Fingerprint]; duplicate {
				result.Skipped++
				if originalID != "" {
					oldPropToNew[originalID] = existing
				}
				continue
			}
		} else if existing, duplicate := decidedByKey[proposal.Fingerprint+"|"+proposal.Status]; duplicate {
			result.Skipped++
			if originalID != "" {
				oldPropToNew[originalID] = existing
			}
			continue
		}
		chosen := proposal.ID
		if chosen == "" || usedProposals[strings.ToUpper(chosen)] {
			chosen = allocateReviewID("CP", usedProposals, &proposalCounter)
		} else {
			usedProposals[strings.ToUpper(chosen)] = true
			if number := parseReviewIDNumber(chosen, "CP"); number > proposalCounter {
				proposalCounter = number
			}
		}
		proposal.ID = chosen
		if originalID != "" {
			oldPropToNew[originalID] = chosen
		}
		s.Proposals = append(s.Proposals, proposal)
		if proposal.Status == reviewStatusPending {
			pendingByFingerprint[proposal.Fingerprint] = chosen
		} else {
			decidedByKey[proposal.Fingerprint+"|"+proposal.Status] = chosen
		}
		result.Proposals++
	}

	recordCounter := s.Counters.Record
	recordSignatures := map[string]bool{}
	for _, record := range s.Records {
		if number := parseReviewIDNumber(record.ID, "RR"); number > recordCounter {
			recordCounter = number
		}
		recordSignatures[legacyRecordSignature(record, record.ProposalID)] = true
	}
	for _, record := range legacy.Records {
		mappedProposal := record.ProposalID
		if mapped, ok := oldPropToNew[strings.ToUpper(strings.TrimSpace(record.ProposalID))]; ok {
			mappedProposal = mapped
		}
		record.ProposalID = mappedProposal
		signature := legacyRecordSignature(record, mappedProposal)
		if recordSignatures[signature] {
			result.Skipped++
			continue
		}
		recordCounter++
		record.ID = formatReviewID("RR", recordCounter)
		s.Records = append(s.Records, record)
		recordSignatures[signature] = true
		result.Records++
	}

	decided := map[string]bool{}
	for _, fp := range s.DecidedFingerprints {
		if fp != "" {
			decided[fp] = true
		}
	}
	for _, fp := range legacy.DecidedFingerprints {
		if fp != "" {
			decided[fp] = true
		}
	}
	s.DecidedFingerprints = make([]string, 0, len(decided))
	for fp := range decided {
		s.DecidedFingerprints = append(s.DecidedFingerprints, fp)
	}
	sort.Strings(s.DecidedFingerprints)

	s.Counters.Candidate = candidateCounter
	s.Counters.Proposal = proposalCounter
	s.Counters.Record = recordCounter
	s.Proposals = pruneReviewProposals(s.Proposals)
	s.Candidates = pruneReviewCandidates(s.Candidates, s.Proposals)
	s.Records = pruneReviewRecords(s.Records)
	normalizeReviewState(s)
	return result
}
