package welink

import (
	"net/url"
	"strings"
)

// OpsBoardScene is the scene label carried by ops_alert cards.
const OpsBoardScene = "运维看板"

// EventLabel is the settings-page label for a WeLink notify policy event enum
// (packages/views/welink-notify locales: blocked_task / ops_alert).
func EventLabel(event string) string {
	if def, ok := LookupEvent(event); ok {
		return def.Label
	}
	return "通知"
}

// BaseURLFromLink returns scheme://host of an absolute http(s) link, or "" for
// an empty or relative value.
func BaseURLFromLink(link string) string {
	parsed, err := url.Parse(strings.TrimSpace(link))
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return ""
	}
	return parsed.Scheme + "://" + parsed.Host
}

// BlockedTaskMessage builds a blocked_task card for a workspace from the
// event's catalog template.
func BlockedTaskMessage(workspaceName, identifier, title, baseURL string) Message {
	def, _ := LookupEvent(EventBlockedTask)
	return RenderTemplate(def, map[string]string{
		"工作区": workspaceName,
		"任务号": identifier,
		"标题":  title,
		"站点":  strings.TrimRight(strings.TrimSpace(baseURL), "/"),
	})
}
