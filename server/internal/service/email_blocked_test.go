package service

import (
	"errors"
	"fmt"
	"net"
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

func TestEmailNeverConnected(t *testing.T) {
	msg := BlockedIssueNotice{Identifier: "QA-5", Title: "demo"}
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	_, port, _ := net.SplitHostPort(listener.Addr().String())
	svc := &EmailService{smtpHost: "127.0.0.1", smtpPort: port, fromEmail: "noreply@example.test"}
	go func() {
		// Accept, then hang up: the connection existed, so nothing is certain.
		if conn, err := listener.Accept(); err == nil {
			conn.Close()
		}
	}()
	if err := svc.SendBlockedIssueNotice(t.Context(), "a@example.test", msg); err == nil || EmailNeverConnected(err) {
		t.Fatalf("dropped connection: %v", err)
	}
	listener.Close()
	if err := svc.SendBlockedIssueNotice(t.Context(), "a@example.test", msg); !EmailNeverConnected(err) {
		t.Fatalf("refused connection: %v", err)
	}
	for _, err := range []error{nil, errors.New("rejected"), fmt.Errorf("smtp end data: %w", &net.OpError{Op: "read", Err: errors.New("timeout")})} {
		if EmailNeverConnected(err) {
			t.Errorf("%v counted as never connected", err)
		}
	}
}
