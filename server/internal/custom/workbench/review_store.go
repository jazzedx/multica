package workbench

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/multica-ai/multica/server/internal/custom/knowledgebase"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// ReviewStorage is the review-table slice of generated queries.
type ReviewStorage interface {
	GetProjectResearchReview(ctx context.Context, arg db.GetProjectResearchReviewParams) (db.ProjectResearchReview, error)
	GetProjectResearchReviewForUpdate(ctx context.Context, arg db.GetProjectResearchReviewForUpdateParams) (db.ProjectResearchReview, error)
	InsertProjectResearchReview(ctx context.Context, arg db.InsertProjectResearchReviewParams) (db.ProjectResearchReview, error)
	UpdateProjectResearchReview(ctx context.Context, arg db.UpdateProjectResearchReviewParams) (db.ProjectResearchReview, error)
	DeleteProjectResearchReviewByProject(ctx context.Context, arg db.DeleteProjectResearchReviewByProjectParams) error
}

// ReviewTxStore is the transactional slice used by review decisions: the
// review row is locked before knowledgebase.WriteEntries locks the doc tree.
type ReviewTxStore interface {
	ReviewStorage
	knowledgebase.WriteStore
}

var _ ReviewStorage = (*db.Queries)(nil)
var _ ReviewTxStore = (*db.Queries)(nil)

// ErrReviewHumanOnly marks a non-human caller attempting a human-only review
// action; the handler maps it to 403.
var ErrReviewHumanOnly = errors.New("only a person can review research proposals")

func documentFromRow(projectID pgtype.UUID, row db.ProjectResearchReview, state ReviewState) ReviewDocument {
	return ReviewDocument{
		ProjectID:     util.UUIDToString(projectID),
		Revision:      row.Revision,
		UpdatedAt:     row.UpdatedAt.Time,
		UpdatedByType: row.UpdatedByType,
		UpdatedByID:   util.UUIDToString(row.UpdatedByID),
		Store:         state,
	}
}

