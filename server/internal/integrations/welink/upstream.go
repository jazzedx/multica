package welink

import (
	"context"
	"strings"
	"sync"
)

// NotificationRequest is the messages/v2/send body for the notification
// center. publicAccID is deliberately absent: sending it turns the message
// into a public-account conversation instead of a notification-center card
// (02-evidence, v1 裁决 ①).
type NotificationRequest struct {
	ToUserList []string `json:"toUserList"`
	MsgType    string   `json:"msgType"`
	MsgTitle   string   `json:"msgTitle"`
	MsgContent string   `json:"msgContent"`
	URLPath    string   `json:"urlPath,omitempty"`
}

// WebhookRequest is the werobot/v1/webhook/send body. `content` is always
// called `text`; messageType only controls rendering (markdown is not
// rendered by the client), so the sender sends text. isAt/atAccounts @ the
// selected WeLink accounts; the text carries the same `@account` mentions so
// WeLink highlights them.
type WebhookRequest struct {
	MessageType string         `json:"messageType"`
	Content     WebhookContent `json:"content"`
	TimeStamp   int64          `json:"timeStamp"`
	UUID        string         `json:"uuid"`
	IsAt        bool           `json:"isAt,omitempty"`
	IsAtAll     bool           `json:"isAtAll,omitempty"`
	AtAccounts  []string       `json:"atAccounts,omitempty"`
}

// WebhookContent is the webhook body's text part.
type WebhookContent struct {
	Text string `json:"text"`
}

// Response is the shape both WeLink endpoints answer with: success is
// {"code":"0",...}, failure carries errMsg/errMsgEn (02-evidence).
type Response struct {
	Code     string `json:"code"`
	Message  string `json:"message"`
	Data     string `json:"data"`
	ErrMsg   string `json:"errMsg"`
	ErrMsgEn string `json:"errMsgEn"`
}

// ErrorMessage returns the most useful human-readable message of a response.
func (r Response) ErrorMessage() string {
	for _, s := range []string{r.ErrMsg, r.ErrMsgEn, r.Message} {
		if s = strings.TrimSpace(s); s != "" {
			return s
		}
	}
	return ""
}

// Upstream is the transport the sender talks to. The mock in A-2 answers with
// the same response shapes as the real API; VTX-410 B wires the real client.
type Upstream interface {
	SendNotificationCenter(ctx context.Context, req NotificationRequest) (Response, error)
	SendWebhook(ctx context.Context, token string, req WebhookRequest) (Response, error)
}

// MockUpstream is the A-2 upstream: no network, no credential. It answers
// success unless Respond / WebhookRespond scripts another reply, so error
// mapping, backoff and TTL are exercised against the real contract codes.
type MockUpstream struct {
	mu sync.Mutex
	// Respond decides the reply for a notification-center send. Nil answers
	// success (code "0").
	Respond func(req NotificationRequest) (Response, error)
	// WebhookRespond decides the reply for a webhook send. Nil answers success.
	WebhookRespond func(token string, req WebhookRequest) (Response, error)
	// Notifications and Webhooks record every call in order.
	Notifications []NotificationRequest
	Webhooks      []WebhookRequest
}

// SendNotificationCenter answers a notification-center send from the script.
func (m *MockUpstream) SendNotificationCenter(_ context.Context, req NotificationRequest) (Response, error) {
	m.mu.Lock()
	m.Notifications = append(m.Notifications, req)
	respond := m.Respond
	m.mu.Unlock()
	if respond != nil {
		return respond(req)
	}
	return SuccessResponse(), nil
}

// SendWebhook answers a webhook send from the script.
func (m *MockUpstream) SendWebhook(_ context.Context, token string, req WebhookRequest) (Response, error) {
	m.mu.Lock()
	m.Webhooks = append(m.Webhooks, req)
	respond := m.WebhookRespond
	m.mu.Unlock()
	if respond != nil {
		return respond(token, req)
	}
	return SuccessResponse(), nil
}

// SuccessResponse is the contract's success body.
func SuccessResponse() Response {
	return Response{Code: CodeSuccess, Message: "ok.", Data: "success"}
}

// Calls returns a copy of the recorded notification requests.
func (m *MockUpstream) Calls() []NotificationRequest {
	m.mu.Lock()
	defer m.mu.Unlock()
	return append([]NotificationRequest(nil), m.Notifications...)
}
