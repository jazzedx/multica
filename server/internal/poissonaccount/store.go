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
	tag, err := s.db.Exec(ctx, `INSERT INTO user_poisson_account (user_id, sealed_account)
 SELECT id, $2 FROM "user" WHERE id = $1
 ON CONFLICT (user_id) DO UPDATE SET sealed_account = EXCLUDED.sealed_account`, userID, sealed)
	if err != nil || tag.RowsAffected() != 1 {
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
	_, err := s.db.Exec(ctx, `DELETE FROM user_poisson_account WHERE user_id = $1`, userID)
	if err != nil {
		return ErrUnavailable
	}
	return nil
}
