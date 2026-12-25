package poissonaccount

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

var ErrInvalidToken = errors.New("invalid code host token")

// CodeHostIdentity is a member's own token for one code host instance. The
// token itself never leaves the store except through CodeHostToken.
type CodeHostIdentity struct {
	InstanceURL string
	Provider    string
	Login       string
	UpdatedAt   time.Time
}

func codeHostAAD(userID, instanceURL string) []byte {
	return []byte(userID + "\x00code-host\x00" + instanceURL)
}

func (s *Store) CodeHostIdentities(ctx context.Context, userID string) ([]CodeHostIdentity, error) {
	if s == nil {
		return nil, ErrUnavailable
	}
	rows, err := s.db.Query(ctx, `SELECT instance_url, provider, login, updated_at FROM user_code_host_token WHERE user_id = $1 ORDER BY instance_url`, userID)
	if err != nil {
		return nil, ErrUnavailable
	}
	defer rows.Close()
	var out []CodeHostIdentity
	for rows.Next() {
		var id CodeHostIdentity
		if rows.Scan(&id.InstanceURL, &id.Provider, &id.Login, &id.UpdatedAt) != nil {
			return nil, ErrUnavailable
		}
		out = append(out, id)
	}
	if rows.Err() != nil {
		return nil, ErrUnavailable
	}
	return out, nil
}

// CodeHostToken is server-only. Callers must supply the trusted initiating
// user's ID. It returns ErrNotConfigured when the user bound no token.
func (s *Store) CodeHostToken(ctx context.Context, userID, instanceURL string) (login, token string, err error) {
	if s == nil {
		return "", "", ErrUnavailable
	}
	var sealed []byte
	err = s.db.QueryRow(ctx, `SELECT login, sealed_token FROM user_code_host_token WHERE user_id = $1 AND instance_url = $2`, userID, instanceURL).Scan(&login, &sealed)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", ErrNotConfigured
	}
	if err != nil {
		return "", "", ErrUnavailable
	}
	plain, err := s.box.OpenWithAAD(sealed, codeHostAAD(userID, instanceURL))
	if err != nil || len(plain) == 0 {
		return "", "", ErrUnavailable
	}
	return login, string(plain), nil
}

func (s *Store) SetCodeHostToken(ctx context.Context, userID, instanceURL, provider, login, token string) error {
	if s == nil {
		return ErrUnavailable
	}
	token = strings.TrimSpace(token)
	if instanceURL == "" || len(instanceURL) > 2048 || provider == "" || len(login) > 512 || token == "" || len(token) > 4096 || strings.ContainsAny(token, " \t\r\n") {
		return ErrInvalidToken
	}
	sealed, err := s.box.SealWithAAD([]byte(token), codeHostAAD(userID, instanceURL))
	if err != nil {
		return ErrUnavailable
	}
	tag, err := s.db.Exec(ctx, `INSERT INTO user_code_host_token (user_id, instance_url, provider, login, sealed_token)
 SELECT id, $2, $3, $4, $5 FROM "user" WHERE id = $1
 ON CONFLICT (user_id, instance_url) DO UPDATE SET provider = EXCLUDED.provider, login = EXCLUDED.login, sealed_token = EXCLUDED.sealed_token, updated_at = now()`,
		userID, instanceURL, provider, login, sealed)
	if err != nil || tag.RowsAffected() != 1 {
		return ErrUnavailable
	}
	return nil
}

func (s *Store) DeleteCodeHostToken(ctx context.Context, userID, instanceURL string) error {
	if s == nil {
		return ErrUnavailable
	}
	if _, err := s.db.Exec(ctx, `DELETE FROM user_code_host_token WHERE user_id = $1 AND instance_url = $2`, userID, instanceURL); err != nil {
		return ErrUnavailable
	}
	return nil
}
