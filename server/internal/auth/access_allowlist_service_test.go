package auth

import (
	"context"
	"errors"
	"testing"
)

func TestAccessExemptionLetsServiceAccountsThrough(t *testing.T) {
	t.Cleanup(func() {
		SetAccessAllowlist(nil)
		SetAccessExemption(nil)
	})
	a, err := ParseAccessAllowlist("*@example.com", func(_ context.Context, userID string) (string, error) {
		switch userID {
		case "svc":
			return "svc-ws@service.multica.invalid", nil
		case "person":
			return "person@other.com", nil
		}
		return "", nil
	})
	if err != nil {
		t.Fatal(err)
	}
	SetAccessAllowlist(a)
	ctx := context.Background()

	if err := CheckUserAccess(ctx, "svc", ""); !errors.Is(err, ErrAccessNotAllowed) {
		t.Fatalf("without the exemption the placeholder address is denied, got %v", err)
	}

	a, _ = ParseAccessAllowlist("*@example.com", a.lookup)
	SetAccessAllowlist(a)
	exemptErr := errors.New("db down")
	failing := true
	SetAccessExemption(func(_ context.Context, userID string) (bool, error) {
		if userID == "flaky" && failing {
			return false, exemptErr
		}
		return userID == "svc", nil
	})
	if err := CheckUserAccess(ctx, "svc", ""); err != nil {
		t.Fatalf("service account must pass, got %v", err)
	}
	if err := CheckUserAccess(ctx, "person", ""); !errors.Is(err, ErrAccessNotAllowed) {
		t.Fatalf("the exemption must not admit people outside the list, got %v", err)
	}
	if err := CheckUserAccess(ctx, "flaky", ""); !errors.Is(err, exemptErr) {
		t.Fatalf("exemption failures must surface, got %v", err)
	}
	// A session carrying an email is judged by the email alone.
	if err := CheckUserAccess(ctx, "svc", "svc-ws@service.multica.invalid"); !errors.Is(err, ErrAccessNotAllowed) {
		t.Fatalf("email credentials are not exempt, got %v", err)
	}
}
