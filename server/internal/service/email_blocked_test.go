package service

import (
	"strings"
	"testing"
)

func TestBlockedIssueNotice(t *testing.T) {
	msg := BlockedIssueNotice{Language: "zh-Hans", Identifier: "QA-5", Title: "<at user_id=\"all\">everyone</at>\r\n<b>demo</b>", Link: "https://app.example.test/team/issues/QA-5"}
	if strings.Contains(msg.Text(), "<at") || strings.Contains(msg.emailHTML(), "<b>") || strings.Contains(msg.emailHTML(), "\r") || !strings.Contains(msg.emailHTML(), "&lt;b&gt;demo") || !strings.Contains(msg.Text(), msg.Link) {
		t.Fatal("unsafe or incomplete blocked issue summary")
	}
	svc := &EmailService{}
	for _, address := range []string{"a@example.test\r\nBcc: b@example.test", "a@example.test,b@example.test", "Someone <a@example.test>"} {
		if err := svc.SendBlockedIssueNotice(t.Context(), address, msg); err == nil || !strings.Contains(err.Error(), "invalid") {
			t.Fatal("accepted non-single address")
		}
	}
	if err := svc.SendBlockedIssueNotice(t.Context(), "a@example.test", msg); err == nil {
		t.Fatal("unconfigured email transport accepted message")
	}
}
