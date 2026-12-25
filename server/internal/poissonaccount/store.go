// Package poissonaccount stores one encrypted Poisson login per Multica user.
package poissonaccount

import (
	"context"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/url"
	"os"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/multica-ai/multica/server/internal/auth"
	"github.com/multica-ai/multica/server/internal/util/secretbox"
)

var ErrNotConfigured = errors.New("personal Poisson account not configured")
var ErrUnavailable = errors.New("personal Poisson accounts unavailable")
var ErrInvalidAccount = errors.New("invalid Poisson username or password")

const keyEnv = "MULTICA_POISSON_ACCOUNT_KEY"

type Store struct {
	db  *pgxpool.Pool
	box *secretbox.Box
}

type credentials struct {
	Username string `json:"username"`
	Password string `json:"password"`
}

// FromEnv returns nil when deployment security prerequisites are missing. A nil
// Store rejects reads as well as writes so dispatch cannot bypass this gate.
func FromEnv(db *pgxpool.Pool, publicURL, appURL string) *Store {
	if db == nil || !auth.IsProductionEnv() || os.Getenv("MULTICA_DEV_VERIFICATION_CODE") != "" || auth.ValidateJWTSecret(os.Getenv("JWT_SECRET")) != nil || len(strings.TrimSpace(os.Getenv("JWT_SECRET"))) < 32 {
		return nil
	}
	if !auth.PasswordMode() && strings.TrimSpace(os.Getenv("SMTP_HOST")) == "" && strings.TrimSpace(os.Getenv("RESEND_API_KEY")) == "" {
		return nil
	}
	for _, raw := range []string{publicURL, appURL, os.Getenv("FRONTEND_ORIGIN")} {
		u, err := url.Parse(raw)
		if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil {
			return nil
		}
	}
	raw, file := os.Getenv(keyEnv), os.Getenv(keyEnv+"_FILE")
	if (raw == "") == (file == "") {
		return nil
	}
	if file != "" {
		data, err := os.ReadFile(file)
		if err != nil {
			return nil
		}
		raw = strings.TrimSpace(string(data))
	}
	key, err := hex.DecodeString(raw)
	if err != nil || len(key) != secretbox.KeySize {
		key, err = base64.StdEncoding.DecodeString(raw)
	}
	if err != nil {
		return nil
	}
	box, err := secretbox.New(key)
	if err != nil {
		return nil
	}
	return &Store{db, box}
}

