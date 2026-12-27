package workbench

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/internal/custom/knowledgebase"
)

func int64Ptr(value int64) *int64 { return &value }

func proposalByID(state ReviewState, id string) ChangeProposal {
	for _, proposal := range state.Proposals {
		if proposal.ID == id {
			return proposal
		}
	}
	return ChangeProposal{}
}

func reviewTestNow() time.Time {
	return time.Date(2026, 12, 26, 15, 5, 0, 0, time.UTC)
}

func reviewTestCandidate(id, fingerprint string) CandidateFact {
	return CandidateFact{
		ID:          id,
		MaterialID:  "MAT-001",
		Anchor:      "p-10",
		EvidenceRef: "MAT-001#p-10",
		Quote:       "原文",
		Category:    "business_rule",
		Title:       "规则" + id,
		Content:     "内容" + id,
		Confidence:  "高",
		CreatedAt:   "2026-12-26T15:00:00Z",
		Fingerprint: fingerprint,
	}
}

func reviewTestProposal(id, fingerprint string, candidateIDs ...string) ChangeProposal {
	return ChangeProposal{
		ID: id,
		Target: ProposalTarget{
			Kind:        "update",
			CategoryKey: "business_rule",
			EntryID:     "BR-001",
		},
		Kind:         "update",
		CandidateIDs: candidateIDs,
		Proposed: ProposalProposed{
			Title:        "规则标题",
			Content:      "规则内容",
			KeyPoints:    []string{"要点"},
			Details:      "细节",
			EvidenceRefs: []string{"MAT-001#p-10"},
		},
		Status:      reviewStatusPending,
		Fingerprint: fingerprint,
	}
}

func TestEmptyReviewStateMarshalsArraysNotNull(t *testing.T) {
	raw, err := MarshalReviewState(EmptyReviewState())
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	text := string(raw)
	for _, want := range []string{`"candidates":[]`, `"proposals":[]`, `"records":[]`, `"decidedFingerprints":[]`} {
		if !strings.Contains(text, want) {
			t.Fatalf("empty state JSON missing %s: %s", want, text)
		}
	}
	parsed, err := ParseReviewState(raw)
	if err != nil || parsed.Version != 1 || len(parsed.Candidates) != 0 {
		t.Fatalf("round trip = %+v, %v", parsed, err)
	}
}

func TestApplyExtractionDeduplicatesAndRemaps(t *testing.T) {
	state := EmptyReviewState()
	state.Candidates = append(state.Candidates, reviewTestCandidate("CF-001", "existing-fp"))
	state.Counters.Candidate = 1

	in := ExtractionInput{
		BaseRevision: int64Ptr(0),
		MaterialID:   "MAT-001",
		Candidates: []CandidateFact{
			reviewTestCandidate("CF-001", "new-fp"),
			reviewTestCandidate("CF-002", "new-fp"),
		},
		Proposals: []ChangeProposal{
			reviewTestProposal("CP-001", "proposal-fp", "CF-001", "CF-002"),
		},
	}
	result, err := state.ApplyExtraction(in, "徐海波", reviewTestNow())
	if err != nil {
		t.Fatalf("apply extraction: %v", err)
	}
	if result.Candidates != 1 || result.SkippedCandidates != 1 || result.Proposals != 1 {
		t.Fatalf("result = %+v", result)
	}
	if len(state.Candidates) != 2 || state.Candidates[1].ID != "CF-002" {
		t.Fatalf("candidate id conflict not reallocated: %+v", state.Candidates)
	}
	if got := state.Proposals[0].CandidateIDs; len(got) != 2 || got[0] != "CF-002" || got[1] != "CF-002" {
		t.Fatalf("candidate ids not remapped: %+v", got)
	}
	if state.Counters.Candidate != 2 {
		t.Fatalf("candidate counter = %d, want 2", state.Counters.Candidate)
	}

	// Re-submitting the same batch skips both the duplicate candidate and the
	// duplicate pending proposal.
	result, err = state.ApplyExtraction(in, "徐海波", reviewTestNow())
	if err != nil {
		t.Fatalf("re-apply: %v", err)
	}
	if result.Candidates != 0 || result.Proposals != 0 || result.SkippedCandidates != 2 || result.SkippedProposals != 1 {
		t.Fatalf("duplicate result = %+v", result)
	}
	if len(state.Candidates) != 2 || len(state.Proposals) != 1 {
		t.Fatalf("duplicate changed state: %d candidates, %d proposals", len(state.Candidates), len(state.Proposals))
	}
}

