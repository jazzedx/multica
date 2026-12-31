package main

import "maps"

// forkConcurrentIndexCleanups holds the fork's own entries of
// concurrentIndexCleanups, apart from upstream's so that a merge touches only
// upstream's list. The rules are the same: every up migration that builds an
// index concurrently is listed here with the index it builds.
var forkConcurrentIndexCleanups = map[string]string{
	"90765_user_password_identity":                               "user_password_identity",
	"90767_password_handle_unique":                               "password_handle_unique",
	"90770_workspace_server_identity":                            "workspace_server_identity",
	"90771_workspace_server_due":                                 "workspace_server_due",
	"90773_workspace_relay_id_idx":                               "workspace_relay_id_idx",
	"90775_workspace_relay_workspace_idx":                        "workspace_relay_workspace_idx",
	"90786_doc_sync_source_index":                                "doc_sync_source_workspace_idx",
	"90787_doc_sync_link_index":                                  "doc_sync_link_source_external_idx",
	"90788_doc_sync_run_index":                                   "doc_sync_run_source_started_idx",
	"90797_delivery_package_workspace_project_key":               "uq_delivery_package_workspace_project",
	"90798_delivery_package_workspace_position_idx":              "idx_delivery_package_workspace_position",
	"90869_daemon_credential_hash":                               "idx_daemon_credential_hash",
	"90870_daemon_credential_user_daemon":                        "idx_daemon_credential_user_daemon",
	"90871_repository_commit_stats_computed_at":                  "idx_repository_commit_stats_computed_at",
	"90873_workspace_machine_key":                                "workspace_machine_key",
	"90876_workspace_service_account_user":                       "workspace_service_account_user_key",
	"90879_experience_feedback_workspace_updated_idx":            "idx_experience_feedback_workspace_updated",
	"90880_experience_feedback_workspace_status_idx":             "idx_experience_feedback_workspace_status",
	"90883_attachment_feedback_idx":                              "idx_attachment_feedback",
	"90890_build_deployments_index":                              "uq_build_deployments_workspace_version",
	"90892_experience_feedback_source_idx":                       "idx_experience_feedback_workspace_source",
	"90914_experience_feedback_linked_issue_idx":                 "idx_experience_feedback_linked_issue",
	"90915_experience_feedback_additional_issues_idx":            "idx_experience_feedback_additional_issues",
	"90917_experience_feedback_event_feedback_idx":               "idx_experience_feedback_event_feedback",
	"90918_experience_feedback_comment_feedback_idx":             "idx_experience_feedback_comment_feedback",
	"90919_experience_feedback_idempotency_feedback_idx":         "idx_experience_feedback_idempotency_feedback",
	"90946_dingtalk_app_connection_owner_idx":                    "uq_dingtalk_app_connection_owner_ws",
	"90947_dingtalk_app_connection_workspace_idx":                "idx_dingtalk_app_connection_workspace",
	"90950_site_app_connection_owner_idx":                        "uq_site_app_connection_owner_ws",
	"90951_site_app_connection_workspace_idx":                    "idx_site_app_connection_workspace",
	"90952_chat_share_session":                                   "chat_share_session_idx",
	"20261225073015_welink_push_queue_due_idx":                   "idx_welink_push_queue_due",
	"20261225073023_welink_delivery_log_workspace_idx":           "idx_welink_delivery_log_workspace_created",
	"20261228014204_issue_relation_link_unique_idx":              "idx_issue_relation_link_unique",
	"20261228014205_issue_relation_link_target_idx":              "idx_issue_relation_link_target",
	"20261229021954_repository_activity_snapshots_workspace_idx": "repository_activity_snapshots_workspace_idx",
	"20261229021953_repository_activity_snapshots_observed_idx":  "repository_activity_snapshots_observed_idx",
	"20261230033624_welink_log_workspace_page_idx":               "idx_welink_log_workspace_page",
	"20261230033641_welink_log_attempt_idx":                      "idx_welink_log_attempt",
	"20261230120100_attachment_feedback_comment_idx":             "idx_attachment_feedback_comment",
	"20261230111956_welink_agent_notification_idem_idx":          "idx_welink_push_queue_agent_idem",
	"20261231063731_welink_connected_app_delivery_idx":           "idx_welink_app_call_delivery_delivery",
}

func withForkIndexCleanups(upstream map[string]string) map[string]string {
	all := maps.Clone(upstream)
	maps.Copy(all, forkConcurrentIndexCleanups)
	return all
}
