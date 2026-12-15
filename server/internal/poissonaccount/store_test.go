package poissonaccount

import (
	"context"
	"encoding/base64"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

func TestFromEnvSecurityPrerequisites(t *testing.T) {
	const origin = "https://app.example.test"
	t.Setenv("APP_ENV", "production")
	t.Setenv("MULTICA_DEV_VERIFICATION_CODE", "")
	t.Setenv("FRONTEND_ORIGIN", origin)
	t.Setenv("JWT_SECRET", strings.Repeat("test", 8))
	t.Setenv("SMTP_HOST", "mail.example.test")
	t.Setenv("RESEND_API_KEY", "")
	t.Setenv(keyEnv, strings.Repeat("ab", 32))
	t.Setenv(keyEnv+"_FILE", "")
	pool := &pgxpool.Pool{}
	if FromEnv(pool, origin, origin) == nil {
		t.Fatal("expected configured store")
	}
	for _, tc := range []struct{ name, value string }{{"APP_ENV", "local"}, {"MULTICA_DEV_VERIFICATION_CODE", "000000"}, {"FRONTEND_ORIGIN", "http://localhost"}, {"JWT_SECRET", "short"}, {"SMTP_HOST", ""}, {keyEnv, ""}, {keyEnv, "invalid"}, {keyEnv + "_FILE", "also-set"}} {
		t.Run(tc.name+"/"+tc.value, func(t *testing.T) {
			t.Setenv(tc.name, tc.value)
			s := FromEnv(pool, origin, origin)
			if s != nil {
				t.Fatal("unsafe store enabled")
			}
			if _, _, err := s.Get(context.Background(), "user"); err != ErrUnavailable {
				t.Fatal("dispatch bypassed security gate")
			}
		})
	}
	if FromEnv(pool, "http://api.example.test", origin) != nil || FromEnv(pool, origin, "http://app.example.test") != nil {
		t.Fatal("insecure advertised URL accepted")
	}
	file := filepath.Join(t.TempDir(), "key")
	if err := os.WriteFile(file, []byte(base64.StdEncoding.EncodeToString([]byte(strings.Repeat("s", 32)))+"\n"), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv(keyEnv, "")
	t.Setenv(keyEnv+"_FILE", file)
	if FromEnv(pool, origin, origin) == nil {
		t.Fatal("valid mounted key rejected")
	}
}
