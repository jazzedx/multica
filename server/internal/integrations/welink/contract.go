// Package welink holds the WeLink notification sender skeleton (VTX-409 A-2):
// the notification-center channel, the optional group webhook channel, the
// error/backoff contract, the mock upstream and the OAuth binding state
// machine. No real credential or WeLink endpoint is used until the sender gate
// is explicitly switched from the mock upstream to the real one (VTX-410 B).
package welink

import (
	"strings"
	"unicode/utf8"
)

// Events a WeLink notification policy can be configured for.
const (
	EventOpsAlert          = "ops_alert"
	EventBlockedTask       = "blocked_task"
	EventAgentNotification = "agent_notification"
)

// Alert levels, ordered critical > warning > info.
const (
	LevelCritical = "critical"
	LevelWarning  = "warning"
	LevelInfo     = "info"
)

// Channels and recipient kinds.
const (
	ChannelNotificationCenter = "notification_center"

	RecipientKindDM    = "dm"
	RecipientKindGroup = "group"
)

// Queue row statuses.
const (
	QueueStatusPending = "pending"
	QueueStatusSent    = "sent"
	QueueStatusFailed  = "failed"
	QueueStatusExpired = "expired"
)

// Delivery log row statuses. A retrying row is written whenever the sender
// scheduled a backoff, so the settings page can show it as such.
const (
	LogStatusSent     = "sent"
	LogStatusFailed   = "failed"
	LogStatusRetrying = "retrying"
	LogStatusExpired  = "expired"
)

// messages/v2/send result codes (02-evidence). The mock upstream answers with
// these exact codes; the real upstream does too.
const (
	CodeSuccess     = "0"
	CodeNotFollowed = "51019" // the recipient has not followed the app; no retry
	CodeRateLimited = "48503" // frequency limit; retry with backoff
)

// messages/v2/send limits (02-evidence).
const (
	MaxTitleBytes   = 128
	MaxContentBytes = 512
	MaxRecipients   = 1000
	// MaxWebhookTextRunes is the WeLink group robot webhook content.text limit
	// (1~500 characters).
	MaxWebhookTextRunes = 500
)

// Strong-reminder fallback copy (VTX-410 B): while the Xiaowei strong
// reminder permission is not granted, a critical alert is delivered to the
// notification center with a line that explains the weaker channel.
const (
	criticalFallbackNote = "严重告警：当前仅通过 WeLink 通知中心提醒，未启用强提醒。"
)

// Message is the card content built for one event occurrence.
type Message struct {
	Title   string
	Content string
	URLPath string
}

// Normalized trims and bounds the card fields to what messages/v2/send
// accepts: title ≤128B, content ≤512B, cut on a UTF-8 boundary.
func (m Message) Normalized() Message {
	m.Title = TruncateBytes(strings.TrimSpace(m.Title), MaxTitleBytes)
	m.Content = TruncateBytes(strings.TrimSpace(m.Content), MaxContentBytes)
	m.URLPath = strings.TrimSpace(m.URLPath)
	return m
}

// Payload is what the queue stores as JSONB for one recipient.
type Payload struct {
	Title   string `json:"title"`
	Content string `json:"content"`
	URLPath string `json:"url_path,omitempty"`
	Level   string `json:"level,omitempty"`
}

// Payload builds the stored payload from a message and the alert level.
func (m Message) Payload(level string) Payload {
	normalized := m.Normalized()
	return Payload{
		Title:   normalized.Title,
		Content: normalized.Content,
		URLPath: normalized.URLPath,
		Level:   level,
	}
}

// Message reads the stored payload back.
func (p Payload) Message() Message {
	return Message{Title: p.Title, Content: p.Content, URLPath: p.URLPath}
}

// TruncateBytes returns at most max bytes of s without splitting a rune,
// ending with an ellipsis when something was cut.
func TruncateBytes(s string, max int) string {
	if max <= 0 {
		return ""
	}
	if len(s) <= max {
		return s
	}
	const ellipsis = "…"
	budget := max - len(ellipsis)
	if budget <= 0 {
		return trimRuneBoundary(s, max)
	}
	return trimRuneBoundary(s, budget) + ellipsis
}

func trimRuneBoundary(s string, max int) string {
	if len(s) <= max {
		return s
	}
	cut := max
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	return s[:cut]
}

func truncateRunes(s string, max int) string {
	if max <= 0 || len(s) <= max {
		return s
	}
	return trimRuneBoundary(s, max)
}

// TruncateRunes returns at most max characters of s, cut on a rune boundary.
func TruncateRunes(s string, max int) string {
	if max <= 0 {
		return ""
	}
	runes := []rune(s)
	if len(runes) <= max {
		return s
	}
	return string(runes[:max])
}

// LevelRank orders the policy levels; unknown or empty levels rank lowest.
func LevelRank(level string) int {
	switch strings.ToLower(strings.TrimSpace(level)) {
	case LevelCritical:
		return 3
	case LevelWarning:
		return 2
	case LevelInfo:
		return 1
	}
	return 0
}

// LevelAtLeast reports whether an event at level passes a policy min_level.
// An empty min_level means the policy does not filter.
func LevelAtLeast(level, minLevel string) bool {
	if strings.TrimSpace(minLevel) == "" {
		return true
	}
	return LevelRank(level) >= LevelRank(minLevel)
}
