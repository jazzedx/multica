package auth

import (
	"context"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/golang-jwt/jwt/v5"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const PasswordVersionClaim = "password_version"

func PasswordEmailMode() bool { return os.Getenv("MULTICA_AUTH_MODE") == "password-email" }

func PasswordMode() bool {
	return os.Getenv("MULTICA_AUTH_MODE") == "password" || PasswordEmailMode()
}

func PasswordOrigin() string {
	return passwordOrigin(os.Getenv("FRONTEND_ORIGIN"))
}

func passwordOrigin(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.User != nil || raw != u.Scheme+"://"+u.Host {
		return ""
	}
	if u.Scheme == "https" || (u.Scheme == "http" && os.Getenv("MULTICA_ALLOW_HTTP_PASSWORD_LOGIN") == "true") {
		return raw
	}
	return ""
}

func ValidatePasswordMode() error {
	switch os.Getenv("MULTICA_AUTH_MODE") {
	case "", "email":
		return nil
	case "password-email":
		if strings.TrimSpace(os.Getenv("SMTP_HOST")) == "" && strings.TrimSpace(os.Getenv("RESEND_API_KEY")) == "" {
			return errors.New("password-email mode requires SMTP_HOST or RESEND_API_KEY")
		}
	case "password":
	default:
		return errors.New("invalid MULTICA_AUTH_MODE")
	}
	if PasswordOrigin() == "" {
		return errors.New("password mode requires an exact HTTPS FRONTEND_ORIGIN or explicit staging HTTP opt-in")
	}
	if os.Getenv("MULTICA_HTTP_PASSWORD_ORIGIN") != "" && SecondaryPasswordOrigin() == "" {
		return errors.New("MULTICA_HTTP_PASSWORD_ORIGIN requires an exact opted-in HTTP origin on a different hostname from the primary HTTPS origin")
	}
	if secret := strings.TrimSpace(os.Getenv("JWT_SECRET")); len(secret) < 32 || ValidateJWTSecret(secret) != nil {
		return errors.New("password mode requires a strong JWT_SECRET of at least 32 characters")
	}
	if os.Getenv("MULTICA_DEV_VERIFICATION_CODE") != "" {
		return errors.New("unset MULTICA_DEV_VERIFICATION_CODE for password mode")
	}
	return nil
}

// SecondaryPasswordOrigin is an optional ordinary HTTP sign-in on a distinct cookie host.
func SecondaryPasswordOrigin() string {
	raw := os.Getenv("MULTICA_HTTP_PASSWORD_ORIGIN")
	if raw == "" || !PasswordMode() || !strings.HasPrefix(passwordOrigin(raw), "http://") {
		return ""
	}
	primary, err := url.Parse(PasswordOrigin())
	secondary, _ := url.Parse(raw)
	if err != nil || primary.Scheme != "https" || strings.EqualFold(strings.TrimSuffix(primary.Hostname(), "."), strings.TrimSuffix(secondary.Hostname(), ".")) {
		return ""
	}
	return raw
}

func PasswordHTTPAllowed() bool {
	return PasswordMode() && (strings.HasPrefix(PasswordOrigin(), "http://") || SecondaryPasswordOrigin() != "")
}
func NewPasswordValid(value string) bool {
	return value != ""
}

// Version 1 stores a random 128-bit salt followed by a 256-bit PBKDF2-HMAC-SHA256 verifier.
func passwordKey(value string, salt []byte) []byte {
	key, err := pbkdf2.Key(sha256.New, value, salt, 600000, 32)
	if err != nil {
		panic("invalid PBKDF2 parameters")
	}
	return key
}
func HashPassword(value string) []byte {
	salt := make([]byte, 16)
	rand.Read(salt)
	return append(append([]byte{1}, salt...), passwordKey(value, salt)...)
}
func VerifyPassword(value string, verifier []byte) bool {
	valid := len(verifier) == 49 && verifier[0] == 1
	if !valid {
		verifier = make([]byte, 49)
	}
	match := subtle.ConstantTimeCompare(passwordKey(value, verifier[1:17]), verifier[17:])
	return valid && match == 1
}

func NewTemporaryPassword() string {
	var raw [32]byte
	rand.Read(raw[:])
	return base64.RawURLEncoding.EncodeToString(raw[:])
}
func ActivationDigest(code string) []byte { sum := sha256.Sum256([]byte(code)); return sum[:] }

func PasswordSessionValid(ctx context.Context, q *db.Queries, claims jwt.MapClaims) bool {
	version, _ := claims[PasswordVersionClaim].(string)
	if version == "" {
		return !PasswordMode()
	}
	if q == nil {
		return false
	}
	sub, _ := claims["sub"].(string)
	id, err := util.ParseUUID(sub)
	if err != nil {
		return false
	}
	epoch, err := util.ParseUUID(version)
	if err != nil {
		return false
	}
	valid, err := q.PasswordSessionCurrent(ctx, db.PasswordSessionCurrentParams{UserID: id, SessionVersion: epoch, RequireEmail: PasswordEmailMode()})
	return valid && err == nil
}

// SessionGuard rechecks a long-lived connection against the stored credential version.
type SessionGuard func(context.Context) bool

func (g SessionGuard) Valid() bool {
	if g == nil {
		return true
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	return g(ctx)
}