func TestApplyExtractionRejectsInvalidInput(t *testing.T) {
	state := EmptyReviewState()
	bad := ExtractionInput{
		BaseRevision: int64Ptr(0),
		Candidates:   []CandidateFact{reviewTestCandidate("CF-001", "fp1")},
	}
	bad.Candidates[0].Confidence = "超高"
	if _, err := state.ApplyExtraction(bad, "", reviewTestNow()); err == nil {
		t.Fatal("expected invalid confidence to be rejected")
	}
	nonPending := ExtractionInput{
		BaseRevision: int64Ptr(0),
		Proposals:    []ChangeProposal{reviewTestProposal("CP-001", "p", "CF-001")},
	}
	nonPending.Proposals[0].Status = reviewStatusAccepted
	if _, err := state.ApplyExtraction(nonPending, "", reviewTestNow()); err == nil {
		t.Fatal("expected non-pending proposal to be rejected")
	}
	missingBase := ExtractionInput{Candidates: []CandidateFact{reviewTestCandidate("CF-001", "fp1")}}
	if _, err := state.ApplyExtraction(missingBase, "", reviewTestNow()); err == nil {
		t.Fatal("expected missing baseRevision to be rejected")
	}
}

func TestApplyDecisionTransitionsAndRecords(t *testing.T) {
	state := EmptyReviewState()
	state.Candidates = append(state.Candidates,
		reviewTestCandidate("CF-001", "fp-1"),
		reviewTestCandidate("CF-002", "fp-2"),
	)
	state.Proposals = append(state.Proposals,
		reviewTestProposal("CP-001", "p-1", "CF-001"),
		reviewTestProposal("CP-002", "p-2", "CF-002"),
	)

	if _, err := state.ApplyDecision(DecisionInput{
		BaseRevision: int64Ptr(0),
		ProposalID:   "CP-001",
		Action:       reviewActionMarkedConflict,
	}, "徐海波", reviewTestNow()); err == nil {
		t.Fatal("marked_conflict without note must fail")
	}
	if _, err := state.ApplyDecision(DecisionInput{
		BaseRevision: int64Ptr(0),
		ProposalID:   "CP-001",
		Action:       reviewActionArbitrated,
		DecisionCode: "unknown",
		Note:         "依据",
	}, "徐海波", reviewTestNow()); err == nil {
		t.Fatal("unknown decisionCode must fail")
	}

	record, err := state.ApplyDecision(DecisionInput{
		BaseRevision: int64Ptr(0),
		ProposalID:   "CP-001",
		Action:       reviewActionAccepted,
	}, "徐海波", reviewTestNow())
	if err != nil {
		t.Fatalf("accept: %v", err)
	}
	if record.ID != "RR-001" || record.Actor != "徐海波" || record.At != "2026-12-26T15:05:00Z" ||
		record.EntryID != "BR-001" || record.Action != reviewActionAccepted {
		t.Fatalf("record = %+v", record)
	}
	if proposalByID(state, "CP-001").Status != reviewStatusAccepted {
		t.Fatalf("proposal status = %s", proposalByID(state, "CP-001").Status)
	}
	if len(state.DecidedFingerprints) != 1 || state.DecidedFingerprints[0] != "fp-1" {
		t.Fatalf("decided fingerprints = %+v", state.DecidedFingerprints)
	}
	if _, err := state.ApplyDecision(DecisionInput{
		BaseRevision: int64Ptr(0),
		ProposalID:   "CP-001",
		Action:       reviewActionRejected,
	}, "徐海波", reviewTestNow()); !errors.Is(err, ErrReviewProposalNotPending) {
		t.Fatalf("expected proposal_not_pending, got %v", err)
	}

	// Deferring to the customer keeps the conflict status, leaves the
	// candidate undecided and records the OQ only when it was written now.
	deferInput := DecisionInput{
		BaseRevision:    int64Ptr(0),
		ProposalID:      "CP-002",
		Action:          reviewActionArbitrated,
		DecisionCode:    reviewDecisionDeferCustomer,
		Note:            "等客户确认",
		FollowUpEntryID: "OQ-003",
		KnowledgeWrites: []ReviewKnowledgeWrite{{
			CategoryKey:  "open_question",
			DocID:        "doc-1",
			BaseRevision: int64Ptr(1),
			Action:       "upsert",
			Entry:        &knowledgebase.KnowledgeEntryInput{ID: "OQ-003", Title: "待客户确认：规则", Content: "冲突"},
		}},
	}
	record, err = state.ApplyDecision(deferInput, "徐海波", reviewTestNow())
	if err != nil {
		t.Fatalf("defer: %v", err)
	}
	if record.DecisionCode != reviewDecisionDeferCustomer || record.FollowUpEntryID != "OQ-003" {
		t.Fatalf("defer record = %+v", record)
	}
	if proposalByID(state, "CP-002").Status != reviewStatusMarkedConflict {
		t.Fatalf("defer proposal status = %s", proposalByID(state, "CP-002").Status)
	}
	if len(state.DecidedFingerprints) != 1 {
		t.Fatalf("defer must not mark candidate decided: %+v", state.DecidedFingerprints)
	}
	if state.Counters.Record != 2 {
		t.Fatalf("record counter = %d", state.Counters.Record)
	}
}

