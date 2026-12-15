package auth

import "testing"

func TestPasswordEmailModeRequiresConfiguredDelivery(t *testing.T) {
	t.Setenv("MULTICA_AUTH_MODE", "password-email")
	t.Setenv("FRONTEND_ORIGIN", "https://app.example.test")
	t.Setenv("JWT_SECRET", "3275bc1274306e64d8af93bfae9899d593a74d40")
	t.Setenv("MULTICA_DEV_VERIFICATION_CODE", "")
	t.Setenv("MULTICA_HTTP_PASSWORD_ORIGIN", "")
	t.Setenv("SMTP_HOST", "")
	t.Setenv("RESEND_API_KEY", "")
	if !PasswordMode() || ValidatePasswordMode() == nil {
		t.Fatal("member codes must use password sessions and require delivery")
	}
	t.Setenv("SMTP_HOST", "mail.example.test")
	if err := ValidatePasswordMode(); err != nil {
		t.Fatal(err)
	}
	t.Setenv("MULTICA_DEV_VERIFICATION_CODE", "123456")
	if ValidatePasswordMode() == nil {
		t.Fatal("member codes must not accept a fixed development code")
	}
}
