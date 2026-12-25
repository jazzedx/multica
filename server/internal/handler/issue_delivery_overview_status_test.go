package handler

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/issuestatus"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// countingStatusCatalog is an in-memory status catalog that counts reads.
type countingStatusCatalog struct {
	entries     []db.IssueStatus
	lists, gets int
}

func (c *countingStatusCatalog) GetIssueStatusEntryByKey(_ context.Context, arg db.GetIssueStatusEntryByKeyParams) (db.IssueStatus, error) {
	c.gets++
	for _, e := range c.entries {
		if e.Key == arg.Key {
			return e, nil
		}
	}
	return db.IssueStatus{}, pgx.ErrNoRows
}

func (c *countingStatusCatalog) ListIssueStatusEntries(_ context.Context, _ db.ListIssueStatusEntriesParams) ([]db.IssueStatus, error) {
	c.lists++
	return c.entries, nil
}

func (c *countingStatusCatalog) SeedIssueStatusEntries(context.Context, pgtype.UUID) error {
	return nil
}

func (c *countingStatusCatalog) ListIssueStatusKeysByCategories(context.Context, db.ListIssueStatusKeysByCategoriesParams) ([]string, error) {
	return nil, nil
}

func TestDeliverySubIssueTallyReadsTheCatalogOnce(t *testing.T) {
	catalog := &countingStatusCatalog{entries: []db.IssueStatus{
		{Key: "code_audit", Category: issuestatus.CategoryStarted},
		{Key: "shipped", Category: issuestatus.CategoryDone},
		{Key: "dropped", Category: issuestatus.CategoryClosed},
	}}
	var statuses []string
	for i := 0; i < 50; i++ {
		statuses = append(statuses, "code_audit", "shipped", "dropped")
	}
	statuses = append(statuses, issuestatus.Done, issuestatus.Cancelled, issuestatus.Todo)

	got := tallyDeliverySubIssues(context.Background(), catalog, issuestatus.NewResolver(pgtype.UUID{}), statuses)

	want := IssueDeliverySubIssues{Total: 153, Done: 51, Cancelled: 51}
	if got != want {
		t.Fatalf("tally = %+v, want %+v", got, want)
	}
	if catalog.lists != 1 || catalog.gets != 0 {
		t.Fatalf("catalog reads: %d lists, %d single-key gets; want 1 list and no per-row gets", catalog.lists, catalog.gets)
	}
}
