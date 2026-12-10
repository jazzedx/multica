package auth

import (
	"os"
	"strings"
)

// IsDevEnv reports whether appEnv is explicitly one of the allowlisted local
// or test environments ("development", "dev", "local", "test"). Every other
// value — including empty, "production", "prod", "staging", or typos — is
// treated as production so unsafe dev fallbacks fail closed.
func IsDevEnv(appEnv string) bool {
	switch strings.ToLower(strings.TrimSpace(appEnv)) {
	case "development", "dev", "local", "test":
		return true
	default:
		return false
	}
}

// IsProductionEnv reports whether the current process's APP_ENV should be
// treated as production (any value outside the dev/test allowlist).
func IsProductionEnv() bool {
	return !IsDevEnv(os.Getenv("APP_ENV"))
}

// VerificationBypassEnv configures the development-only switch that skips
// e-mail verification codes entirely. It is intentionally a separate switch
// from MULTICA_DEV_VERIFICATION_CODE: this one accepts any non-empty code,
// which is useful for local automation that must click through a login page.
const VerificationBypassEnv = "MULTICA_DISABLE_VERIFICATION_CODE"

// VerificationCodeBypassEnabled reports whether verification codes are
// disabled. The switch is honored only in an allowlisted dev/test APP_ENV, so
// a stray environment variable can never weaken a production deployment.
func VerificationCodeBypassEnabled() bool {
	if IsProductionEnv() {
		return false
	}
	value := strings.TrimSpace(os.Getenv(VerificationBypassEnv))
	return value == "1" || strings.EqualFold(value, "true")
}

// ValidateJWTSecretForEnv validates secret whenever appEnv is not an
// allowlisted dev/test environment.
func ValidateJWTSecretForEnv(secret, appEnv string) error {
	if IsDevEnv(appEnv) {
		return nil
	}
	return ValidateJWTSecret(secret)
}
