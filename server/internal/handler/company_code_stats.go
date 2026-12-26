package handler

import (
	"context"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
)

// The company overview's code volume reads the same server-side cache the
// code activity page and pipeline board use: the per-member commit archive and
// the shared activity snapshots, deduplicated on (workspace, repository, sha).
// A workspace whose activity page was warmed through the snapshot cache
// therefore reports the same code totals in the overview and its detail.
const companyCodeRowsSQL = `
WITH rows AS (
    SELECT h.workspace_id, h.repository_id, r, h.updated_at AS stamp
    FROM repository_activity_history h
    CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(h.history->'Rows') = 'array' THEN h.history->'Rows' ELSE '[]'::jsonb END
    ) AS r
    WHERE h.workspace_id = ANY($1::uuid[])
    UNION ALL
    SELECT s.workspace_id, s.repository_id, r, s.refreshed_at AS stamp
    FROM repository_activity_snapshots s
    CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(s.history->'Commits') = 'array' THEN s.history->'Commits' ELSE '[]'::jsonb END
    ) AS r
    WHERE s.workspace_id = ANY($1::uuid[]) AND s.window_kind = 'history'
), commits AS (
    SELECT DISTINCT ON (rows.workspace_id, rows.repository_id, rows.r->>'sha')
           rows.workspace_id,
           COALESCE((rows.r->>'additions')::bigint, s.additions, 0) AS additions,
           COALESCE((rows.r->>'deletions')::bigint, s.deletions, 0) AS deletions,
           NULLIF(rows.r->>'committed_at', '')::timestamptz AS committed_at,
           COALESCE(rows.r->>'origin', '')::text AS origin,
           COALESCE((rows.r->>'upstream')::boolean, false) AS upstream
    FROM rows
    LEFT JOIN repository_commit_stats s
      ON s.repository_id = rows.repository_id AND s.sha = rows.r->>'sha'
    ORDER BY rows.workspace_id, rows.repository_id, rows.r->>'sha',
             (COALESCE(rows.r->>'origin', '') <> '') DESC,
             (COALESCE(rows.r->>'author_email', '') <> '') DESC, rows.stamp DESC
)
`