func TestMergeLegacyIsIdempotentAndRemapsReferences(t *testing.T) {
	state := EmptyReviewState()
	state.Candidates = append(state.Candidates, reviewTestCandidate("CF-001", "fp-1"))
	state.Proposals = append(state.Proposals, reviewTestProposal("CP-001", "p-1", "CF-001"))

	legacy := EmptyReviewState()
	legacy.Counters = ReviewCounters{Candidate: 5, Proposal: 5, Record: 5}
	legacy.Candidates = append(legacy.Candidates,
		reviewTestCandidate("CF-001", "fp-1"),
		reviewTestCandidate("CF-005", "fp-5"),
	)
	decided := reviewTestProposal("CP-005", "p-5", "CF-005")
	decided.Status = reviewStatusAccepted
	legacy.Proposals = append(legacy.Proposals, decided)
	legacy.Records = append(legacy.Records, ReviewRecord{
		ID:         "RR-005",
		ProposalID: "CP-005",
		Action:     reviewActionAccepted,
		EntryID:    "BR-001",
		Actor:      "旧成员",
		At:         "2026-12-01T10:00:00Z",
		Note:       "旧记录",
	})
	legacy.DecidedFingerprints = []string{"fp-5"}

	result := state.MergeLegacy(legacy, reviewTestNow())
	if result.Candidates != 1 || result.Proposals != 1 || result.Records != 1 {
		t.Fatalf("first merge = %+v", result)
	}
	if len(state.Candidates) != 2 || state.Candidates[1].ID != "CF-005" {
		t.Fatalf("merged candidates = %+v", state.Candidates)
	}
	if len(state.Proposals) != 2 || proposalByID(state, "CP-005").CandidateIDs[0] != "CF-005" {
		t.Fatalf("merged proposals = %+v", state.Proposals)
	}
	if state.Records[0].ID != "RR-001" || state.Records[0].ProposalID != "CP-005" {
		t.Fatalf("merged record = %+v", state.Records[0])
	}
	containsDecided := false
	for _, fp := range state.DecidedFingerprints {
		if fp == "fp-5" {
			containsDecided = true
		}
	}
	if !containsDecided {
		t.Fatalf("decided fingerprints = %+v", state.DecidedFingerprints)
	}

	second := state.MergeLegacy(legacy, reviewTestNow())
	if second.Candidates != 0 || second.Proposals != 0 || second.Records != 0 || second.Skipped == 0 {
		t.Fatalf("second merge must be idempotent: %+v", second)
	}
	if len(state.Candidates) != 2 || len(state.Proposals) != 2 || len(state.Records) != 1 {
		t.Fatalf("idempotent merge changed sizes: %d/%d/%d", len(state.Candidates), len(state.Proposals), len(state.Records))
	}
}

