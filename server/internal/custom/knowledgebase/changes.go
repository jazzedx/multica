package knowledgebase

import (
	"context"
	"fmt"
	"reflect"
	"strings"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// ChangeStore adds doc version reads to the catalog store. *db.Queries
// satisfies it; catalog-only fakes do not need to.
type ChangeStore interface {
	Store
	GetDocVersion(ctx context.Context, arg db.GetDocVersionParams) (db.DocVersion, error)
}

var _ ChangeStore = (*db.Queries)(nil)

// EntryChange describes how one knowledge entry differs from the document's
// previous saved version. The diff lens reads this instead of guessing from
// status or evidence counts on the client.
type EntryChange struct {
	Change          string          `json:"change"` // added | revised | unchanged
	DocID           string          `json:"doc_id"`
	Revision        int64           `json:"revision"`
	VersionNumber   int32           `json:"version_number"`
	PreviousVersion int32           `json:"previous_version"`
	ChangedFields   []string        `json:"changed_fields"`
	Conflict        bool            `json:"conflict,omitempty"`
	ConflictReason  string          `json:"conflict_reason,omitempty"`
	Previous        *KnowledgeEntry `json:"previous,omitempty"`
}

// ChangeSet maps every current knowledge entry ID to its revision change.
type ChangeSet struct {
	ProjectID string                 `json:"project_id"`
	Entries   map[string]EntryChange `json:"entries"`
}

// LoadChanges compares each knowledge document's current entries against the
// previous doc_version snapshot and returns per-entry change records. A
// document with only its first version has all entries marked added.
func LoadChanges(ctx context.Context, store ChangeStore, workspaceID pgtype.UUID, projectID, projectName string) (*ChangeSet, error) {
	projectID = strings.ToLower(strings.TrimSpace(projectID))
	changes := &ChangeSet{ProjectID: projectID, Entries: map[string]EntryChange{}}
	catalog, err := LoadCatalog(ctx, store, workspaceID, projectID, projectName)
	if err != nil {
		return nil, err
	}
	if !catalog.Exists {
		return changes, nil
	}
	rows, err := store.ListDocs(ctx, workspaceID)
	if err != nil {
		return nil, fmt.Errorf("list docs: %w", err)
	}
	versionCounts := map[string]int32{}
	for _, row := range rows {
		versionCounts[util.UUIDToString(row.ID)] = row.VersionCount
	}
	for _, category := range catalog.Knowledge {
		for _, summary := range category.Documents {
			doc, err := store.GetDoc(ctx, db.GetDocParams{ID: parseResultUUID(summary.ID), WorkspaceID: workspaceID})
			if err != nil {
				return nil, fmt.Errorf("load knowledge doc %s: %w", summary.ID, err)
			}
			versionCount := versionCounts[summary.ID]
			if versionCount < 1 {
				versionCount = doc.VersionCount
			}
			current := ParseKnowledgeDoc(category.KnowledgeCategory, doc.Title, doc.Content)
			previousByID := map[string]KnowledgeEntry{}
			var previousVersion int32
			if versionCount > 1 {
				previousVersion = versionCount - 1
				if previous, err := store.GetDocVersion(ctx, db.GetDocVersionParams{
					DocID: doc.ID, Number: previousVersion,
				}); err == nil {
					for _, entry := range ParseKnowledgeDoc(category.KnowledgeCategory, doc.Title, previous.Content).Entries {
						previousByID[entry.ID] = entry
					}
				} else {
					previousVersion = 0
				}
			}
			for _, entry := range current.Entries {
				if entry.ID == "" {
					continue
				}
				record := EntryChange{
					Change:          "added",
					DocID:           summary.ID,
					Revision:        doc.Revision,
					VersionNumber:   versionCount,
					PreviousVersion: previousVersion,
					ChangedFields:   []string{},
				}
				if previous, found := previousByID[entry.ID]; found && previousVersion > 0 {
					fields := entryChangedFields(previous, entry)
					if len(fields) == 0 {
						record.Change = "unchanged"
					} else {
						record.Change = "revised"
						record.ChangedFields = fields
						snapshot := previous
						record.Previous = &snapshot
					}
				}
				if strings.TrimSpace(entry.Conflict) != "" && entry.Status != EntryStatusDeprecated {
					record.Conflict = true
					record.ConflictReason = entry.Conflict
				}
				changes.Entries[entry.ID] = record
			}
		}
	}
	return changes, nil
}

func entryChangedFields(previous, current KnowledgeEntry) []string {
	fields := []string{}
	if strings.TrimSpace(previous.Title) != strings.TrimSpace(current.Title) {
		fields = append(fields, "title")
	}
	if strings.TrimSpace(previous.Content) != strings.TrimSpace(current.Content) {
		fields = append(fields, "content")
	}
	if strings.TrimSpace(previous.Condition) != strings.TrimSpace(current.Condition) {
		fields = append(fields, "condition")
	}
	if strings.TrimSpace(previous.Action) != strings.TrimSpace(current.Action) {
		fields = append(fields, "action")
	}
	if strings.TrimSpace(previous.Exception) != strings.TrimSpace(current.Exception) {
		fields = append(fields, "exception")
	}
	if strings.TrimSpace(previous.FlowSteps) != strings.TrimSpace(current.FlowSteps) {
		fields = append(fields, "flow_steps")
	}
	if strings.TrimSpace(previous.FlowException) != strings.TrimSpace(current.FlowException) {
		fields = append(fields, "flow_exception")
	}
	if strings.TrimSpace(previous.ConstraintCategory) != strings.TrimSpace(current.ConstraintCategory) {
		fields = append(fields, "constraint_category")
	}
	if strings.TrimSpace(previous.ConstraintImpact) != strings.TrimSpace(current.ConstraintImpact) {
		fields = append(fields, "constraint_impact")
	}
	if strings.TrimSpace(previous.Arbitration) != strings.TrimSpace(current.Arbitration) {
		fields = append(fields, "arbitration")
	}
	if strings.TrimSpace(previous.Source) != strings.TrimSpace(current.Source) {
		fields = append(fields, "source")
	}
	if !reflect.DeepEqual(uniqueStrings(append([]string(nil), previous.RelatedRequirements...)), uniqueStrings(append([]string(nil), current.RelatedRequirements...))) {
		fields = append(fields, "related_requirements")
	}
	if strings.TrimSpace(previous.Status) != strings.TrimSpace(current.Status) {
		fields = append(fields, "status")
	}
	if strings.TrimSpace(previous.Conflict) != strings.TrimSpace(current.Conflict) {
		fields = append(fields, "conflict")
	}
	return fields
}
