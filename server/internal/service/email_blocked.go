package service

import (
	"context"
	"errors"
	"html"
	"net"
	"net/mail"
	"strings"

	"github.com/resend/resend-go/v2"
)

// BlockedIssueNotice contains only the summary visible in a subscriber's
// inbox. The linked issue still requires a signed-in, authorized reader.
type BlockedIssueNotice struct {
	RepositoryChange bool
	Identifier       string
	Title            string
	Link             string
	Language         string
}

func (n BlockedIssueNotice) heading() string {
	if n.RepositoryChange {
		switch n.Language {
		case "zh-Hant":
			return "Multica · 程式碼倉庫更新"
		case "zh-Hans", "zh-CN", "zh":
			return "Multica · 代码仓更新"
		default:
			return "Multica · Repository updated"
		}
	}
	switch n.Language {
	case "zh-Hant":
		return "Multica · 任務已阻塞"
	case "zh-Hans", "zh-CN", "zh":
		return "Multica · 任务已阻塞"
	default:
		return "Multica · Issue blocked"
	}
}

func (n BlockedIssueNotice) summary() string {
	title := []rune(strings.Join(strings.Fields(n.Title), " "))
	if len(title) > 160 {
		title = append(title[:160], '…')
	}
	return n.Identifier + " · " + string(title)
}

func (n BlockedIssueNotice) Text() string {
	// Plain text in Feishu can still contain inline mention tags.
	summary := strings.NewReplacer("<", "＜", ">", "＞").Replace(n.summary())
	return strings.TrimSpace(n.heading() + "\n" + summary + "\n" + n.Link)
}

func (n BlockedIssueNotice) emailHTML() string {
	body := "<p>" + html.EscapeString(n.summary()) + "</p>"
	if n.Link != "" {
		body += "<p><a href=\"" + html.EscapeString(n.Link) + "\">" + html.EscapeString(n.Link) + "</a></p>"
	}
	return body
}

func (s *EmailService) SendBlockedIssueNotice(ctx context.Context, to string, n BlockedIssueNotice) error {
	address, err := mail.ParseAddress(to)
	if err != nil || address.Address != to || strings.ContainsAny(to, "\r\n") {
		return errors.New("invalid notification email address")
	}
	if s.smtpHost != "" {
		return s.sendSMTP(to, n.heading(), n.emailHTML())
	}
	if s.client == nil {
		return errors.New("notification email is not configured")
	}
	_, err = s.client.Emails.SendWithContext(ctx, &resend.SendEmailRequest{
		From: s.fromEmail, To: []string{to}, Subject: n.heading(), Html: n.emailHTML(),
	})
	return err
}

// EmailNeverConnected reports a send that failed before any connection was
// open. Only then is a second send certain not to deliver a duplicate.
func EmailNeverConnected(err error) bool {
	var op *net.OpError
	return errors.As(err, &op) && op.Op == "dial"
}
