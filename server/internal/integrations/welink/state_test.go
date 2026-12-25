package welink

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
)

func newTestStateMachine(t *testing.T, now *time.Time) *StateMachine {
	t.Helper()
	m, err := NewStateMachine([]byte("test-welink-state-secret"), 10*time.Minute)
	if err != nil {
		t.Fatal(err)
	}
	m.now = func() time.Time { return *now }
	return m
}

func TestStateMachineIssueVerifyAndCallback(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	m := newTestStateMachine(t, &now)

	state, err := m.Issue("user-1", "ws-1")
	if err != nil || state == "" {
		t.Fatalf("issue = %q, %v", state, err)
	}
	claims, err := m.Verify(state)
	if err != nil {
		t.Fatalf("verify: %v", err)
	}
	if claims.UserID != "user-1" || claims.WorkspaceID != "ws-1" || claims.Nonce == "" {
		t.Fatalf("claims = %+v", claims)
	}

	// The callback exchanges the code for a WeLink userId and binds it to the
	// user named in the state.
	bound, err := m.Callback(context.Background(), state, "code-abc", MockExchange(map[string]string{"code-abc": "wx-77"}))
	if err != nil {
		t.Fatalf("callback: %v", err)
	}
	if bound.UserID != "user-1" || bound.WelinkUserID != "wx-77" || bound.Source != "oauth" {
		t.Fatalf("binding = %+v", bound)
	}
	// A state token is single-use: replaying the callback is refused.
	if _, err := m.Callback(context.Background(), state, "code-abc", MockExchange(nil)); !errors.Is(err, ErrStateReplayed) {
		t.Fatalf("replay err = %v, want ErrStateReplayed", err)
	}
}

func TestStateMachineRejectsBadSignature(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	m := newTestStateMachine(t, &now)
	state, err := m.Issue("user-1", "")
	if err != nil {
		t.Fatal(err)
	}
	payload, sig, _ := strings.Cut(state, ".")
	tampered := payload + "." + flipChar(sig)
	if _, err := m.Verify(tampered); !errors.Is(err, ErrStateSignature) {
		t.Fatalf("tampered err = %v, want ErrStateSignature", err)
	}
	// A different secret cannot verify the signature either.
	other, _ := NewStateMachine([]byte("another-secret"), time.Minute)
	if _, err := other.Verify(state); !errors.Is(err, ErrStateSignature) {
		t.Fatalf("other secret err = %v, want ErrStateSignature", err)
	}
	if _, err := m.Verify("not-a-state"); !errors.Is(err, ErrStateMalformed) {
		t.Fatalf("malformed err = %v, want ErrStateMalformed", err)
	}
}

func flipChar(s string) string {
	if s == "" {
		return "x"
	}
	b := []byte(s)
	if b[0] == 'A' {
		b[0] = 'B'
	} else {
		b[0] = 'A'
	}
	return string(b)
}

func TestStateMachineRejectsExpiredState(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	m := newTestStateMachine(t, &now)
	state, err := m.Issue("user-1", "")
	if err != nil {
		t.Fatal(err)
	}
	now = now.Add(11 * time.Minute)
	if _, err := m.Verify(state); !errors.Is(err, ErrStateExpired) {
		t.Fatalf("expired err = %v, want ErrStateExpired", err)
	}
}

func TestStateMachineCallbackValidation(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	m := newTestStateMachine(t, &now)
	state, _ := m.Issue("user-1", "")
	if _, err := m.Callback(context.Background(), state, "", MockExchange(nil)); !errors.Is(err, ErrExchangeCodeMissing) {
		t.Fatalf("empty code err = %v", err)
	}
	state, _ = m.Issue("user-1", "")
	if _, err := m.Callback(context.Background(), state, "c", func(context.Context, string) (string, error) { return " ", nil }); !errors.Is(err, ErrExchangeInvalid) {
		t.Fatalf("empty userId err = %v", err)
	}
	exchangeErr := errors.New("weLink exchange unavailable")
	state, _ = m.Issue("user-1", "")
	if _, err := m.Callback(context.Background(), state, "c", func(context.Context, string) (string, error) { return "", exchangeErr }); !errors.Is(err, exchangeErr) {
		t.Fatalf("exchange error = %v", err)
	}
}

func TestStateMachineNeedsSecret(t *testing.T) {
	if _, err := NewStateMachine(nil, time.Minute); !errors.Is(err, ErrStateSecretMissing) {
		t.Fatalf("nil secret err = %v", err)
	}
}
