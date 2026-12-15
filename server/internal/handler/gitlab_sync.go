package handler

import (
	"context"
	"encoding/json"
	"regexp"
	"strings"
)

const syncPreview = "gitlab_sync_preview"
const syncPublish = "gitlab_sync_publish"

var syncFields = []string{"component", "pr", "before", "merge", "ticket", "reviewers", "test_evidence"}
var syncPatterns = map[string]*regexp.Regexp{
	"component":     regexp.MustCompile(`^ps-vertex-(actor|agent-service|agent-tool|ai-algorithm|cad-kernel|webs)$`),
	"pr":            regexp.MustCompile(`^[1-9][0-9]{0,8}$`),
	"before":        regexp.MustCompile(`^[0-9a-f]{40}$`),
	"merge":         regexp.MustCompile(`^[0-9a-f]{40}$`),
	"ticket":        regexp.MustCompile(`^VERT-[1-9][0-9]{0,8}$`),
	"reviewers":     regexp.MustCompile(`^[a-zA-Z0-9_.-]{1,64}(,[a-zA-Z0-9_.-]{1,64}){0,7}$`),
	"test_evidence": regexp.MustCompile(`^[^\x00-\x1f\x7f-\x9f]{1,512}$`),
	"digest":        regexp.MustCompile(`^[0-9a-f]{64}$`),
}

func syncKeys(name string) []string {
	if name == syncPublish {
		return append(append([]string{}, syncFields...), "digest")
	}
	return syncFields
}

func gitlabSyncTools() []any {
	var tools []any
	if err := json.Unmarshal(poissonToolList, &tools); err != nil {
		panic(err)
	}
	for _, name := range []string{syncPreview, syncPublish} {
		keys := syncKeys(name)
		properties := map[string]any{}
		for _, key := range keys {
			properties[key] = map[string]string{"type": "string", "pattern": syncPatterns[key].String()}
		}
		description := "Preview the exact component change from a merged Gitea PR and the caller's GitLab personal branch."
		if name == syncPublish {
			description = "Create the reviewed personal branch using the digest explicitly confirmed by the private browser sender. Read back its commit."
		}
		tools = append(tools, map[string]any{"name": name, "description": description,
			"inputSchema": map[string]any{"type": "object", "additionalProperties": false, "required": keys, "properties": properties},
			"annotations": map[string]bool{"readOnlyHint": name == syncPreview, "destructiveHint": false, "idempotentHint": true}})
	}
	return tools
}

func (h *Handler) allowSync(ctx context.Context, run poissonRun, name string, args map[string]json.RawMessage) bool {
	if !h.poissonQuery.syncEnabled(run) || (name != syncPreview && name != syncPublish) {
		return false
	}
	keys := syncKeys(name)
	if len(keys) != len(args) {
		return false
	}
	var digest string
	for _, key := range keys {
		var text string
		if json.Unmarshal(args[key], &text) != nil || !syncPatterns[key].MatchString(text) {
			return false
		}
		if key == "digest" {
			digest = text
		}
	}
	if name == syncPreview {
		return true
	}
	// Consume once, before retrieving a password. A timeout requires a fresh preview and approval.
	tag, err := h.DB.Exec(ctx, `UPDATE agent_task_queue SET context=context-'gitlab_sync_digest'
        WHERE id=$1 AND context->>'gitlab_sync_digest'=$2 AND status IN ('running','dispatched')
        AND (extract(epoch from dispatched_at)*1000000)::bigint=$3`, run.Task, digest, run.Dispatch)
	return err == nil && tag.RowsAffected() == 1
}

func syncScope(run poissonRun) string {
	return strings.Join([]string{run.User, run.Workspace, run.Agent, run.Chat}, "/")
}
