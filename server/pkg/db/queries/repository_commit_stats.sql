-- name: ListRepositoryCommitStats :many
SELECT sha, additions, deletions
FROM repository_commit_stats
WHERE repository_id = @repository_id
  AND sha = ANY(@shas::text[]);

-- name: UpsertRepositoryCommitStats :exec
INSERT INTO repository_commit_stats (repository_id, sha, additions, deletions)
VALUES (@repository_id, @sha, @additions, @deletions)
ON CONFLICT (repository_id, sha) DO UPDATE
SET additions = EXCLUDED.additions,
    deletions = EXCLUDED.deletions,
    computed_at = now();
