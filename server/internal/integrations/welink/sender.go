package welink

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
	"time"
)

// Mode is the sender's explicit upstream gate. "mock" is the inert default:
// nothing leaves the process. "real" must be selected explicitly and needs a
// real Upstream; there is no implicit fallback from real to mock.
type Mode string

const (
	ModeMock Mode = "mock"
	ModeReal Mode = "real"
)

// ErrRealUpstreamNotConfigured is returned when the gate is switched to the
// real upstream without one wired in (VTX-410 B does that wiring).
var ErrRealUpstreamNotConfigured = errors.New("weLink sender: real upstream is not configured")

// Config controls the sender: the upstream gate, the retry budget, the TTLs
// and the send quota.
type Config struct {
	UpstreamMode   Mode
	MaxAttempts    int
	BackoffBase    time.Duration
	BackoffMax     time.Duration
	AlertTTL       time.Duration
	BlockedTTL     time.Duration
	QuotaPerMinute int
	WebhookEnabled bool
	// StrongReminder is reserved for the Phase B Xiaowei strong-reminder
	// channel (权限获批后叠加); A-2 only carries the configuration slot.
	StrongReminder bool
}

// DefaultConfig returns the inert A-2 defaults: mock upstream, 2h alert TTL,
// a relaxed blocked-task TTL, exponential backoff and the API quota.
func DefaultConfig() Config {
	return Config{
		UpstreamMode:   ModeMock,
		MaxAttempts:    5,
		BackoffBase:    30 * time.Second,
		BackoffMax:     30 * time.Minute,
		AlertTTL:       2 * time.Hour,
		BlockedTTL:     24 * time.Hour,
		QuotaPerMinute: 1500,
		WebhookEnabled: false,
	}
}

func (c Config) withDefaults() Config {
	d := DefaultConfig()
	if c.UpstreamMode == "" {
		c.UpstreamMode = d.UpstreamMode
	}
	if c.MaxAttempts <= 0 {
		c.MaxAttempts = d.MaxAttempts
	}
	if c.BackoffBase <= 0 {
		c.BackoffBase = d.BackoffBase
	}
	if c.BackoffMax <= 0 {
		c.BackoffMax = d.BackoffMax
	}
	if c.AlertTTL <= 0 {
		c.AlertTTL = d.AlertTTL
	}
	if c.BlockedTTL <= 0 {
		c.BlockedTTL = d.BlockedTTL
	}
	if c.QuotaPerMinute == 0 {
		c.QuotaPerMinute = d.QuotaPerMinute
	}
	return c
}

// TTLFor returns the queue TTL for an event: alerts expire quickly so a late
// card is never delivered after the fact, blocked tasks are relaxed.
func (c Config) TTLFor(event string) time.Duration {
	if event == EventBlockedTask {
		if c.BlockedTTL > 0 {
			return c.BlockedTTL
		}
		return DefaultConfig().BlockedTTL
	}
	if c.AlertTTL > 0 {
		return c.AlertTTL
	}
	return DefaultConfig().AlertTTL
}

// ConfigFromEnv reads the sender settings from the process environment.
// Unset variables keep their defaults; a present value that cannot be parsed
// is an error so a typo does not silently change the gate.
func ConfigFromEnv() (Config, error) {
	return configFrom(os.Getenv)
}

