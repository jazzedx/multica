CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_dingtalk_app_connection_owner_ws
    ON dingtalk_app_connection (scope, owner_id, app_slug, workspace_id);