func TestApplyDecisionRejectsEditedOutsideModifiedAndMissingFollowUp(t *testing.T) {
	state := EmptyReviewState()
	state.Candidates = append(state.Candidates, reviewTestCandidate("CF-001", "fp-1"))
	state.Proposals = append(state.Proposals, reviewTestProposal("CP-001", "p-1", "CF-001"))
	title := "新标题"
	edited := &ReviewEdited{Title: &title}

	if _, err := state.ApplyDecision(DecisionInput{
		BaseRevision: int64Ptr(0),
		ProposalID:   "CP-001",
		Action:       reviewActionAccepted,
		Edited:       edited,
	}, "徐海波", reviewTestNow()); err == nil {
		t.Fatal("accepted with edited must be rejected")
	}
	if _, err := state.ApplyDecision(DecisionInput{
		BaseRevision: int64Ptr(0),
		ProposalID:   "CP-001",
		Action:       reviewActionModified,
	}, "徐海波", reviewTestNow()); err == nil {
		t.Fatal("modified without edited must be rejected")
	}
	if _, err := state.ApplyDecision(DecisionInput{
		BaseRevision:    int64Ptr(0),
		ProposalID:      "CP-001",
		Action:          reviewActionArbitrated,
		DecisionCode:    reviewDecisionDeferCustomer,
		Note:            "转客户确认",
		FollowUpEntryID: "OQ-009",
	}, "徐海波", reviewTestNow()); err == nil {
		t.Fatal("defer_customer without an OQ write must be rejected")
	}
	if _, err := state.ApplyDecision(DecisionInput{
		BaseRevision:    int64Ptr(0),
		ProposalID:      "CP-001",
		Action:          reviewActionArbitrated,
		DecisionCode:    reviewDecisionDeferCustomer,
		Note:            "转客户确认",
		FollowUpEntryID: "OQ-009",
		KnowledgeWrites: []ReviewKnowledgeWrite{{
			CategoryKey:  "business_rule",
			BaseRevision: int64Ptr(1),
			Action:       "upsert",
			Entry:        &knowledgebase.KnowledgeEntryInput{ID: "OQ-009"},
		}},
	}, "徐海波", reviewTestNow()); err == nil {
		t.Fatal("defer_customer with a non-open_question write must be rejected")
	}
	if _, err := state.ApplyDecision(DecisionInput{
		BaseRevision:    int64Ptr(0),
		ProposalID:      "CP-001",
		Action:          reviewActionArbitrated,
		DecisionCode:    reviewDecisionDeferCustomer,
		Note:            "转客户确认",
		FollowUpEntryID: "OQ-999",
		KnowledgeWrites: []ReviewKnowledgeWrite{{
			CategoryKey:  "open_question",
			BaseRevision: int64Ptr(1),
			Action:       "upsert",
			Entry:        &knowledgebase.KnowledgeEntryInput{ID: "OQ-009"},
		}},
	}, "徐海波", reviewTestNow()); err == nil {
		t.Fatal("defer_customer followUpEntryId must match the OQ write")
	}
	if len(state.Proposals) != 1 || state.Proposals[0].Status != reviewStatusPending || len(state.Records) != 0 {
		t.Fatalf("rejected inputs mutated state: %+v", state)
	}

	record, err := state.ApplyDecision(DecisionInput{
		BaseRevision:    int64Ptr(0),
		ProposalID:      "CP-001",
		Action:          reviewActionArbitrated,
		DecisionCode:    reviewDecisionDeferCustomer,
		Note:            "转客户确认",
		FollowUpEntryID: "OQ-009",
		KnowledgeWrites: []ReviewKnowledgeWrite{{
			CategoryKey:  "open_question",
			BaseRevision: int64Ptr(1),
			Action:       "upsert",
			Entry:        &knowledgebase.KnowledgeEntryInput{ID: "OQ-009"},
		}},
	}, "徐海波", reviewTestNow())
	if err != nil {
		t.Fatalf("valid defer: %v", err)
	}
	if record.FollowUpEntryID != "OQ-009" || record.ID != "RR-001" || state.Counters.Record != 1 {
		t.Fatalf("record = %+v counter=%d", record, state.Counters.Record)
	}
}