// GetReviewDocument reads the project's review document. A project with no
// row answers revision 0 and the empty store without creating a row.
func GetReviewDocument(ctx context.Context, store ReviewStorage, workspaceID, projectID pgtype.UUID) (ReviewDocument, error) {
	row, err := store.GetProjectResearchReview(ctx, db.GetProjectResearchReviewParams{
		WorkspaceID: workspaceID,
		ProjectID:   projectID,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return ReviewDocument{
			ProjectID: util.UUIDToString(projectID),
			Revision:  0,
			Store:     EmptyReviewState(),
		}, nil
	}
	if err != nil {
		return ReviewDocument{}, err
	}
	state, err := ParseReviewState(row.State)
	if err != nil {
		return ReviewDocument{}, err
	}
	return documentFromRow(projectID, row, state), nil
}

// currentReviewRevision reads the latest revision for conflict reporting.
func currentReviewRevision(ctx context.Context, store ReviewStorage, workspaceID, projectID pgtype.UUID) int64 {
	row, err := store.GetProjectResearchReview(ctx, db.GetProjectResearchReviewParams{
		WorkspaceID: workspaceID,
		ProjectID:   projectID,
	})
	if err != nil {
		return 0
	}
	return row.Revision
}

// lockReviewState locks the project's review row and checks baseRevision.
// It returns a nil row for a project without a row (only baseRevision 0 is
// valid there).
func lockReviewState(ctx context.Context, store ReviewStorage, workspaceID, projectID pgtype.UUID, baseRevision int64) (*db.ProjectResearchReview, ReviewState, error) {
	row, err := store.GetProjectResearchReviewForUpdate(ctx, db.GetProjectResearchReviewForUpdateParams{
		WorkspaceID: workspaceID,
		ProjectID:   projectID,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		if baseRevision != 0 {
			return nil, ReviewState{}, &ReviewRevisionConflictError{CurrentRevision: currentReviewRevision(ctx, store, workspaceID, projectID)}
		}
		return nil, EmptyReviewState(), nil
	}
	if err != nil {
		return nil, ReviewState{}, err
	}
	if row.Revision != baseRevision {
		return nil, ReviewState{}, &ReviewRevisionConflictError{CurrentRevision: row.Revision}
	}
	state, err := ParseReviewState(row.State)
	if err != nil {
		return nil, ReviewState{}, err
	}
	return &row, state, nil
}

func reviewActorUUID(actor ReviewActor) pgtype.UUID {
	if parsed, err := util.ParseUUID(actor.ID); err == nil {
		return parsed
	}
	return pgtype.UUID{}
}

func actorTypeOrDefault(actor ReviewActor) string {
	if actor.Type != "" {
		return actor.Type
	}
	return "member"
}

// persistReviewState inserts the first revision or conditionally updates the
// locked row. A lost conditional update reports the current revision.
func persistReviewState(
	ctx context.Context,
	store ReviewStorage,
	workspaceID, projectID pgtype.UUID,
	row *db.ProjectResearchReview,
	state ReviewState,
	actor ReviewActor,
) (ReviewDocument, error) {
	raw, err := MarshalReviewState(state)
	if err != nil {
		return ReviewDocument{}, err
	}
	if row == nil {
		inserted, err := store.InsertProjectResearchReview(ctx, db.InsertProjectResearchReviewParams{
			WorkspaceID:   workspaceID,
			ProjectID:     projectID,
			State:         raw,
			UpdatedByType: actorTypeOrDefault(actor),
			UpdatedByID:   reviewActorUUID(actor),
		})
		if errors.Is(err, pgx.ErrNoRows) {
			return ReviewDocument{}, &ReviewRevisionConflictError{
				CurrentRevision: currentReviewRevision(ctx, store, workspaceID, projectID),
			}
		}
		if err != nil {
			return ReviewDocument{}, err
		}
		return documentFromRow(projectID, inserted, state), nil
	}
	updated, err := store.UpdateProjectResearchReview(ctx, db.UpdateProjectResearchReviewParams{
		State:         raw,
		UpdatedByType: actorTypeOrDefault(actor),
		UpdatedByID:   reviewActorUUID(actor),
		WorkspaceID:   workspaceID,
		ProjectID:     projectID,
		Revision:      row.Revision,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return ReviewDocument{}, &ReviewRevisionConflictError{
			CurrentRevision: currentReviewRevision(ctx, store, workspaceID, projectID),
		}
	}
	if err != nil {
		return ReviewDocument{}, err
	}
	return documentFromRow(projectID, updated, state), nil
}

// CommitReviewExtraction merges one extraction batch under the row's
// optimistic-lock revision.
func CommitReviewExtraction(
	ctx context.Context,
	store ReviewStorage,
	workspaceID, projectID pgtype.UUID,
	in ExtractionInput,
	actor ReviewActor,
	now time.Time,
) (ReviewDocument, ExtractionResult, error) {
	if in.BaseRevision == nil || *in.BaseRevision < 0 {
		return ReviewDocument{}, ExtractionResult{}, validationError("baseRevision is required")
	}
	row, state, err := lockReviewState(ctx, store, workspaceID, projectID, *in.BaseRevision)
	if err != nil {
		return ReviewDocument{}, ExtractionResult{}, err
	}
	result, err := state.ApplyExtraction(in, actor.Name, now)
	if err != nil {
		return ReviewDocument{}, ExtractionResult{}, err
	}
	doc, err := persistReviewState(ctx, store, workspaceID, projectID, row, state, actor)
	if err != nil {
		return ReviewDocument{}, ExtractionResult{}, err
	}
	return doc, result, nil
}

func findPendingProposal(state ReviewState, proposalID string) (ChangeProposal, bool) {
	for _, proposal := range state.Proposals {
		if proposal.ID != proposalID {
			continue
		}
		if proposal.Status != reviewStatusPending {
			return ChangeProposal{}, false
		}
		return proposal, true
	}
	return ChangeProposal{}, false
}

// CommitReviewDecision executes every knowledge write and the review decision
// in the caller's transaction. The review row is locked first, then
// knowledgebase.WriteEntries locks the doc tree; a WriteError or revision
// conflict bubbles up so the handler rolls the whole transaction back.
func CommitReviewDecision(
	ctx context.Context,
	store ReviewTxStore,
	workspaceID, projectID pgtype.UUID,
	projectName string,
	in DecisionInput,
	actor ReviewActor,
	now time.Time,
) (ReviewDocument, ReviewRecord, error) {
	if !actor.Human {
		return ReviewDocument{}, ReviewRecord{}, ErrReviewHumanOnly
	}
	if err := validateDecisionInput(in); err != nil {
		return ReviewDocument{}, ReviewRecord{}, err
	}
	row, state, err := lockReviewState(ctx, store, workspaceID, projectID, *in.BaseRevision)
	if err != nil {
		return ReviewDocument{}, ReviewRecord{}, err
	}
	if _, found := findProposalExact(state, in.ProposalID); !found {
		return ReviewDocument{}, ReviewRecord{}, ErrReviewProposalNotFound
	}
	if _, pending := findPendingProposal(state, in.ProposalID); !pending {
		return ReviewDocument{}, ReviewRecord{}, ErrReviewProposalNotPending
	}
	writtenEntryIDs := make([]string, 0, len(in.KnowledgeWrites))
	resultEntryIDs := make([]string, 0, len(in.KnowledgeWrites))
	for _, write := range in.KnowledgeWrites {
		if write.BaseRevision == nil {
			return ReviewDocument{}, ReviewRecord{}, validationError("knowledge write baseRevision is required")
		}
		entries := make([]knowledgebase.KnowledgeEntryInput, 0, len(write.Entries)+1)
		if write.Entry != nil {
			entries = append(entries, *write.Entry)
		}
		entries = append(entries, write.Entries...)
		result, err := knowledgebase.WriteEntries(ctx, store, knowledgebase.WriteInput{
			WorkspaceID:      workspaceID,
			ProjectID:        projectID,
			ProjectName:      projectName,
			CategoryKey:      write.CategoryKey,
			DocID:            write.DocID,
			BaseRevision:     *write.BaseRevision,
			Action:           write.Action,
			Entries:          entries,
			EntryID:          write.EntryID,
			Decision:         write.Decision,
			DecisionCode:     write.DecisionCode,
			ConfirmOverwrite: write.ConfirmOverwrite,
			Message:          write.Message,
			Actor: knowledgebase.WriteActor{
				Type:  actorTypeOrDefault(actor),
				ID:    actor.ID,
				Name:  actor.Name,
				Human: actor.Human,
			},
			Now: now,
		})
		if err != nil {
			return ReviewDocument{}, ReviewRecord{}, err
		}
		if result != nil {
			for _, entry := range result.Entries {
				writtenEntryIDs = append(writtenEntryIDs, entry.ID)
				resultEntryIDs = append(resultEntryIDs, entry.ID)
			}
		}
		for _, entry := range entries {
			writtenEntryIDs = append(writtenEntryIDs, entry.ID)
		}
	}
	if in.Action == reviewActionArbitrated && in.DecisionCode == reviewDecisionDeferCustomer {
		followUp := strings.ToUpper(strings.TrimSpace(in.FollowUpEntryID))
		written := false
		for _, id := range resultEntryIDs {
			if strings.ToUpper(strings.TrimSpace(id)) == followUp {
				written = true
				break
			}
		}
		if !written {
			return ReviewDocument{}, ReviewRecord{}, validationError("defer_customer follow-up entry was not written")
		}
	}
	in.WrittenEntryIDs = writtenEntryIDs
	record, err := state.ApplyDecision(in, actor.Name, now)
	if err != nil {
		return ReviewDocument{}, ReviewRecord{}, err
	}
	doc, err := persistReviewState(ctx, store, workspaceID, projectID, row, state, actor)
	if err != nil {
		return ReviewDocument{}, ReviewRecord{}, err
	}
	return doc, record, nil
}

func findProposalExact(state ReviewState, proposalID string) (ChangeProposal, bool) {
	for _, proposal := range state.Proposals {
		if proposal.ID == proposalID {
			return proposal, true
		}
	}
	return ChangeProposal{}, false
}

// ImportLegacyReview merges a browser's legacy ReviewStore idempotently.
func ImportLegacyReview(
	ctx context.Context,
	store ReviewStorage,
	workspaceID, projectID pgtype.UUID,
	in LegacyImportInput,
	actor ReviewActor,
	now time.Time,
) (ReviewDocument, LegacyImportResult, error) {
	if in.BaseRevision == nil || *in.BaseRevision < 0 {
		return ReviewDocument{}, LegacyImportResult{}, validationError("baseRevision is required")
	}
	if in.Store == nil {
		return ReviewDocument{}, LegacyImportResult{}, validationError("store is required")
	}
	if err := validateLegacyStore(*in.Store); err != nil {
		return ReviewDocument{}, LegacyImportResult{}, err
	}
	row, state, err := lockReviewState(ctx, store, workspaceID, projectID, *in.BaseRevision)
	if err != nil {
		return ReviewDocument{}, LegacyImportResult{}, err
	}
	result := state.MergeLegacy(*in.Store, now)
	doc, err := persistReviewState(ctx, store, workspaceID, projectID, row, state, actor)
	if err != nil {
		return ReviewDocument{}, LegacyImportResult{}, err
	}
	return doc, result, nil
}
