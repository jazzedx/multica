package kbsync

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// Queryer is the API's database handle (pgx pool or tx).
type Queryer interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// Beginner starts the transaction one doc write needs.
type Beginner interface {
	Begin(ctx context.Context) (pgx.Tx, error)
}

// PgStore writes the local side of one source's sync.
type PgStore struct {
	db      Queryer
	begin   Beginner
	source  Source
	ownerID string
}

// NewStore binds a store to one source; every write is attributed to the
// source owner, the member whose domain account did the read.
func NewStore(db Queryer, begin Beginner, source Source) *PgStore {
	return &PgStore{db: db, begin: begin, source: source, ownerID: source.OwnerID}
}

const syncVersionMessage = "从外部知识库同步"

// Links loads the source's current page-to-local mapping, keyed by kind and
// external id.
func (s *PgStore) Links(ctx context.Context, sourceID string) (map[string]Link, error) {
	rows, err := s.db.Query(ctx, `SELECT external_id, external_parent_id, kind, local_id::text, title, content_hash, remote_updated_at
FROM doc_sync_link WHERE source_id = $1::uuid AND workspace_id = $2::uuid`, sourceID, s.source.WorkspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	links := make(map[string]Link)
	for rows.Next() {
		var link Link
		var updatedAt *time.Time
		if err := rows.Scan(&link.ExternalID, &link.ExternalParentID, &link.Kind, &link.LocalID, &link.Title, &link.ContentHash, &updatedAt); err != nil {
			return nil, err
		}
		if updatedAt != nil {
			link.RemoteUpdatedAt = *updatedAt
		}
		links[linkKey(link.Kind, link.ExternalID)] = link
	}
	return links, rows.Err()
}

func (s *PgStore) CreateFolder(ctx context.Context, folder Folder) (string, error) {
	var id string
	err := s.db.QueryRow(ctx, `INSERT INTO doc_folder (workspace_id, parent_id, title, created_by_type, created_by_id)
VALUES ($1::uuid, $2::uuid, $3, $4, $5::uuid) RETURNING id::text`,
		s.source.WorkspaceID, folder.ParentID, truncate(folder.Title, 200), s.source.OwnerType, s.ownerID).Scan(&id)
	if err != nil {
		return "", err
	}
	return id, nil
}

func (s *PgStore) UpdateFolder(ctx context.Context, folder Folder) error {
	tag, err := s.db.Exec(ctx, `UPDATE doc_folder SET parent_id = $2::uuid, title = $3, updated_at = now()
WHERE id = $1::uuid AND workspace_id = $4::uuid`,
		folder.ID, folder.ParentID, truncate(folder.Title, 200), s.source.WorkspaceID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return fmt.Errorf("folder %s no longer exists", folder.ID)
	}
	return nil
}

func (s *PgStore) CreateDoc(ctx context.Context, doc Doc) (string, error) {
	tx, err := s.begin.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer tx.Rollback(ctx)
	title := truncate(doc.Title, 300)
	var id string
	var revision int64
	if err := tx.QueryRow(ctx, `INSERT INTO doc (workspace_id, folder_id, title, content, created_by_type, created_by_id, updated_by_type, updated_by_id)
VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::uuid, $5, $6::uuid)
RETURNING id::text, revision`,
		s.source.WorkspaceID, doc.FolderID, title, doc.Content, s.source.OwnerType, s.ownerID).Scan(&id, &revision); err != nil {
		return "", err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO doc_version (doc_id, workspace_id, number, title, content, author_type, author_id, message, action)
VALUES ($1::uuid, $2::uuid, 1, $3, $4, $5, $6::uuid, $7, 'create')`,
		id, s.source.WorkspaceID, title, doc.Content, s.source.OwnerType, s.ownerID, syncVersionMessage); err != nil {
		return "", err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO doc_revision (doc_id, revision, content) VALUES ($1::uuid, $2, $3)`, id, revision, doc.Content); err != nil {
		return "", err
	}
	if err := tx.Commit(ctx); err != nil {
		return "", err
	}
	return id, nil
}

func (s *PgStore) UpdateDoc(ctx context.Context, doc Doc) error {
	tx, err := s.begin.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	title := truncate(doc.Title, 300)
	var versionCount int32
	var revision int64
	if err := tx.QueryRow(ctx, `SELECT version_count, revision FROM doc WHERE id = $1::uuid AND workspace_id = $2::uuid FOR UPDATE`,
		doc.ID, s.source.WorkspaceID).Scan(&versionCount, &revision); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("doc %s no longer exists", doc.ID)
		}
		return err
	}
	number := versionCount + 1
	revision++
	if _, err := tx.Exec(ctx, `UPDATE doc SET title = $3, content = $4, folder_id = $5::uuid,
revision = $6, version_count = $7, updated_by_type = $8, updated_by_id = $9::uuid, updated_at = now()
WHERE id = $1::uuid AND workspace_id = $2::uuid`,
		doc.ID, s.source.WorkspaceID, title, doc.Content, doc.FolderID, revision, number, s.source.OwnerType, s.ownerID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO doc_version (doc_id, workspace_id, number, title, content, author_type, author_id, message, action)
VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7::uuid, $8, 'edit')`,
		doc.ID, s.source.WorkspaceID, number, title, doc.Content, s.source.OwnerType, s.ownerID, syncVersionMessage); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO doc_revision (doc_id, revision, content) VALUES ($1::uuid, $2, $3)`, doc.ID, revision, doc.Content); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM doc_revision WHERE doc_id = $1::uuid AND revision < $2`, doc.ID, revision-50); err != nil {
		return err
	}
	// A live co-editing session would otherwise replay the text it holds over
	// the synced body; the remote copy is the only author for this doc.
	if _, err := tx.Exec(ctx, `DELETE FROM doc_collab_state WHERE doc_id = $1::uuid AND workspace_id = $2::uuid`, doc.ID, s.source.WorkspaceID); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func (s *PgStore) UpsertLink(ctx context.Context, sourceID string, link Link) error {
	_, err := s.db.Exec(ctx, `INSERT INTO doc_sync_link (workspace_id, source_id, external_id, external_parent_id, kind, local_id, title, content_hash, remote_updated_at)
VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::uuid, $7, $8, $9)
ON CONFLICT (source_id, external_id, kind) DO UPDATE SET
    external_parent_id = EXCLUDED.external_parent_id,
    local_id = EXCLUDED.local_id,
    title = EXCLUDED.title,
    content_hash = EXCLUDED.content_hash,
    remote_updated_at = EXCLUDED.remote_updated_at,
    updated_at = now()`,
		s.source.WorkspaceID, sourceID, link.ExternalID, truncate(link.ExternalParentID, 400), link.Kind, link.LocalID, truncate(link.Title, 300), link.ContentHash, nullableTime(link.RemoteUpdatedAt))
	return err
}

func (s *PgStore) DeleteLink(ctx context.Context, sourceID, externalID, kind string) error {
	_, err := s.db.Exec(ctx, `DELETE FROM doc_sync_link WHERE source_id = $1::uuid AND workspace_id = $2::uuid AND external_id = $3 AND kind = $4`,
		sourceID, s.source.WorkspaceID, externalID, kind)
	return err
}

// DeleteDoc removes the doc and everything hanging off it, the same rows a
// member's delete takes away.
func (s *PgStore) DeleteDoc(ctx context.Context, docID string) error {
	_, err := s.db.Exec(ctx, `WITH v AS (DELETE FROM doc_version WHERE doc_version.doc_id = $1::uuid AND doc_version.workspace_id = $2::uuid),
c AS (DELETE FROM doc_comment WHERE doc_comment.doc_id = $1::uuid AND doc_comment.workspace_id = $2::uuid),
s AS (DELETE FROM doc_collab_state WHERE doc_collab_state.doc_id = $1::uuid AND doc_collab_state.workspace_id = $2::uuid),
r AS (DELETE FROM doc_revision WHERE doc_revision.doc_id = $1::uuid)
DELETE FROM doc WHERE doc.id = $1::uuid AND doc.workspace_id = $2::uuid`,
		docID, s.source.WorkspaceID)
	return err
}

func (s *PgStore) DeleteFolder(ctx context.Context, folderID string) (bool, error) {
	tag, err := s.db.Exec(ctx, `DELETE FROM doc_folder f
WHERE f.id = $1::uuid AND f.workspace_id = $2::uuid
  AND NOT EXISTS (SELECT 1 FROM doc d WHERE d.folder_id = f.id AND d.workspace_id = f.workspace_id)
  AND NOT EXISTS (SELECT 1 FROM doc_folder c WHERE c.parent_id = f.id AND c.workspace_id = f.workspace_id)`,
		folderID, s.source.WorkspaceID)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func truncate(value string, limit int) string {
	value = strings.TrimSpace(value)
	if len([]rune(value)) <= limit {
		return value
	}
	return string([]rune(value)[:limit])
}

func nullableTime(value time.Time) any {
	if value.IsZero() {
		return nil
	}
	return value
}
