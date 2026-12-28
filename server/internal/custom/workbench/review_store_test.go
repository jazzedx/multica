package workbench

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/custom/knowledgebase"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

type fakeReviewStorage struct {
	rows    map[string]db.ProjectResearchReview
	nowFunc func() time.Time
}

func newFakeReviewStorage() *fakeReviewStorage {
	return &fakeReviewStorage{rows: map[string]db.ProjectResearchReview{}}
}

func (f *fakeReviewStorage) key(workspaceID, projectID pgtype.UUID) string {
	return util.UUIDToString(workspaceID) + "|" + util.UUIDToString(projectID)
}

func (f *fakeReviewStorage) now() time.Time {
	if f.nowFunc != nil {
		return f.nowFunc().UTC()
	}
	return time.Date(2026, 12, 26, 15, 30, 0, 0, time.UTC)
}

func (f *fakeReviewStorage) GetProjectResearchReview(_ context.Context, arg db.GetProjectResearchReviewParams) (db.ProjectResearchReview, error) {
	row, ok := f.rows[f.key(arg.WorkspaceID, arg.ProjectID)]
	if !ok {
		return db.ProjectResearchReview{}, pgx.ErrNoRows
	}
	return row, nil
}

func (f *fakeReviewStorage) GetProjectResearchReviewForUpdate(ctx context.Context, arg db.GetProjectResearchReviewForUpdateParams) (db.ProjectResearchReview, error) {
	return f.GetProjectResearchReview(ctx, db.GetProjectResearchReviewParams{WorkspaceID: arg.WorkspaceID, ProjectID: arg.ProjectID})
}

func (f *fakeReviewStorage) InsertProjectResearchReview(_ context.Context, arg db.InsertProjectResearchReviewParams) (db.ProjectResearchReview, error) {
	key := f.key(arg.WorkspaceID, arg.ProjectID)
	if _, exists := f.rows[key]; exists {
		return db.ProjectResearchReview{}, pgx.ErrNoRows
	}
	now := f.now()
	row := db.ProjectResearchReview{
		WorkspaceID:   arg.WorkspaceID,
		ProjectID:     arg.ProjectID,
		Revision:      1,
		State:         append([]byte(nil), arg.State...),
		UpdatedByType: arg.UpdatedByType,
		UpdatedByID:   arg.UpdatedByID,
		CreatedAt:     pgtype.Timestamptz{Time: now, Valid: true},
		UpdatedAt:     pgtype.Timestamptz{Time: now, Valid: true},
	}
	f.rows[key] = row
	return row, nil
}

func (f *fakeReviewStorage) UpdateProjectResearchReview(_ context.Context, arg db.UpdateProjectResearchReviewParams) (db.ProjectResearchReview, error) {
	key := f.key(arg.WorkspaceID, arg.ProjectID)
	row, exists := f.rows[key]
	if !exists || row.Revision != arg.Revision {
		return db.ProjectResearchReview{}, pgx.ErrNoRows
	}
	row.Revision++
	row.State = append([]byte(nil), arg.State...)
	row.UpdatedByType = arg.UpdatedByType
	row.UpdatedByID = arg.UpdatedByID
	row.UpdatedAt = pgtype.Timestamptz{Time: f.now(), Valid: true}
	f.rows[key] = row
	return row, nil
}

func (f *fakeReviewStorage) DeleteProjectResearchReviewByProject(_ context.Context, arg db.DeleteProjectResearchReviewByProjectParams) error {
	delete(f.rows, f.key(arg.WorkspaceID, arg.ProjectID))
	return nil
}

// fakeReviewTxStore embeds a nil WriteStore; tests only exercise decisions
// with no knowledge writes or fail before WriteEntries is reached.
type fakeReviewTxStore struct {
	*fakeReviewStorage
	knowledgebase.WriteStore
}

func reviewTestUUIDs() (pgtype.UUID, pgtype.UUID) {
	return util.MustParseUUID("00000000-0000-0000-0000-000000000010"),
		util.MustParseUUID("00000000-0000-0000-0000-000000000020")
}

func reviewTestActor() ReviewActor {
	return ReviewActor{Type: "member", ID: "00000000-0000-0000-0000-000000000099", Name: "徐海波", Human: true}
}