func configFrom(getenv func(string) string) (Config, error) {
	cfg := DefaultConfig()
	if v := strings.TrimSpace(getenv("MULTICA_WELINK_UPSTREAM")); v != "" {
		switch Mode(v) {
		case ModeMock, ModeReal:
			cfg.UpstreamMode = Mode(v)
		default:
			return cfg, fmt.Errorf("MULTICA_WELINK_UPSTREAM must be mock or real, got %q", v)
		}
	}
	intVar := func(name string, dst *int) error {
		v := strings.TrimSpace(getenv(name))
		if v == "" {
			return nil
		}
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 {
			return fmt.Errorf("%s must be a non-negative integer, got %q", name, v)
		}
		*dst = n
		return nil
	}
	durVar := func(name string, dst *time.Duration) error {
		v := strings.TrimSpace(getenv(name))
		if v == "" {
			return nil
		}
		d, err := time.ParseDuration(v)
		if err != nil || d <= 0 {
			return fmt.Errorf("%s must be a positive duration, got %q", name, v)
		}
		*dst = d
		return nil
	}
	if err := intVar("MULTICA_WELINK_MAX_ATTEMPTS", &cfg.MaxAttempts); err != nil {
		return cfg, err
	}
	if err := durVar("MULTICA_WELINK_BACKOFF_BASE", &cfg.BackoffBase); err != nil {
		return cfg, err
	}
	if err := durVar("MULTICA_WELINK_BACKOFF_MAX", &cfg.BackoffMax); err != nil {
		return cfg, err
	}
	if err := durVar("MULTICA_WELINK_ALERT_TTL", &cfg.AlertTTL); err != nil {
		return cfg, err
	}
	if err := durVar("MULTICA_WELINK_BLOCKED_TTL", &cfg.BlockedTTL); err != nil {
		return cfg, err
	}
	if err := intVar("MULTICA_WELINK_QUOTA_PER_MINUTE", &cfg.QuotaPerMinute); err != nil {
		return cfg, err
	}
	if v := strings.TrimSpace(getenv("MULTICA_WELINK_WEBHOOK_ENABLED")); v != "" {
		on, err := strconv.ParseBool(v)
		if err != nil {
			return cfg, fmt.Errorf("MULTICA_WELINK_WEBHOOK_ENABLED must be a boolean, got %q", v)
		}
		cfg.WebhookEnabled = on
	}
	return cfg, nil
}

// Classification is what one send attempt means for the queue row.
type Classification int

const (
	// ClassSuccess: the upstream accepted the message.
	ClassSuccess Classification = iota
	// ClassNotFollowed: code 51019 — mark the binding needs_follow, do not retry.
	ClassNotFollowed
	// ClassRetry: 48503, a network error or the local quota — back off and retry.
	ClassRetry
	// ClassFailed: any other upstream refusal — permanent failure, no retry.
	ClassFailed
)

// Result is the outcome of one send attempt.
type Result struct {
	Class  Classification
	Code   string
	ErrMsg string
}

// Cap declarations on a Result.
func (r Result) Retryable() bool   { return r.Class == ClassRetry }
func (r Result) NotFollowed() bool { return r.Class == ClassNotFollowed }

// Classify maps an upstream response and transport error to the contract:
// 0 → success, 51019 → needs_follow, 48503 / network → retry, else permanent.
func Classify(resp Response, err error) Result {
	if err != nil {
		return Result{Class: ClassRetry, ErrMsg: truncateRunes(err.Error(), MaxContentBytes)}
	}
	code := strings.TrimSpace(resp.Code)
	switch code {
	case CodeSuccess:
		return Result{Class: ClassSuccess, Code: code}
	case CodeNotFollowed:
		return Result{Class: ClassNotFollowed, Code: code, ErrMsg: orDefault(resp.ErrorMessage(), "recipient has not followed the WeLink app")}
	case CodeRateLimited:
		return Result{Class: ClassRetry, Code: code, ErrMsg: orDefault(resp.ErrorMessage(), "WeLink frequency limit")}
	default:
		msg := resp.ErrorMessage()
		if msg == "" {
			msg = "unexpected WeLink response code " + code
		}
		return Result{Class: ClassFailed, Code: code, ErrMsg: msg}
	}
}

func orDefault(v, fallback string) string {
	if strings.TrimSpace(v) == "" {
		return fallback
	}
	return v
}

// Backoff returns the delay before retrying after the given number of
// completed attempts (1-based): base, 2*base, 4*base … capped at max.
func Backoff(attempt int, base, max time.Duration) time.Duration {
	if base <= 0 {
		base = DefaultConfig().BackoffBase
	}
	if max <= 0 {
		max = DefaultConfig().BackoffMax
	}
	if attempt < 1 {
		attempt = 1
	}
	delay := base
	for i := 1; i < attempt; i++ {
		if delay >= max/2 {
			return max
		}
		delay *= 2
	}
	if delay > max {
		return max
	}
	return delay
}

// Sender performs one delivery attempt through the selected upstream. It is
// constructed behind the explicit gate in NewSenderFromConfig.
type Sender struct {
	cfg      Config
	upstream Upstream
	quota    *Quota
	now      func() time.Time
}

// NewSender builds a sender with the given upstream (a MockUpstream when nil).
// It does not enforce the gate — NewSenderFromConfig does.
func NewSender(cfg Config, upstream Upstream) *Sender {
	cfg = cfg.withDefaults()
	if upstream == nil {
		upstream = &MockUpstream{}
	}
	return &Sender{
		cfg:      cfg,
		upstream: upstream,
		quota:    NewQuota(cfg.QuotaPerMinute),
		now:      time.Now,
	}
}

