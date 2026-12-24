package knowledgebase

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// WriteStore is the transactional slice of doc queries the knowledge write
// service needs. *db.Queries satisfies it; tests supply an in-memory store.
type WriteStore interface {
	Store
	GetDocForUpdate(ctx context.Context, arg db.GetDocForUpdateParams) (db.Doc, error)
	UpdateDocContent(ctx context.Context, arg db.UpdateDocContentParams) (db.Doc, error)
}

var _ WriteStore = (*db.Queries)(nil)

// Entry write actions. Upsert adds or edits entries; the rest are explicit
// status/arbitration transitions that only a person may perform.
const (
	WriteActionUpsert       = "upsert"
	WriteActionConfirm      = "confirm"
	WriteActionUnconfirm    = "unconfirm"
	WriteActionDeprecate    = "deprecate"
	WriteActionArbitrate    = "arbitrate"
	WriteActionMarkConflict = "mark_conflict"
)

// Decision codes extend arbitrate with explicit conflict outcomes while the
// legacy free-text decision stays supported for older clients.
const (
	DecisionAdoptNew      = "adopt_new"
	DecisionKeepExisting  = "keep_existing"
	DecisionMergeBranch   = "merge_branch"
	DecisionDeferCustomer = "defer_customer"

	ArbitrationLabelAdoptNew      = "采用新规则"
	ArbitrationLabelKeepExisting  = "保留原规则"
	ArbitrationLabelMergeBranch   = "合并为条件分支"
	ArbitrationLabelDeferCustomer = "待客户确认"
)

func arbitrationLabelForCode(code string) (string, bool) {
	switch code {
	case DecisionAdoptNew:
		return ArbitrationLabelAdoptNew, true
	case DecisionKeepExisting:
		return ArbitrationLabelKeepExisting, true
	case DecisionMergeBranch:
		return ArbitrationLabelMergeBranch, true
	case DecisionDeferCustomer:
		return ArbitrationLabelDeferCustomer, true
	default:
		return "", false
	}
}

// WriteError is a business rejection that maps straight to an HTTP status.
type WriteError struct {
	Status          int
	Code            string
	Message         string
	DocID           string
	CurrentRevision int64
}

func (e *WriteError) Error() string { return e.Message }

// WriteActor identifies the caller performing a knowledge write. Human is
// false for agent runs and machine credentials; those actors may only write
// 待确认 entries and may never modify or confirm an existing 已确认 entry.
type WriteActor struct {
	Type  string
	ID    string
	Name  string
	Human bool
}

func (a WriteActor) label() string {
	if name := strings.TrimSpace(a.Name); name != "" {
		return name
	}
	return strings.TrimSpace(a.ID)
}

// WriteInput describes one knowledge-entry write request.
type WriteInput struct {
	WorkspaceID      pgtype.UUID
	ProjectID        pgtype.UUID
	ProjectName      string
	CategoryKey      string
	DocID            string
	BaseRevision     int64
	Action           string
	Entries          []KnowledgeEntryInput
	EntryID          string
	Decision         string
	DecisionCode     string
	ConfirmOverwrite bool
	Message          string
	Actor            WriteActor
	Now              time.Time
}

// WriteResult reports the documents and entries touched by a write.
type WriteResult struct {
	Documents []DocSummary     `json:"documents"`
	Entries   []KnowledgeEntry `json:"entries"`
}

type knowledgeWriteDoc struct {
	doc     db.Doc
	isNew   bool
	touched bool
}

