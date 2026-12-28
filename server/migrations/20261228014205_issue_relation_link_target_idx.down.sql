-- Reverts 20261228014205_issue_relation_link_target_idx.up.sql.
DROP INDEX CONCURRENTLY IF EXISTS idx_issue_relation_link_target;
