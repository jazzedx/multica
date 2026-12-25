package connectedapps

import (
	"encoding/json"
	"testing"
)

func TestDingTalkToolSlug(t *testing.T) {
	cases := []struct {
		server, tool, want string
	}{
		{"contact", "get_self", "DINGTALK_CONTACT_GET_SELF"},
		{"ai-search", "search_docs", "DINGTALK_AI_SEARCH_SEARCH_DOCS"},
		{"aitable", "create_record", "DINGTALK_AITABLE_CREATE_RECORD"},
	}
	for _, tc := range cases {
		if got := dingtalkToolSlug(tc.server, tc.tool); got != tc.want {
			t.Errorf("dingtalkToolSlug(%q, %q) = %q, want %q", tc.server, tc.tool, got, tc.want)
		}
	}
}

func TestDingTalkToolClassification(t *testing.T) {
	cases := []struct {
		slug string
		want string
	}{
		{"DINGTALK_CONTACT_GET_SELF", ClassRead},
		{"DINGTALK_CONTACT_SEARCH_USER", ClassRead},
		{"DINGTALK_DOC_CREATE_DOCUMENT", ClassWrite},
		{"DINGTALK_CHAT_SEND_MESSAGE", ClassSend},
		{"DINGTALK_DRIVE_DELETE_FILE", ClassDelete},
		{"DINGTALK_DOC_SHARE_DOCUMENT", ClassShare},
	}
	for _, tc := range cases {
		if got := Classify(DingTalkAppSlug, tc.slug, nil); got != tc.want {
			t.Errorf("Classify(%q) = %q, want %q", tc.slug, got, tc.want)
		}
	}
}

func TestParseDingTalkTokenMap(t *testing.T) {
	tok := parseDingTalkTokenMap(map[string]any{
		"accessToken":  "at-1",
		"refreshToken": "rt-1",
		"expiresIn":    float64(7200),
		"corpId":       "ding-corp",
		"corpName":     "Acme",
		"userId":       "u-1",
		"userName":     "Alice",
	}, 200)
	if tok.AccessToken != "at-1" || tok.RefreshToken != "rt-1" || tok.ExpiresIn != 7200 ||
		tok.CorpID != "ding-corp" || tok.CorpName != "Acme" || tok.UserID != "u-1" || tok.UserName != "Alice" || tok.Error != "" {
		t.Fatalf("unexpected token parse: %+v", tok)
	}
	errTok := parseDingTalkTokenMap(map[string]any{"code": "invalid_auth_code", "message": "bad code"}, 400)
	if errTok.AccessToken != "" || errTok.Error != "invalid_auth_code" || errTok.ErrorDesc != "bad code" {
		t.Fatalf("unexpected error token parse: %+v", errTok)
	}
}

func TestDingTalkEnvelope(t *testing.T) {
	ok := map[string]any{"success": true, "result": map[string]any{"deviceCode": "dc"}}
	if err := dingtalkEnvelopeError(ok, 200); err != nil {
		t.Fatalf("unexpected envelope error: %v", err)
	}
	if res := dingtalkEnvelopeResult(ok); strVal(res, "deviceCode") != "dc" {
		t.Fatalf("envelope result not unwrapped: %v", res)
	}
	bad := map[string]any{"success": false, "errorCode": "DENIED", "errorMsg": "no"}
	if err := dingtalkEnvelopeError(bad, 200); err == nil {
		t.Fatal("expected envelope error")
	}
}

func TestDingTalkToolResultError(t *testing.T) {
	raw, _ := json.Marshal(map[string]any{
		"isError": true,
		"content": []map[string]any{{"type": "text", "text": "permission denied"}},
	})
	isErr, msg := dingtalkToolResultError(raw)
	if !isErr || msg != "permission denied" {
		t.Fatalf("dingtalkToolResultError = (%v, %q), want (true, %q)", isErr, msg, "permission denied")
	}
	okRaw, _ := json.Marshal(map[string]any{"content": []map[string]any{{"type": "text", "text": "ok"}}})
	if isErr, _ := dingtalkToolResultError(okRaw); isErr {
		t.Fatal("non-error result flagged as error")
	}
}

func TestDingTalkRefreshTerminal(t *testing.T) {
	for _, reason := range []string{"invalid_grant", "expired_token", "invalid_client", "access_denied"} {
		if !dingtalkRefreshTerminal(reason) {
			t.Errorf("dingtalkRefreshTerminal(%q) = false, want true", reason)
		}
	}
	if dingtalkRefreshTerminal("server_error") {
		t.Error("transient server_error treated as terminal")
	}
}