// WriteEntries validates and applies a knowledge-entry write inside the
// caller's transaction. Confirmation, unconfirmation, deprecation and
// arbitration are human-only; non-human writers may only add or edit 待确认
// entries and can never alter an existing 已确认 entry. Every change records
// who confirmed it, when, and the source doc revision it was based on, and
// turns into a new doc_version/doc_revision through the normal doc tables.
func WriteEntries(ctx context.Context, store WriteStore, input WriteInput) (*WriteResult, error) {
	category, ok := KnowledgeCategoryByKey(input.CategoryKey)
	if !ok {
		return nil, &WriteError{Status: 400, Code: "invalid_request", Message: "unknown knowledge category"}
	}
	action := strings.TrimSpace(input.Action)
	if action == "" {
		action = WriteActionUpsert
	}
	switch action {
	case WriteActionUpsert, WriteActionConfirm, WriteActionUnconfirm, WriteActionDeprecate, WriteActionArbitrate, WriteActionMarkConflict:
	default:
		return nil, &WriteError{Status: 400, Code: "invalid_request", Message: "unknown write action"}
	}
	if strings.TrimSpace(input.Actor.Type) == "" {
		input.Actor.Type = "member"
	}
	now := input.Now
	if now.IsZero() {
		now = time.Now().UTC()
	}
	actorID := parseResultUUID(input.Actor.ID)
	actorUUIDString := util.UUIDToString(actorID)

	if err := store.LockDocTree(ctx, input.WorkspaceID); err != nil {
		return nil, fmt.Errorf("lock doc tree: %w", err)
	}
	folders, err := store.ListDocFolders(ctx, input.WorkspaceID)
	if err != nil {
		return nil, fmt.Errorf("list doc folders: %w", err)
	}
	docs, err := store.ListDocs(ctx, input.WorkspaceID)
	if err != nil {
		return nil, fmt.Errorf("list docs: %w", err)
	}
	tree := locateTree(folders, docs, strings.ToLower(util.UUIDToString(input.ProjectID)), input.ProjectName)
	if !tree.ProjectFolder.Exists || !tree.Folders.Knowledge.Exists {
		return nil, &WriteError{Status: 404, Code: "not_found", Message: "project knowledge base is not initialized"}
	}
	knowledgeFolderID := tree.Folders.Knowledge.ID

	states := make([]*knowledgeWriteDoc, 0)
	for _, row := range docs {
		if util.UUIDToString(row.FolderID) != knowledgeFolderID {
			continue
		}
		docCategory, matched := KnowledgeCategoryForDocTitle(row.Title)
		if !matched || docCategory.Prefix != category.Prefix {
			continue
		}
		doc, err := store.GetDocForUpdate(ctx, db.GetDocForUpdateParams{ID: row.ID, WorkspaceID: input.WorkspaceID})
		if err != nil {
			return nil, fmt.Errorf("lock knowledge doc %s: %w", util.UUIDToString(row.ID), err)
		}
		states = append(states, &knowledgeWriteDoc{doc: doc})
	}
	sort.SliceStable(states, func(i, j int) bool {
		left := KnowledgeDocSplitIndex(category, states[i].doc.Title)
		right := KnowledgeDocSplitIndex(category, states[j].doc.Title)
		if left != right {
			return left < right
		}
		return util.UUIDToString(states[i].doc.ID) < util.UUIDToString(states[j].doc.ID)
	})

	parsedEntries := func(state *knowledgeWriteDoc) []KnowledgeEntry {
		return ParseKnowledgeDoc(category, state.doc.Title, state.doc.Content).Entries
	}
	findEntry := func(id string) (*knowledgeWriteDoc, *KnowledgeEntry) {
		for _, state := range states {
			for _, entry := range parsedEntries(state) {
				if strings.EqualFold(entry.ID, id) {
					copyEntry := entry
					return state, &copyEntry
				}
			}
		}
		return nil, nil
	}
	chooseTargetForNew := func(renderedRunes int) *knowledgeWriteDoc {
		for _, state := range states {
			size := utf8.RuneCountInString(state.doc.Content) + renderedRunes + 2
			if size <= SplitThresholdChars {
				return state
			}
		}
		nextIndex := 1
		if len(states) > 0 {
			maxIndex := 0
			for _, state := range states {
				if index := KnowledgeDocSplitIndex(category, state.doc.Title); index > maxIndex {
					maxIndex = index
				}
			}
			if maxIndex < 1 {
				maxIndex = 1
			}
			nextIndex = maxIndex + 1
		}
		title := KnowledgeDocSplitTitle(category, nextIndex)
		created := &knowledgeWriteDoc{
			doc: db.Doc{
				WorkspaceID:  input.WorkspaceID,
				FolderID:     parseResultUUID(knowledgeFolderID),
				Title:        title,
				Content:      "# " + title + "\n",
				Revision:     1,
				VersionCount: 1,
			},
			isNew: true,
		}
		states = append(states, created)
		return created
	}
	requireRevision := func(state *knowledgeWriteDoc, baseRevision int64, required bool) error {
		if state.isNew {
			return nil
		}
		if baseRevision <= 0 {
			if required {
				return &WriteError{Status: 400, Code: "invalid_request", Message: "baseRevision is required"}
			}
			return nil
		}
		if baseRevision != state.doc.Revision {
			return &WriteError{
				Status: 409, Code: "revision_conflict",
				Message: "知识文档已被更新，请刷新后重试",
				DocID:   util.UUIDToString(state.doc.ID), CurrentRevision: state.doc.Revision,
			}
		}
		return nil
	}
	applyEntry := func(state *knowledgeWriteDoc, entry KnowledgeEntry) error {
		rendered, err := RenderKnowledgeEntry(KnowledgeEntryInputFromEntry(entry))
		if err != nil {
			return &WriteError{Status: 400, Code: "invalid_request", Message: err.Error()}
		}
		state.doc.Content = UpsertEntryBlock(state.doc.Content, entry.ID, rendered)
		state.touched = true
		return nil
	}
	sourceRevision := func(state *knowledgeWriteDoc) int64 {
		if state.isNew || state.doc.Revision <= 0 {
			return 1
		}
		return state.doc.Revision
	}

	switch action {
	case WriteActionUpsert:
		if len(input.Entries) == 0 {
			return nil, &WriteError{Status: 400, Code: "invalid_request", Message: "entry is required"}
		}
		for _, raw := range input.Entries {
			id := strings.TrimSpace(raw.ID)
			if id == "" {
				return nil, &WriteError{Status: 400, Code: "invalid_request", Message: "entry id is required"}
			}
			existingState, existing := findEntry(id)
			status := strings.TrimSpace(raw.Status)
			if status == "" {
				status = EntryStatusPending
			}
			if !ValidEntryStatus(status) {
				return nil, &WriteError{Status: 400, Code: "invalid_request", Message: "状态需为 待确认/已确认/已废弃"}
			}
			if !input.Actor.Human {
				if status != EntryStatusPending {
					return nil, &WriteError{Status: 403, Code: "forbidden", Message: "只有人可以把知识条目设为已确认或已废弃"}
				}
				if existing != nil && strings.TrimSpace(existing.Status) == EntryStatusConfirmed {
					return nil, &WriteError{Status: 403, Code: "confirmed_locked", Message: "已确认的知识条目只能由人修改"}
				}
			}
			if existing != nil && strings.TrimSpace(existing.Status) == EntryStatusConfirmed && !input.ConfirmOverwrite {
				return nil, &WriteError{Status: 409, Code: "confirmed_locked", Message: "已确认的知识条目需显式确认覆盖"}
			}

			entry := KnowledgeEntry{}
			if existing != nil {
				entry = *existing
			}
			entry.ID = id
			entry.Title = strings.TrimSpace(raw.Title)
			entry.Content = strings.TrimSpace(raw.Content)
			entry.Condition = strings.TrimSpace(raw.Condition)
			entry.Action = strings.TrimSpace(raw.Action)
			entry.Exception = strings.TrimSpace(raw.Exception)
			entry.FlowSteps = strings.TrimSpace(raw.FlowSteps)
			entry.FlowException = strings.TrimSpace(raw.FlowException)
			entry.ConstraintCategory = strings.TrimSpace(raw.ConstraintCategory)
			entry.ConstraintImpact = strings.TrimSpace(raw.ConstraintImpact)
			entry.SecondaryType = strings.TrimSpace(raw.SecondaryType)
			entry.FlowStage = NormalizeFlowStage(raw.FlowStage)
			entry.Details = strings.TrimSpace(raw.Details)
			entry.Owner = strings.TrimSpace(raw.Owner)
			entry.KeyPoints = cleanKeyPoints(raw.KeyPoints)
			entry.EvidenceRefs = cleanEvidenceRefs(raw.EvidenceRefs)
			entry.Source = strings.TrimSpace(raw.Source)
			entry.RelatedRequirements = uniqueStrings(append([]string(nil), raw.RelatedRequirements...))
			entry.Status = status
			entry.Conflict = truncateRunes(strings.TrimSpace(raw.Conflict), MaxConflictRunes)
			if strings.TrimSpace(raw.Arbitration) != "" {
				entry.Arbitration = strings.TrimSpace(raw.Arbitration)
			}
			if strings.TrimSpace(raw.ArbitratedAt) != "" {
				entry.ArbitratedAt = strings.TrimSpace(raw.ArbitratedAt)
			}
			entry.SourceDocIDs = uniqueStrings(extractDocMentionIDs(entry.Source))
			entry.SourceMaterialIDs = uniqueStrings(extractMaterialIDs(entry.Source))

			// Validate the required/optional fields before touching a doc.
			if _, err := RenderKnowledgeEntry(KnowledgeEntryInputFromEntry(entry)); err != nil {
				return nil, &WriteError{Status: 400, Code: "invalid_request", Message: err.Error()}
			}

			var target *knowledgeWriteDoc
			if existing != nil {
				target = existingState
				if err := requireRevision(target, input.BaseRevision, true); err != nil {
					return nil, err
				}
			} else {
				rendered, _ := RenderKnowledgeEntry(KnowledgeEntryInputFromEntry(entry))
				target = chooseTargetForNew(utf8.RuneCountInString(rendered))
				if target.isNew {
					// A brand-new split doc has no client revision to compare.
				} else if strings.TrimSpace(input.DocID) != "" && strings.EqualFold(strings.TrimSpace(input.DocID), util.UUIDToString(target.doc.ID)) {
					if err := requireRevision(target, input.BaseRevision, false); err != nil {
						return nil, err
					}
				}
			}

			if entry.Status == EntryStatusConfirmed {
				entry.ConfirmedBy = input.Actor.label()
				entry.ConfirmedAt = now.Format(time.RFC3339)
				entry.ConfirmedRevision = sourceRevision(target)
			} else {
				entry.ConfirmedBy = ""
				entry.ConfirmedAt = ""
				entry.ConfirmedRevision = 0
			}
			recordAction := "新增"
			recordSummary := "全部字段"
			if existing != nil {
				recordAction = "修改"
				labels := entryChangedLabels(existing, &entry)
				if len(labels) == 0 {
					recordSummary = "内容未变"
				} else {
					recordSummary = strings.Join(labels, "、")
				}
				if strings.TrimSpace(existing.Status) == EntryStatusConfirmed && input.ConfirmOverwrite {
					recordSummary = "确认覆盖：" + recordSummary
				}
			}
			entry.UpdatedAt = now.Format(time.RFC3339)
			priorLog := []ChangeRecord(nil)
			if existing != nil {
				priorLog = existing.ChangeLog
			}
			entry.ChangeLog = keepLastChangeRecords(append(append([]ChangeRecord(nil), priorLog...),
				ChangeRecord{
					At:      entry.UpdatedAt,
					Actor:   input.Actor.label(),
					Action:  recordAction,
					Summary: truncateRunes(recordSummary, maxChangeRecordSummaryLen),
				}))
			if err := applyEntry(target, entry); err != nil {
				return nil, err
			}
		}

	default:
		if !input.Actor.Human {
			return nil, &WriteError{Status: 403, Code: "forbidden", Message: "只有人可以标记冲突、确认、解除确认、废弃或裁决知识条目"}
		}
		entryID := strings.TrimSpace(input.EntryID)
		if entryID == "" && len(input.Entries) > 0 {
			entryID = strings.TrimSpace(input.Entries[0].ID)
		}
		if entryID == "" {
			return nil, &WriteError{Status: 400, Code: "invalid_request", Message: "entryId is required"}
		}
		target, existing := findEntry(entryID)
		if existing == nil || target == nil {
			return nil, &WriteError{Status: 404, Code: "not_found", Message: "knowledge entry not found: " + entryID}
		}
		if err := requireRevision(target, input.BaseRevision, true); err != nil {
			return nil, err
		}
		entry := *existing
		previousStatus := entry.Status
		previousArbitration := entry.Arbitration
		changed := false
		switch action {
		case WriteActionConfirm:
			if entry.Status != EntryStatusConfirmed || entry.ConfirmedBy == "" || entry.ConfirmedRevision <= 0 {
				entry.Status = EntryStatusConfirmed
				entry.ConfirmedBy = input.Actor.label()
				entry.ConfirmedAt = now.Format(time.RFC3339)
				entry.ConfirmedRevision = sourceRevision(target)
				changed = true
			}
		case WriteActionUnconfirm:
			if entry.Status == EntryStatusConfirmed || entry.ConfirmedBy != "" || entry.ConfirmedAt != "" || entry.ConfirmedRevision != 0 {
				entry.Status = EntryStatusPending
				entry.ConfirmedBy = ""
				entry.ConfirmedAt = ""
				entry.ConfirmedRevision = 0
				changed = true
			}
		case WriteActionDeprecate:
			if entry.Status != EntryStatusDeprecated {
				entry.Status = EntryStatusDeprecated
				entry.ConfirmedBy = ""
				entry.ConfirmedAt = ""
				entry.ConfirmedRevision = 0
				changed = true
			}
		case WriteActionMarkConflict:
			note := truncateRunes(strings.TrimSpace(input.Decision), MaxConflictRunes)
			if note == "" {
				return nil, &WriteError{Status: 400, Code: "invalid_request", Message: "冲突说明不能为空"}
			}
			if entry.Conflict != note || entry.Arbitration != "" || entry.ArbitratedAt != "" {
				entry.Conflict = note
				entry.Arbitration = ""
				entry.ArbitratedAt = ""
				changed = true
			}
		case WriteActionArbitrate:
			decision := strings.TrimSpace(input.Decision)
			decisionCode := strings.TrimSpace(input.DecisionCode)
			if decisionCode != "" {
				label, ok := arbitrationLabelForCode(decisionCode)
				if !ok {
					return nil, &WriteError{Status: 400, Code: "invalid_request", Message: "unknown decisionCode"}
				}
				if decision == "" {
					decision = label
				}
			} else if decision == "" {
				return nil, &WriteError{Status: 400, Code: "invalid_request", Message: "decision is required"}
			}
			if decisionCode == DecisionAdoptNew || decisionCode == DecisionMergeBranch {
				if len(input.Entries) > 0 {
					apply := input.Entries[0]
					entry.Title = strings.TrimSpace(apply.Title)
					entry.Content = strings.TrimSpace(apply.Content)
					entry.Condition = strings.TrimSpace(apply.Condition)
					entry.Action = strings.TrimSpace(apply.Action)
					entry.Exception = strings.TrimSpace(apply.Exception)
					entry.FlowSteps = strings.TrimSpace(apply.FlowSteps)
					entry.FlowException = strings.TrimSpace(apply.FlowException)
					entry.ConstraintCategory = strings.TrimSpace(apply.ConstraintCategory)
					entry.ConstraintImpact = strings.TrimSpace(apply.ConstraintImpact)
					entry.Source = strings.TrimSpace(apply.Source)
					entry.RelatedRequirements = uniqueStrings(append([]string(nil), apply.RelatedRequirements...))
					entry.SourceDocIDs = uniqueStrings(extractDocMentionIDs(entry.Source))
					entry.SourceMaterialIDs = uniqueStrings(extractMaterialIDs(entry.Source))
				}
				entry.Arbitration = decision
				entry.ArbitratedAt = now.Format(time.RFC3339)
				entry.Conflict = ""
				entry.Status = EntryStatusConfirmed
				entry.ConfirmedBy = input.Actor.label()
				entry.ConfirmedAt = now.Format(time.RFC3339)
				entry.ConfirmedRevision = sourceRevision(target)
				changed = true
			} else if decisionCode == DecisionKeepExisting {
				entry.Arbitration = decision
				entry.ArbitratedAt = now.Format(time.RFC3339)
				entry.Conflict = ""
				if entry.Status != EntryStatusConfirmed {
					entry.Status = EntryStatusConfirmed
					entry.ConfirmedBy = input.Actor.label()
					entry.ConfirmedAt = now.Format(time.RFC3339)
					entry.ConfirmedRevision = sourceRevision(target)
				}
				changed = true
			} else if decisionCode == DecisionDeferCustomer {
				// Deferring to the customer keeps the conflict marker and never
				// confirms the entry on its own.
				if entry.Arbitration != decision || entry.ArbitratedAt == "" {
					entry.Arbitration = decision
					entry.ArbitratedAt = now.Format(time.RFC3339)
					changed = true
				}
			} else if entry.Arbitration != decision || entry.Status != EntryStatusConfirmed {
				entry.Arbitration = decision
				entry.ArbitratedAt = now.Format(time.RFC3339)
				entry.Status = EntryStatusConfirmed
				entry.ConfirmedBy = input.Actor.label()
				entry.ConfirmedAt = now.Format(time.RFC3339)
				entry.ConfirmedRevision = sourceRevision(target)
				changed = true
			}
		}
		if changed {
			recordAction := ""
			summary := ""
			switch action {
			case WriteActionConfirm:
				recordAction = "确认"
				summary = "状态 " + displayOrNone(previousStatus) + " → " + displayOrNone(entry.Status)
			case WriteActionUnconfirm:
				recordAction = "解除确认"
				summary = "状态 " + displayOrNone(previousStatus) + " → " + displayOrNone(entry.Status)
			case WriteActionDeprecate:
				recordAction = "废弃"
				summary = "状态 " + displayOrNone(previousStatus) + " → " + displayOrNone(entry.Status)
			case WriteActionArbitrate:
				recordAction = "裁决"
				summary = "裁决 " + displayOrNone(previousArbitration) + " → " + displayOrNone(entry.Arbitration)
			case WriteActionMarkConflict:
				recordAction = "标记冲突"
				summary = "冲突：" + entry.Conflict
			}
			if recordAction != "" {
				entry.UpdatedAt = now.Format(time.RFC3339)
				entry.ChangeLog = keepLastChangeRecords(append(append([]ChangeRecord(nil), existing.ChangeLog...),
					ChangeRecord{
						At:      entry.UpdatedAt,
						Actor:   input.Actor.label(),
						Action:  recordAction,
						Summary: truncateRunes(summary, maxChangeRecordSummaryLen),
					}))
			}
			if err := applyEntry(target, entry); err != nil {
				return nil, err
			}
		}
	}

	message := strings.TrimSpace(input.Message)
	if message == "" {
		message = "更新项目知识条目"
	}
	result := &WriteResult{Documents: []DocSummary{}, Entries: []KnowledgeEntry{}}
	seenEntries := map[string]bool{}
	for _, state := range states {
		if !state.touched {
			continue
		}
		if state.isNew {
			created, err := createDocWithAudit(ctx, store, input.WorkspaceID, parseResultUUID(knowledgeFolderID),
				state.doc.Title, state.doc.Content, input.Actor.Type, actorID)
			if err != nil {
				return nil, fmt.Errorf("create split knowledge doc %q: %w", state.doc.Title, err)
			}
			state.doc = created
			state.isNew = false
		} else {
			number := state.doc.VersionCount + 1
			if _, err := store.InsertDocVersion(ctx, db.InsertDocVersionParams{
				DocID:        state.doc.ID,
				WorkspaceID:  input.WorkspaceID,
				Number:       number,
				Title:        state.doc.Title,
				Content:      state.doc.Content,
				AuthorType:   input.Actor.Type,
				AuthorID:     actorID,
				Message:      message,
				Action:       "edit",
				Contributors: docContributorsJSON(input.Actor.Type, actorUUIDString),
			}); err != nil {
				return nil, fmt.Errorf("insert knowledge doc version: %w", err)
			}
			updated, err := store.UpdateDocContent(ctx, db.UpdateDocContentParams{
				Title:         state.doc.Title,
				Content:       state.doc.Content,
				VersionCount:  number,
				UpdatedByType: input.Actor.Type,
				UpdatedByID:   actorID,
				ID:            state.doc.ID,
				WorkspaceID:   input.WorkspaceID,
			})
			if err != nil {
				return nil, fmt.Errorf("update knowledge doc: %w", err)
			}
			if err := store.InsertDocRevision(ctx, db.InsertDocRevisionParams{
				DocID:    updated.ID,
				Revision: updated.Revision,
				Content:  updated.Content,
			}); err != nil {
				return nil, fmt.Errorf("insert knowledge doc revision: %w", err)
			}
			state.doc = updated
		}
		result.Documents = append(result.Documents, summaryFromDoc(state.doc))
		for _, entry := range ParseKnowledgeDoc(category, state.doc.Title, state.doc.Content).Entries {
			if seenEntries[entry.ID] {
				continue
			}
			seenEntries[entry.ID] = true
			result.Entries = append(result.Entries, entry)
		}
	}
	return result, nil
}

