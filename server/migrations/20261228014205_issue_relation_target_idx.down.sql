-- Reverts 20261228014205_issue_relation_target_idx.up.sql.
DROP INDEX CONCURRENTLY IF EXISTS idx_issue_relation_target;