func TestGetReviewDocumentEmptyIsRevisionZero(t *testing.T) {
	store := newFakeReviewStorage()
	workspaceID, projectID := reviewTestUUIDs()
	doc, err := GetReviewDocument(context.Background(), store, workspaceID, projectID)
	if err != nil {
		t.Fatalf("get: %v", err)
	}
	if doc.Revision != 0 || len(doc.Store.Candidates) != 0 || len(store.rows) != 0 {
		t.Fatalf("empty document = %+v rows=%d", doc, len(store.rows))
	}
}

func TestCommitReviewExtractionCreatesAndGuardsRevision(t *testing.T) {
	store := newFakeReviewStorage()
	workspaceID, projectID := reviewTestUUIDs()
	ctx := context.Background()
	input := ExtractionInput{
		BaseRevision: int64Ptr(0),
		MaterialID:   "MAT-001",
		Candidates:   []CandidateFact{reviewTestCandidate("CF-001", "fp-1")},
		Proposals:    []ChangeProposal{reviewTestProposal("CP-001", "p-1", "CF-001")},
	}
	doc, applied, err := CommitReviewExtraction(ctx, store, workspaceID, projectID, input, reviewTestActor(), reviewTestNow())
	if err != nil {
		t.Fatalf("extraction: %v", err)
	}
	if doc.Revision != 1 || applied.Candidates != 1 || applied.Proposals != 1 {
		t.Fatalf("doc=%+v applied=%+v", doc, applied)
	}
	if doc.UpdatedByID != reviewTestActor().ID || len(doc.Store.Candidates) != 1 {
		t.Fatalf("doc = %+v", doc)
	}

	stale := input
	stale.BaseRevision = int64Ptr(0)
	_, _, err = CommitReviewExtraction(ctx, store, workspaceID, projectID, stale, reviewTestActor(), reviewTestNow())
	var conflict *ReviewRevisionConflictError
	if !errors.As(err, &conflict) || conflict.CurrentRevision != 1 {
		t.Fatalf("stale revision error = %v, want conflict revision 1", err)
	}

	second := input
	second.BaseRevision = int64Ptr(1)
	doc, applied, err = CommitReviewExtraction(ctx, store, workspaceID, projectID, second, reviewTestActor(), reviewTestNow())
	if err != nil {
		t.Fatalf("second extraction: %v", err)
	}
	if doc.Revision != 2 || applied.Candidates != 0 || applied.Proposals != 0 ||
		applied.SkippedCandidates != 1 || applied.SkippedProposals != 1 {
		t.Fatalf("duplicate extraction = rev %d applied %+v", doc.Revision, applied)
	}
	if len(doc.Store.Candidates) != 1 || len(doc.Store.Proposals) != 1 {
		t.Fatalf("duplicate changed state: %+v", doc.Store)
	}
}

func TestCommitReviewExtractionRequiresBaseRevision(t *testing.T) {
	store := newFakeReviewStorage()
	workspaceID, projectID := reviewTestUUIDs()
	_, _, err := CommitReviewExtraction(context.Background(), store, workspaceID, projectID,
		ExtractionInput{MaterialID: "MAT-001"}, reviewTestActor(), reviewTestNow())
	var validation *ReviewValidationError
	if !errors.As(err, &validation) {
		t.Fatalf("expected validation error, got %v", err)
	}
}