// entryChangedLabels lists the Chinese field labels whose values differ
// between two versions of a knowledge entry.
func entryChangedLabels(previous, next *KnowledgeEntry) []string {
	if previous == nil || next == nil {
		return nil
	}
	labels := []string{}
	if previous.Title != next.Title {
		labels = append(labels, "标题")
	}
	if previous.Content != next.Content {
		labels = append(labels, "内容")
	}
	if previous.Condition != next.Condition {
		labels = append(labels, "条件")
	}
	if previous.Action != next.Action {
		labels = append(labels, "动作")
	}
	if previous.Exception != next.Exception {
		labels = append(labels, "例外")
	}
	if previous.FlowSteps != next.FlowSteps {
		labels = append(labels, "流程步骤")
	}
	if previous.FlowException != next.FlowException {
		labels = append(labels, "流程异常分支")
	}
	if previous.ConstraintCategory != next.ConstraintCategory {
		labels = append(labels, "约束类别")
	}
	if previous.ConstraintImpact != next.ConstraintImpact {
		labels = append(labels, "影响")
	}
	if previous.SecondaryType != next.SecondaryType {
		labels = append(labels, "二级类型")
	}
	if previous.FlowStage != next.FlowStage {
		labels = append(labels, "流程阶段")
	}
	if strings.Join(previous.KeyPoints, "；") != strings.Join(next.KeyPoints, "；") {
		labels = append(labels, "要点")
	}
	if previous.Details != next.Details {
		labels = append(labels, "详细说明")
	}
	if strings.Join(previous.EvidenceRefs, "；") != strings.Join(next.EvidenceRefs, "；") {
		labels = append(labels, "证据引用")
	}
	if previous.Owner != next.Owner {
		labels = append(labels, "负责人")
	}
	if previous.Arbitration != next.Arbitration {
		labels = append(labels, "裁决")
	}
	if previous.Conflict != next.Conflict {
		labels = append(labels, "冲突")
	}
	if previous.Source != next.Source {
		labels = append(labels, "来源")
	}
	if strings.Join(previous.RelatedRequirements, "、") != strings.Join(next.RelatedRequirements, "、") {
		labels = append(labels, "关联需求")
	}
	if previous.Status != next.Status {
		labels = append(labels, "状态")
	}
	return labels
}