// NewSenderFromConfig applies the explicit upstream gate: mock is always
// usable, real needs a wired real upstream, and an unknown mode fails closed.
// The caller must not start the consumer on an error rather than fall back to
// mock.
func NewSenderFromConfig(cfg Config, real Upstream) (*Sender, error) {
	cfg = cfg.withDefaults()
	switch cfg.UpstreamMode {
	case ModeMock:
		return NewSender(cfg, &MockUpstream{}), nil
	case ModeReal:
		if real == nil {
			return nil, ErrRealUpstreamNotConfigured
		}
		return NewSender(cfg, real), nil
	default:
		return nil, fmt.Errorf("weLink sender: unknown upstream mode %q", cfg.UpstreamMode)
	}
}

// Config returns a copy of the effective configuration.
func (s *Sender) Config() Config { return s.cfg }

// SendNotificationCenter sends one notification-center card to one WeLink
// userId. publicAccID is never set: that is what keeps the card in the
// notification center (v1 裁决 ①, 02-evidence).
func (s *Sender) SendNotificationCenter(ctx context.Context, welinkUserID string, msg Message) Result {
	if strings.TrimSpace(welinkUserID) == "" {
		return Result{Class: ClassFailed, Code: "unbound", ErrMsg: "recipient has no WeLink userId"}
	}
	if !s.quota.Allow(s.now()) {
		return Result{Class: ClassRetry, Code: "quota", ErrMsg: "local send quota exceeded"}
	}
	normalized := msg.Normalized()
	req := NotificationRequest{
		ToUserList: []string{welinkUserID},
		MsgType:    "text",
		MsgTitle:   normalized.Title,
		MsgContent: normalized.Content,
		URLPath:    normalized.URLPath,
	}
	resp, err := s.upstream.SendNotificationCenter(ctx, req)
	return Classify(resp, err)
}

// SendWebhook sends a text webhook message to a group channel token. The
// channel is optional and disabled by default; when disabled the attempt is a
// permanent failure, never a silent success. atAccounts are WeLink accounts
// to @ in the group: they are passed in atAccounts and prefixed as
// `@account` mentions in the text, as the webhook contract requires.
func (s *Sender) SendWebhook(ctx context.Context, token string, msg Message, atAccounts []string) Result {
	if !s.cfg.WebhookEnabled {
		return Result{Class: ClassFailed, Code: "webhook_disabled", ErrMsg: "webhook channel is disabled"}
	}
	if strings.TrimSpace(token) == "" {
		return Result{Class: ClassFailed, Code: "webhook_missing", ErrMsg: "webhook token is missing"}
	}
	if !s.quota.Allow(s.now()) {
		return Result{Class: ClassRetry, Code: "quota", ErrMsg: "local send quota exceeded"}
	}
	normalized := msg.Normalized()
	text := normalized.Title
	if normalized.Content != "" {
		text += "\n" + normalized.Content
	}
	if normalized.URLPath != "" {
		text += "\n" + normalized.URLPath
	}
	mentions := make([]string, 0, len(atAccounts))
	seen := make(map[string]bool, len(atAccounts))
	for _, account := range atAccounts {
		account = strings.TrimSpace(account)
		if account == "" || seen[account] {
			continue
		}
		seen[account] = true
		mentions = append(mentions, account)
		if len(mentions) == MaxAtAccounts {
			break
		}
	}
	if len(mentions) > 0 {
		prefix := make([]string, 0, len(mentions))
		for _, account := range mentions {
			prefix = append(prefix, "@"+account)
		}
		text = strings.Join(prefix, " ") + " " + text
	}
	req := WebhookRequest{
		MessageType: "text",
		Content:     WebhookContent{Text: TruncateRunes(text, MaxWebhookTextRunes)},
		TimeStamp:   s.now().UnixMilli(),
		UUID:        randomHex(16),
	}
	if len(mentions) > 0 {
		req.IsAt = true
		req.AtAccounts = mentions
	}
	resp, err := s.upstream.SendWebhook(ctx, token, req)
	return Classify(resp, err)
}

func randomHex(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		// crypto/rand should not fail; fall back to a time-derived value so a
		// webhook still goes out with a unique id.
		return strconv.FormatInt(time.Now().UnixNano(), 16)
	}
	return hex.EncodeToString(b)
}
