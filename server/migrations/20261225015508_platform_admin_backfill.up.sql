-- Fork migration. On a fresh database it runs after every upstream migration,
-- on a deployed one possibly before upstream migrations merged later, so it
-- must not depend on running before any of them. Guard objects that may
-- already exist or be gone (IF EXISTS / IF NOT EXISTS).

-- VTX-380: write the legacy admin workspace's owners and admins into
-- global_admin so switching the company usage gate to platform administrators
-- does not drop anyone's access. appointed_by carries the migration source
-- marker (not a person's appointment); idempotent: an existing row is left
-- alone. A deployment that changed COMPANY_ADMIN_WORKSPACE_SLUG from vertex-ai
-- runs the same statement with its own slug.
INSERT INTO global_admin (user_id, appointed_by)
SELECT m.user_id, '00000000-0000-0000-0000-000000000380'::uuid
FROM member m
JOIN workspace w ON w.id = m.workspace_id
WHERE w.slug = 'vertex-ai'
  AND m.role IN ('owner', 'admin')
ON CONFLICT (user_id) DO NOTHING;