// keepLastChangeRecords caps a change log at the newest 20 records.
func keepLastChangeRecords(records []ChangeRecord) []ChangeRecord {
	if len(records) > maxChangeLogRecords {
		records = records[len(records)-maxChangeLogRecords:]
	}
	return records
}

func displayOrNone(value string) string {
	if trimmed := strings.TrimSpace(value); trimmed != "" {
		return trimmed
	}
	return "无"
}

func docContributorsJSON(authorType, authorID string) []byte {
	encoded, err := json.Marshal([]struct {
		Type string `json:"type"`
		ID   string `json:"id"`
	}{{Type: authorType, ID: authorID}})
	if err != nil {
		return []byte("[]")
	}
	return encoded
}

// ConfirmedEntriesPreserved reports whether a non-human write from oldContent
// to newContent leaves every 已确认 entry in a knowledge document intact. It
// is the guard the standard doc write path calls so an agent using the generic
// doc API cannot overwrite, rename, unconfirm or delete a confirmed entry.
// Non-knowledge documents always pass.
func ConfirmedEntriesPreserved(docTitle, oldContent, newContent string) bool {
	category, ok := KnowledgeCategoryForDocTitle(docTitle)
	if !ok {
		return true
	}
	oldParsed := ParseKnowledgeDoc(category, docTitle, oldContent)
	newParsed := ParseKnowledgeDoc(category, docTitle, newContent)
	newCounts := map[string]int{}
	newByID := map[string]KnowledgeEntry{}
	for _, entry := range newParsed.Entries {
		newCounts[entry.ID]++
		newByID[entry.ID] = entry
	}
	for _, oldEntry := range oldParsed.Entries {
		if strings.TrimSpace(oldEntry.Status) != EntryStatusConfirmed {
			continue
		}
		if newCounts[oldEntry.ID] != 1 {
			return false
		}
		newEntry, found := newByID[oldEntry.ID]
		if !found {
			return false
		}
		oldRendered, oldErr := RenderKnowledgeEntry(KnowledgeEntryInputFromEntry(oldEntry))
		newRendered, newErr := RenderKnowledgeEntry(KnowledgeEntryInputFromEntry(newEntry))
		if oldErr != nil || newErr != nil || oldRendered != newRendered {
			return false
		}
	}
	return true
}