func (s *Store) Configured(ctx context.Context, userID string) (bool, error) {
	if s == nil {
		return false, ErrUnavailable
	}
	var configured bool
	err := s.db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM user_poisson_account WHERE user_id = $1)`, userID).Scan(&configured)
	if err != nil {
		return false, ErrUnavailable
	}
	return configured, nil
}

func (s *Store) Set(ctx context.Context, userID, username, password string) error {
	if s == nil {
		return ErrUnavailable
	}
	username = strings.TrimSpace(username)
	if username == "" || password == "" || len(username) > 512 || len(password) > 4096 {
		return ErrInvalidAccount
	}
	data, err := json.Marshal(credentials{username, password})
	if err != nil {
		return ErrInvalidAccount
	}
	sealed, err := s.box.SealWithAAD(data, []byte(userID))
	if err != nil {
		return ErrUnavailable
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return ErrUnavailable
	}
	defer tx.Rollback(ctx)
	tag, err := tx.Exec(ctx, `INSERT INTO user_poisson_account (user_id, sealed_account)
 SELECT id, $2 FROM "user" WHERE id = $1
 ON CONFLICT (user_id) DO UPDATE SET sealed_account = EXCLUDED.sealed_account`, userID, sealed)
	if err != nil || tag.RowsAffected() != 1 {
		return ErrUnavailable
	}
	// Tokens issued for the previous account must not outlive it.
	if _, err := tx.Exec(ctx, `DELETE FROM user_poisson_service_token WHERE user_id = $1`, userID); err != nil {
		return ErrUnavailable
	}
	if tx.Commit(ctx) != nil {
		return ErrUnavailable
	}
	return nil
}

type serviceToken struct {
	Username string `json:"username"`
	Token    string `json:"token"`
}

func tokenAAD(userID, service string) []byte { return []byte(userID + "\x00" + service) }

// Token returns the service token a relay station issued for this user's
// current account, or "" when none is cached.
func (s *Store) Token(ctx context.Context, userID, service, username string) (string, error) {
	return s.token(ctx, userID, service, username, false)
}

// StrictToken distinguishes a missing grant from an unreadable or stale grant.
// Treating the latter as a cache miss could send a password to another station.
func (s *Store) StrictToken(ctx context.Context, userID, service, username string) (string, error) {
	return s.token(ctx, userID, service, username, true)
}

func (s *Store) token(ctx context.Context, userID, service, username string, strict bool) (string, error) {
	if s == nil {
		return "", ErrUnavailable
	}
	var sealed []byte
	err := s.db.QueryRow(ctx, `SELECT sealed_token FROM user_poisson_service_token WHERE user_id = $1 AND service = $2`, userID, service).Scan(&sealed)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", ErrUnavailable
	}
	plain, err := s.box.OpenWithAAD(sealed, tokenAAD(userID, service))
	var cached serviceToken
	if err != nil || json.Unmarshal(plain, &cached) != nil || cached.Username != username || cached.Token == "" {
		if strict {
			return "", ErrUnavailable
		}
		return "", nil
	}
	return cached.Token, nil
}

// SetToken caches a token issued for username, unless the account has
// changed since the call that issued it started.
func (s *Store) SetToken(ctx context.Context, userID, service, username, token string) error {
	return s.BindToken(ctx, userID, service, username, "", token)
}

func (s *Store) DeleteToken(ctx context.Context, userID, service string) error {
	if s == nil {
		return ErrUnavailable
	}
	_, err := s.db.Exec(ctx, "DELETE FROM user_poisson_service_token WHERE user_id=$1 AND service=$2", userID, service)
	return err
}

// BindToken also checks that the domain credentials haven't changed during
// the upstream identity check when the caller supplies the original password.
func (s *Store) BindToken(ctx context.Context, userID, service, username, password, token string) error {
	if s == nil {
		return ErrUnavailable
	}
	if token == "" || len(service) > 1024 {
		return ErrInvalidAccount
	}
	data, err := json.Marshal(serviceToken{username, token})
	if err != nil {
		return ErrInvalidAccount
	}
	sealed, err := s.box.SealWithAAD(data, tokenAAD(userID, service))
	if err != nil {
		return ErrUnavailable
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return ErrUnavailable
	}
	defer tx.Rollback(ctx)
	var account []byte
	if tx.QueryRow(ctx, `SELECT sealed_account FROM user_poisson_account WHERE user_id = $1 FOR UPDATE`, userID).Scan(&account) != nil {
		return ErrUnavailable
	}
	if current, existing, err := s.open(userID, account); err != nil || current != username || password != "" && existing != password {
		return ErrUnavailable
	}
	if _, err := tx.Exec(ctx, `INSERT INTO user_poisson_service_token (user_id, service, sealed_token) VALUES ($1, $2, $3)
 ON CONFLICT (user_id, service) DO UPDATE SET sealed_token = EXCLUDED.sealed_token, updated_at = now()`, userID, service, sealed); err != nil {
		return ErrUnavailable
	}
	if tx.Commit(ctx) != nil {
		return ErrUnavailable
	}
	return nil
}

// Get is server-only. Callers must supply the trusted initiating user's ID.
func (s *Store) Get(ctx context.Context, userID string) (username, password string, err error) {
	if s == nil {
		return "", "", ErrUnavailable
	}
	var sealed []byte
	err = s.db.QueryRow(ctx, `SELECT a.sealed_account FROM user_poisson_account a JOIN "user" u ON u.id = a.user_id WHERE u.id = $1`, userID).Scan(&sealed)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", ErrNotConfigured
	}
	if err != nil {
		return "", "", ErrUnavailable
	}
	return s.open(userID, sealed)
}

func (s *Store) open(userID string, sealed []byte) (username, password string, err error) {
	plain, err := s.box.OpenWithAAD(sealed, []byte(userID))
	var account credentials
	if err != nil || json.Unmarshal(plain, &account) != nil || account.Username == "" || account.Password == "" {
		return "", "", ErrUnavailable
	}
	return account.Username, account.Password, nil
}

func (s *Store) Delete(ctx context.Context, userID string) error {
	if s == nil {
		return ErrUnavailable
	}
	_, err := s.db.Exec(ctx, `WITH tokens AS (DELETE FROM user_poisson_service_token WHERE user_id = $1)
 DELETE FROM user_poisson_account WHERE user_id = $1`, userID)
	if err != nil {
		return ErrUnavailable
	}
	return nil
}