func TestCommitReviewDecisionRejectAndGuards(t *testing.T) {
	store := newFakeReviewStorage()
	txStore := &fakeReviewTxStore{fakeReviewStorage: store}
	workspaceID, projectID := reviewTestUUIDs()
	ctx := context.Background()
	actor := reviewTestActor()

	if _, _, err := CommitReviewExtraction(ctx, store, workspaceID, projectID, ExtractionInput{
		BaseRevision: int64Ptr(0),
		Candidates:   []CandidateFact{reviewTestCandidate("CF-001", "fp-1")},
		Proposals:    []ChangeProposal{reviewTestProposal("CP-001", "p-1", "CF-001")},
	}, actor, reviewTestNow()); err != nil {
		t.Fatalf("setup extraction: %v", err)
	}

	nonHuman := actor
	nonHuman.Human = false
	if _, _, err := CommitReviewDecision(ctx, txStore, workspaceID, projectID, "项目", DecisionInput{
		BaseRevision: int64Ptr(1), ProposalID: "CP-001", Action: reviewActionRejected,
	}, nonHuman, reviewTestNow()); !errors.Is(err, ErrReviewHumanOnly) {
		t.Fatalf("non-human error = %v", err)
	}

	if _, _, err := CommitReviewDecision(ctx, txStore, workspaceID, projectID, "项目", DecisionInput{
		BaseRevision: int64Ptr(1), ProposalID: "CP-404", Action: reviewActionRejected,
	}, actor, reviewTestNow()); !errors.Is(err, ErrReviewProposalNotFound) {
		t.Fatalf("missing proposal error = %v", err)
	}

	if _, _, err := CommitReviewDecision(ctx, txStore, workspaceID, projectID, "项目", DecisionInput{
		BaseRevision: int64Ptr(0), ProposalID: "CP-001", Action: reviewActionRejected,
	}, actor, reviewTestNow()); !errors.As(err, new(*ReviewRevisionConflictError)) {
		t.Fatalf("stale revision error = %v", err)
	}

	doc, record, err := CommitReviewDecision(ctx, txStore, workspaceID, projectID, "项目", DecisionInput{
		BaseRevision: int64Ptr(1), ProposalID: "CP-001", Action: reviewActionRejected, Note: "依据不足",
	}, actor, reviewTestNow())
	if err != nil {
		t.Fatalf("reject: %v", err)
	}
	if doc.Revision != 2 || record.Action != reviewActionRejected || record.Note != "依据不足" ||
		record.Actor != actor.Name || record.ID != "RR-001" {
		t.Fatalf("reject doc=%+v record=%+v", doc, record)
	}
	if doc.Store.Proposals[0].Status != reviewStatusRejected || len(doc.Store.Records) != 1 {
		t.Fatalf("reject state = %+v", doc.Store)
	}

	if _, _, err := CommitReviewDecision(ctx, txStore, workspaceID, projectID, "项目", DecisionInput{
		BaseRevision: int64Ptr(2), ProposalID: "CP-001", Action: reviewActionRejected,
	}, actor, reviewTestNow()); !errors.Is(err, ErrReviewProposalNotPending) {
		t.Fatalf("second decision error = %v", err)
	}
}

func TestImportLegacyReviewMergesAndIsIdempotent(t *testing.T) {
	store := newFakeReviewStorage()
	workspaceID, projectID := reviewTestUUIDs()
	ctx := context.Background()
	legacy := EmptyReviewState()
	legacy.Candidates = []CandidateFact{reviewTestCandidate("CF-003", "fp-3")}
	decided := reviewTestProposal("CP-003", "p-3", "CF-003")
	decided.Status = reviewStatusAccepted
	legacy.Proposals = []ChangeProposal{decided}
	legacy.Records = []ReviewRecord{{
		ID: "RR-001", ProposalID: "CP-003", Action: reviewActionAccepted,
		EntryID: "BR-001", Actor: "旧成员", At: "2026-12-01T10:00:00Z",
	}}
	legacy.DecidedFingerprints = []string{"fp-3"}

	doc, imported, err := ImportLegacyReview(ctx, store, workspaceID, projectID, LegacyImportInput{
		BaseRevision: int64Ptr(0), Store: &legacy,
	}, reviewTestActor(), reviewTestNow())
	if err != nil {
		t.Fatalf("import: %v", err)
	}
	if imported.Candidates != 1 || imported.Proposals != 1 || imported.Records != 1 || doc.Revision != 1 {
		t.Fatalf("import doc=%+v result=%+v", doc, imported)
	}

	again := legacy
	doc, imported, err = ImportLegacyReview(ctx, store, workspaceID, projectID, LegacyImportInput{
		BaseRevision: int64Ptr(1), Store: &again,
	}, reviewTestActor(), reviewTestNow())
	if err != nil {
		t.Fatalf("re-import: %v", err)
	}
	if imported.Candidates != 0 || imported.Proposals != 0 || imported.Records != 0 || imported.Skipped == 0 {
		t.Fatalf("re-import result = %+v", imported)
	}
	if len(doc.Store.Candidates) != 1 || len(doc.Store.Proposals) != 1 || len(doc.Store.Records) != 1 {
		t.Fatalf("re-import duplicated: %+v", doc.Store)
	}

	_, _, err = ImportLegacyReview(ctx, store, workspaceID, projectID, LegacyImportInput{
		BaseRevision: int64Ptr(0), Store: &again,
	}, reviewTestActor(), reviewTestNow())
	var conflict *ReviewRevisionConflictError
	if !errors.As(err, &conflict) || conflict.CurrentRevision != 2 {
		t.Fatalf("stale import error = %v", err)
	}
}