func listCompanyRepositoryCodeStats(ctx context.Context, tx pgx.Tx, workspaceIDs []pgtype.UUID, since, until pgtype.Timestamptz) ([]companyCodeStat, error) {
	rows, err := tx.Query(ctx, companyCodeRowsSQL+`
SELECT workspace_id,
       count(*) FILTER (WHERE committed_at >= $2 AND committed_at < $3)::bigint AS commits,
       COALESCE(SUM(additions) FILTER (WHERE committed_at >= $2 AND committed_at < $3), 0)::bigint AS additions,
       COALESCE(SUM(deletions) FILTER (WHERE committed_at >= $2 AND committed_at < $3), 0)::bigint AS deletions
FROM commits GROUP BY 1`, workspaceIDs, since, until)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var items []companyCodeStat
	for rows.Next() {
		var item companyCodeStat
		if err := rows.Scan(&item.workspaceID, &item.commits, &item.additions, &item.deletions); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

// companyOriginCount is one workspace's commits of the period in one origin
// class, read from the cached repository history.
type companyOriginCount struct {
	workspaceID string
	origin      string
	total       int64
}

// listCompanyWorkspaceOriginCounts reads the origin classes the cached
// repository history recorded for the period. The classification is the code
// pipeline board's evidence chain, saved on the snapshot's commit rows; a
// commit outside it (an upstream row, or one only the raw member archive
// holds) carries no origin and is left out.
func listCompanyWorkspaceOriginCounts(ctx context.Context, tx pgx.Tx, workspaceIDs []pgtype.UUID, since, until pgtype.Timestamptz) ([]companyOriginCount, error) {
	rows, err := tx.Query(ctx, companyCodeRowsSQL+`
SELECT workspace_id::text, origin, count(*)::bigint
FROM commits
WHERE committed_at >= $2::timestamptz AND committed_at < $3::timestamptz
  AND NOT upstream
  AND origin <> ''
GROUP BY 1, 2`, workspaceIDs, since, until)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var items []companyOriginCount
	for rows.Next() {
		var item companyOriginCount
		if err := rows.Scan(&item.workspaceID, &item.origin, &item.total); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func listCompanyWorkspaceMemberCode(ctx context.Context, tx pgx.Tx, workspaceIDs []pgtype.UUID, since, until pgtype.Timestamptz) ([]companyWorkspaceMemberCodeRow, error) {
	rows, err := tx.Query(ctx, companyCodeRowsSQL+`
, attributed AS (
    SELECT DISTINCT ON (rows.workspace_id, rows.repository_id, rows.r->>'sha')
           rows.workspace_id, rows.repository_id,
           COALESCE(rows.r->>'author', '')::text AS author,
           COALESCE(rows.r->>'author_email', '')::text AS author_email,
           COALESCE((rows.r->>'additions')::bigint, s.additions, 0) AS additions,
           COALESCE((rows.r->>'deletions')::bigint, s.deletions, 0) AS deletions,
           NULLIF(rows.r->>'committed_at', '')::timestamptz AS committed_at
    FROM rows
    LEFT JOIN repository_commit_stats s
      ON s.repository_id = rows.repository_id AND s.sha = rows.r->>'sha'
    ORDER BY rows.workspace_id, rows.repository_id, rows.r->>'sha',
             (COALESCE(rows.r->>'author_email', '') <> '') DESC, rows.stamp DESC
)
SELECT workspace_id, repository_id, author, author_email,
       count(*) FILTER (WHERE committed_at >= $2 AND committed_at < $3)::bigint AS commits,
       COALESCE(SUM(additions) FILTER (WHERE committed_at >= $2 AND committed_at < $3), 0)::bigint AS additions,
       COALESCE(SUM(deletions) FILTER (WHERE committed_at >= $2 AND committed_at < $3), 0)::bigint AS deletions
FROM attributed GROUP BY 1, 2, 3, 4`, workspaceIDs, since, until)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var items []companyWorkspaceMemberCodeRow
	for rows.Next() {
		var item companyWorkspaceMemberCodeRow
		if err := rows.Scan(&item.workspaceID, &item.repositoryID, &item.author, &item.authorEmail, &item.commits, &item.additions, &item.deletions); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func listCompanyMemberIdentities(ctx context.Context, tx pgx.Tx, workspaceIDs []pgtype.UUID) ([]companyMemberIdentity, error) {
	rows, err := tx.Query(ctx, `
SELECT m.workspace_id::text, m.user_id::text, u.name::text, u.email::text,
       COALESCE(u.git_name, ''), COALESCE(u.git_email, ''), COALESCE(u.github_login, '')
FROM member m JOIN "user" u ON u.id = m.user_id
WHERE m.workspace_id = ANY($1::uuid[]) AND u.kind = 'human'`, workspaceIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var items []companyMemberIdentity
	for rows.Next() {
		var item companyMemberIdentity
		if err := rows.Scan(&item.workspaceID, &item.userID, &item.name, &item.email, &item.gitName, &item.gitEmail, &item.githubLogin); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

// companyCodeAuthorBinding is one admin override that pins a git author name
// to a workspace member across every board (VTX-438).
type companyCodeAuthorBinding struct {
	workspaceID string
	authorKey   string
	userID      string
}

func listCompanyCodeAuthorBindings(ctx context.Context, tx pgx.Tx, workspaceIDs []pgtype.UUID) ([]companyCodeAuthorBinding, error) {
	rows, err := tx.Query(ctx, `
SELECT workspace_id::text, author_key, user_id::text
FROM repository_code_author_binding
WHERE workspace_id = ANY($1::uuid[])`, workspaceIDs)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var items []companyCodeAuthorBinding
	for rows.Next() {
		var item companyCodeAuthorBinding
		if err := rows.Scan(&item.workspaceID, &item.authorKey, &item.userID); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}