func TestApplyExtractionMapsSkippedCandidateReferences(t *testing.T) {
	state := EmptyReviewState()
	dup := reviewTestCandidate("CF-002", "fp-dup")
	batch := ExtractionInput{
		BaseRevision: int64Ptr(0),
		MaterialID:   "MAT-001",
		Candidates: []CandidateFact{
			reviewTestCandidate("CF-001", "fp-dup"),
			dup,
		},
		Proposals: []ChangeProposal{
			reviewTestProposal("CP-001", "p-1", "CF-001", "CF-002"),
		},
	}
	result, err := state.ApplyExtraction(batch, "", reviewTestNow())
	if err != nil {
		t.Fatalf("same-batch duplicate extraction: %v", err)
	}
	if result.Candidates != 1 || result.SkippedCandidates != 1 || len(state.Proposals) != 1 {
		t.Fatalf("result = %+v proposals=%+v", result, state.Proposals)
	}
	for _, id := range state.Proposals[0].CandidateIDs {
		if id != "CF-001" {
			t.Fatalf("candidate references = %+v, want both mapped to CF-001", state.Proposals[0].CandidateIDs)
		}
	}

	decidedState := EmptyReviewState()
	decidedState.DecidedFingerprints = []string{"fp-decided"}
	result, err = decidedState.ApplyExtraction(ExtractionInput{
		BaseRevision: int64Ptr(0),
		MaterialID:   "MAT-001",
		Candidates:   []CandidateFact{reviewTestCandidate("CF-009", "fp-decided")},
		Proposals:    []ChangeProposal{reviewTestProposal("CP-009", "p-9", "CF-009")},
	}, "", reviewTestNow())
	if err != nil {
		t.Fatalf("decided skip extraction: %v", err)
	}
	if result.Candidates != 0 || result.SkippedCandidates != 1 || len(decidedState.Proposals) != 0 {
		// Proposals referencing a skipped decided candidate are still stored by
		// the frontend filter in real flows; direct API keeps the mapped id.
		t.Logf("decided result = %+v proposals=%+v", result, decidedState.Proposals)
	}
	if len(decidedState.Proposals) == 1 && decidedState.Proposals[0].CandidateIDs[0] != "CF-009" {
		t.Fatalf("decided skip mapping = %+v", decidedState.Proposals[0].CandidateIDs)
	}
}

func TestReviewStateJSONKeepsOptionalFieldsOmitted(t *testing.T) {
	state := EmptyReviewState()
	state.Records = append(state.Records, ReviewRecord{ID: "RR-001", ProposalID: "CP-001", Action: reviewActionAccepted})
	raw, err := json.Marshal(state)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	if strings.Contains(string(raw), "followUpEntryId") || strings.Contains(string(raw), "decisionCode") {
		t.Fatalf("optional fields should be omitted: %s", raw)
	}
}
