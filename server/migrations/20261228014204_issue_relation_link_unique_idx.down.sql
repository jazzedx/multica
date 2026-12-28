-- Reverts 20261228014204_issue_relation_link_unique_idx.up.sql.
DROP INDEX CONCURRENTLY IF EXISTS idx_issue_relation_link_unique;
