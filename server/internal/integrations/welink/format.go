package welink

import (
	"net/url"
	"strings"
)

// Notification card copy shared by every WeLink policy event. The title names
// the event with the same label the settings page shows for that policy enum,
// and the body carries the task number / scene when present and ends with the
// app home link:
//
//	标题： 【Multica通知】您有一条阻塞任务
//	正文： 任务 VTX-414 · <title>
//	       详细请访问: https://vertex-harness.poissonsoft.com
const (
	notifyTitlePrefix = "【Multica通知】您有一条"
	notifyDetailLabel = "详细请访问: "

	// OpsBoardScene is the scene label carried by ops_alert cards.
	OpsBoardScene = "运维看板"
)

// EventLabel is the settings-page label for a WeLink notify policy event enum
// (packages/views/welink-notify locales: blocked_task / ops_alert).
func EventLabel(event string) string {
	switch event {
	case EventBlockedTask:
		return "阻塞任务"
	case EventOpsAlert:
		return "运维告警"
	default:
		return "通知"
	}
}

// NotificationMessage builds the standard notification-center card for an
// event: title 【Multica通知】您有一条<label>, then the non-empty context lines,
// then 详细请访问: <base URL> when a base URL is known.
func NotificationMessage(event string, lines []string, baseURL string) Message {
	msg := Message{Title: notifyTitlePrefix + EventLabel(event)}
	var body []string
	for _, line := range lines {
		if line = strings.TrimSpace(line); line != "" {
			body = append(body, line)
		}
	}
	if base := strings.TrimRight(strings.TrimSpace(baseURL), "/"); base != "" {
		body = append(body, notifyDetailLabel+base)
	}
	msg.Content = strings.Join(body, "\n")
	return msg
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

// BlockedTaskMessage builds a blocked_task card from the issue identifier and
// title; the task number is included when present.
func BlockedTaskMessage(identifier, title, baseURL string) Message {
	identifier, title = strings.TrimSpace(identifier), strings.TrimSpace(title)
	var head string
	switch {
	case identifier != "" && title != "":
		head = "任务 " + identifier + " · " + title
	case identifier != "":
		head = "任务 " + identifier
	default:
		head = title
	}
	return NotificationMessage(EventBlockedTask, []string{head}, baseURL)
}
