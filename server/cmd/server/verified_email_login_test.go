//go:build poisson_integration

package main

import (
	"bytes"
	"errors"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"testing"

	"github.com/multica-ai/multica/server/internal/analytics"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/events"
	"github.com/multica-ai/multica/server/internal/realtime"
	"github.com/multica-ai/multica/server/internal/service"
	"github.com/multica-ai/multica/server/internal/testutil"
)

func TestVerifiedEmailFirstLogin(t *testing.T) {
	t.Setenv("MULTICA_AUTH_MODE", "password-email")
	t.Setenv("MULTICA_MEMBER_CODE_DOMAINS", "Example.Test, second.test")
	t.Setenv("MULTICA_ALLOW_NEW_HANDLES", "true")
	t.Setenv("ALLOW_SIGNUP", "true")
	t.Setenv("SMTP_HOST", "127.0.0.1")
	t.Setenv("SMTP_PORT", "1")
	t.Setenv("JWT_SECRET", poissonKey())
	t.Setenv("RATE_LIMIT_AUTH", "100")
	t.Setenv("RATE_LIMIT_AUTH_VERIFY", "100")
	t.Setenv("MULTICA_DEV_VERIFICATION_CODE", "")
	pool := testutil.IsolatedDB(t, os.Getenv("POISSON_TEST_DATABASE_URL"))
	var router http.Handler
	site := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { router.ServeHTTP(w, r) }))
	defer site.Close()
	t.Setenv("FRONTEND_ORIGIN", site.URL)
	hub := realtime.NewHub()
	go hub.Run()
	type delivery struct{ email, code string }
	mail := make(chan delivery, 10)
	emailService := service.NewEmailService()
	captureMail := func(to, code string) error {
		mail <- delivery{to, code}
		return nil
	}
	emailService.SetVerificationCodeSender(captureMail)
	router, _ = NewRouterWithOptions(pool, hub, events.New(), analytics.NoopClient{}, nil, RouterOptions{EmailService: emailService})
	jar, _ := cookiejar.New(nil)
	browser := poissonClient{&http.Client{Transport: site.Client().Transport, Jar: jar}, site.URL}
	login := func(t *testing.T, identifier, password string, status int) {
		t.Helper()
		browser.request(t, "POST", "/auth/password/login", "", "", map[string]string{"identifier": identifier, "password": password}, status, nil)
	}
	t.Run("password-only account cannot receive or redeem a code", func(t *testing.T) {
		const email = "fixture@dev"
		const password = "saved test password"
		_, err := pool.Exec(t.Context(), `WITH member AS (
			INSERT INTO "user" (name, email) VALUES ('fixture', $1) RETURNING id
		) INSERT INTO user_password (user_id, password_verifier, password_login_email)
		SELECT id, $2, $1 FROM member`, email, auth.HashPassword(password))
		if err != nil {
			t.Fatal(err)
		}
		for _, address := range []string{email, "member@sub.example.test", "member@example.test.invalid"} {
			browser.request(t, "POST", "/auth/password/send-code", "", "", map[string]string{"email": address}, 200, nil)
			var count int
			if err := pool.QueryRow(t.Context(), `SELECT count(*) FROM verification_code WHERE email=$1`, address).Scan(&count); err != nil || count != 0 {
				t.Fatalf("unexpected verification codes for %s: count=%d, err=%v", address, count, err)
			}
		}
		const code = "132840"
		if _, err := pool.Exec(t.Context(), `INSERT INTO verification_code(email,code,code_hash,expires_at) VALUES ($1,'',$2,now()+interval '1 minute')`, email, auth.HashVerificationCode(email, code)); err != nil {
			t.Fatal(err)
		}
		browser.request(t, "POST", "/auth/password/verify-code", "", "", map[string]string{"email": email, "code": code}, 400, nil)
		login(t, email, password, 200)
	})
	browser.request(t, "POST", "/auth/password/start", "", "", map[string]string{"identifier": "fresh"}, 404, nil)
	verify := func(t *testing.T, email, code, password string) string {
		t.Helper()
		if _, err := pool.Exec(t.Context(), `INSERT INTO verification_code(email,code,code_hash,expires_at) VALUES ($1,'',$2,now()+interval '1 minute')`, email, auth.HashVerificationCode(email, code)); err != nil {
			t.Fatal(err)
		}
		var res struct {
			Temporary string `json:"temporary_password"`
		}
		browser.request(t, "POST", "/auth/password/verify-code", "", "", map[string]string{"email": email, "code": code, "new_password": password}, 200, &res)
		return res.Temporary
	}
	const old = "existing password"
	const proposed = "password supplied by a client"
	for _, tc := range []struct {
		name          string
		firstPassword string
		mustChange    bool
	}{
		{"code-only", "", false},
		{"older-client", proposed, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			address := tc.name + "@example.test"
			var id, previousVersion string
			verifier := auth.HashPassword(old)
			if err := pool.QueryRow(t.Context(), `INSERT INTO "user" (name,email) VALUES ($1,$2) RETURNING id`, tc.name, address).Scan(&id); err != nil {
				t.Fatal(err)
			}
			if err := pool.QueryRow(t.Context(), `INSERT INTO user_password(user_id,password_verifier,must_change_password) VALUES ($1,$2,$3) RETURNING session_version`, id, verifier, tc.mustChange).Scan(&previousVersion); err != nil {
				t.Fatal(err)
			}
			login(t, address, old, 401)
			if verify(t, address, "472318", tc.firstPassword) != "" {
				t.Fatal("first verification returned a new password for an existing credential")
			}
			var session, grant string
			var stored []byte
			var mustChange bool
			if err := pool.QueryRow(t.Context(), `SELECT session_version,password_login_email,password_verifier,must_change_password FROM user_password WHERE user_id=$1`, id).Scan(&session, &grant, &stored, &mustChange); err != nil {
				t.Fatal(err)
			}
			if session == previousVersion || grant != address || !bytes.Equal(stored, verifier) || mustChange != tc.mustChange {
				t.Fatal("first verification must bind the mailbox, rotate the session version and preserve the password")
			}
			login(t, tc.name, old, 401)
			login(t, address, proposed, 401)
			login(t, address, old, 200)
			if verify(t, address, "729483", proposed) != "" {
				t.Fatal("a later verification reissued the credential")
			}
			var same bool
			if err := pool.QueryRow(t.Context(), `SELECT session_version=$2 AND password_verifier=$3 FROM user_password WHERE user_id=$1`, id, session, verifier).Scan(&same); err != nil || !same {
				t.Fatal("later verification changed the session version or password")
			}
		})
	}
	const chosen = "chosen by mailbox owner"
	const custom = "custom@example.test"
	if verify(t, custom, "138902", chosen) != "" {
		t.Fatal("a user-selected initial password was returned")
	}
	login(t, custom, chosen, 200)
	const fresh = "new@second.test"
	generated := verify(t, fresh, "286492", "")
	if generated == "" {
		t.Fatal("missing newly issued password")
	}
	login(t, fresh, generated, 200)
	t.Run("recover a forgotten generated password", func(t *testing.T) {
		request := func(email string) {
			t.Helper()
			browser.request(t, "POST", "/auth/password/reset/request", "", "", map[string]string{"email": email}, 204, nil)
		}
		confirm := func(code, password string, status int) {
			t.Helper()
			browser.request(t, "POST", "/auth/password/reset/confirm", "", "", map[string]string{"email": fresh, "code": code, "new_password": password}, status, nil)
		}
		readCode := func() string {
			t.Helper()
			select {
			case d := <-mail:
				if d.email != fresh || len(d.code) != 6 {
					t.Fatal("unexpected recovery delivery")
				}
				return d.code
			default:
				t.Fatal("missing recovery delivery")
				return ""
			}
		}
		for _, email := range []string{"fixture@dev", "unknown@example.test", "new", "someone@external.test"} {
			request(email)
		}
		if len(mail) != 0 {
			t.Fatal("recovery sent to an ineligible address")
		}
		emailService.SetVerificationCodeSender(func(string, string) error { return errors.New("mail temporarily unavailable") })
		browser.request(t, "POST", "/auth/password/reset/request", "", "", map[string]string{"email": fresh}, 503, nil)
		emailService.SetVerificationCodeSender(captureMail)
		request(fresh)
		reset := readCode()
		request(fresh)
		if len(mail) != 0 {
			t.Fatal("repeated request issued a second code during cooldown")
		}
		loginCode := "314159"
		if loginCode == reset {
			loginCode = "271828"
		}
		if _, err := pool.Exec(t.Context(), `INSERT INTO verification_code(email,code_hash,expires_at) VALUES($1,$2,now()+interval '10 minutes')`, fresh, auth.HashVerificationCode(fresh, loginCode)); err != nil {
			t.Fatal(err)
		}
		const replacement = "replacement chosen by member"
		confirm(loginCode, replacement, 400)
		browser.request(t, "POST", "/auth/password/verify-code", "", "", map[string]string{"email": fresh, "code": reset}, 400, nil)
		browser.request(t, "GET", "/api/me", "", "", nil, 200, nil)
		confirm(reset, replacement, 204)
		browser.request(t, "GET", "/api/me", "", "", nil, 401, nil)
		confirm(reset, "replay", 400)
		login(t, fresh, generated, 401)
		login(t, fresh, replacement, 200)

		request(fresh)
		stale := readCode()
		if _, err := pool.Exec(t.Context(), `UPDATE user_password SET reset_code_sent_at=now()-interval '11 minutes' WHERE password_login_email=$1`, fresh); err != nil {
			t.Fatal(err)
		}
		confirm(stale, "expired", 400)
		request(fresh)
		limited := readCode()
		wrong := "000000"
		if limited == wrong {
			wrong = "000001"
		}
		for range 5 {
			confirm(wrong, "wrong", 400)
		}
		confirm(limited, "attempts exhausted", 400)
		login(t, fresh, replacement, 200)
	})
}
