package platformadmin

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// ErrRootImmutable is returned when someone tries to remove a configured root.
// A root is changed only by editing the deployment configuration.
var ErrRootImmutable = errors.New("platformadmin: platform root cannot be removed")

// ErrUserNotFound is returned when the appointment target names no account.
var ErrUserNotFound = errors.New("platformadmin: user not found")

// DB is the database handle the store needs. It matches the shape the handler
// package already uses so the server can pass its executor straight in.
type DB interface {
	Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag, error)
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// Store reads and changes the platform administrator role: the configured
// roots plus the rows of global_admin. The table and its data are unchanged
// from VTX-329; only the meaning of membership is decoupled from workspaces.
type Store struct {
	db    DB
	roots Roots
}

func NewStore(db DB, roots Roots) *Store {
	return &Store{db: db, roots: roots}
}

// IsPlatformAdmin reports whether userID is a platform administrator: a
// configured root or a row in global_admin.
func (s *Store) IsPlatformAdmin(ctx context.Context, userID string) (bool, error) {
	if userID == "" {
		return false, nil
	}
	if s.roots.Has(userID) {
		return true, nil
	}
	var exists bool
	err := s.db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM global_admin WHERE user_id = $1)`, userID).Scan(&exists)
	return exists, err
}

// CanManage reports whether userID may appoint or remove platform
// administrators: only a configured root may.
func (s *Store) CanManage(userID string) bool {
	return s.roots.Has(userID)
}

// Admin is one row of the platform administrator list.
type Admin struct {
	UserID      string     `json:"user_id"`
	Name        string     `json:"name"`
	Email       string     `json:"email"`
	AvatarURL   *string    `json:"avatar_url"`
	Source      string     `json:"source"`       // "root" | "appointed"
	AppointedBy *string    `json:"appointed_by"` // appointed rows only
	AppointedAt *time.Time `json:"appointed_at"` // appointed rows only
	Removable   bool       `json:"removable"`
}

// ListAdmins returns the platform administrators: the configured roots first,
// then the appointed people in appointment order. A root that also has a
// global_admin row appears once, as a root.
func (s *Store) ListAdmins(ctx context.Context) ([]Admin, error) {
	admins := []Admin{}
	rootIDs := s.roots.IDs()
	if len(rootIDs) > 0 {
		rows, err := s.db.Query(ctx, `SELECT id::text, name, email, avatar_url FROM "user" WHERE id = ANY($1::uuid[])`, rootIDs)
		if err != nil {
			return nil, err
		}
		type profile struct {
			name, email string
			avatarURL   *string
		}
		byID := map[string]profile{}
		for rows.Next() {
			var id, name, email string
			var avatarURL *string
			if err := rows.Scan(&id, &name, &email, &avatarURL); err != nil {
				rows.Close()
				return nil, err
			}
			byID[id] = profile{name: name, email: email, avatarURL: avatarURL}
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, err
		}
		for _, id := range rootIDs {
			person := byID[id]
			admins = append(admins, Admin{
				UserID:    id,
				Name:      person.name,
				Email:     person.email,
				AvatarURL: person.avatarURL,
				Source:    "root",
			})
		}
	}

	rows, err := s.db.Query(ctx, `
		SELECT ga.user_id::text, u.name, u.email, u.avatar_url, ga.appointed_by::text, ga.created_at
		FROM global_admin ga
		JOIN "user" u ON u.id = ga.user_id
		ORDER BY ga.created_at ASC, ga.user_id ASC`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var admin Admin
		var appointedAt time.Time
		if err := rows.Scan(&admin.UserID, &admin.Name, &admin.Email, &admin.AvatarURL, &admin.AppointedBy, &appointedAt); err != nil {
			return nil, err
		}
		if s.roots.Has(admin.UserID) {
			continue
		}
		admin.Source = "appointed"
		admin.AppointedAt = &appointedAt
		admins = append(admins, admin)
	}
	return admins, rows.Err()
}

// Appoint makes userID a platform administrator. Appointing someone who
// already is one is a no-op. A root is already a platform administrator and
// needs no row.
func (s *Store) Appoint(ctx context.Context, userID, actorID string) error {
	if s.roots.Has(userID) {
		return nil
	}
	var exists bool
	if err := s.db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM "user" WHERE id = $1)`, userID).Scan(&exists); err != nil {
		return err
	}
	if !exists {
		return ErrUserNotFound
	}
	var actor any
	if actorID != "" {
		actor = actorID
	}
	_, err := s.db.Exec(ctx, `
		INSERT INTO global_admin (user_id, appointed_by)
		VALUES ($1, $2)
		ON CONFLICT (user_id) DO NOTHING`, userID, actor)
	return err
}

// Remove takes the platform administrator role away from userID. Removing
// someone who is not appointed is a no-op; a configured root cannot be removed.
func (s *Store) Remove(ctx context.Context, userID string) error {
	if s.roots.Has(userID) {
		return ErrRootImmutable
	}
	_, err := s.db.Exec(ctx, `DELETE FROM global_admin WHERE user_id = $1`, userID)
	return err
}

// UserCandidate is one search result of the appointment picker.
type UserCandidate struct {
	ID              string  `json:"id"`
	Name            string  `json:"name"`
	Email           string  `json:"email"`
	AvatarURL       *string `json:"avatar_url"`
	IsPlatformAdmin bool    `json:"is_platform_admin"`
	IsRoot          bool    `json:"is_root"`
}

// SearchUsers finds accounts by name or email for the root's appointment
// picker. An empty query returns no candidates; limit is clamped to 1..50
// (default 20).
func (s *Store) SearchUsers(ctx context.Context, q string, limit int) ([]UserCandidate, error) {
	candidates := []UserCandidate{}
	q = strings.TrimSpace(q)
	if q == "" {
		return candidates, nil
	}
	if limit == 0 {
		limit = 20
	}
	if limit < 1 {
		limit = 1
	}
	if limit > 50 {
		limit = 50
	}
	pattern := "%" + EscapeLike(q) + "%"
	rows, err := s.db.Query(ctx, `
		SELECT id::text, name, email, avatar_url
		FROM "user"
		WHERE (name ILIKE $1 ESCAPE '\' OR email ILIKE $1 ESCAPE '\')
		ORDER BY name ASC, email ASC
		LIMIT $2`, pattern, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var candidate UserCandidate
		if err := rows.Scan(&candidate.ID, &candidate.Name, &candidate.Email, &candidate.AvatarURL); err != nil {
			return nil, err
		}
		candidates = append(candidates, candidate)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(candidates) == 0 {
		return candidates, nil
	}
	ids := make([]string, 0, len(candidates))
	for _, candidate := range candidates {
		ids = append(ids, candidate.ID)
	}
	adminRows, err := s.db.Query(ctx, `SELECT user_id::text FROM global_admin WHERE user_id = ANY($1::uuid[])`, ids)
	if err != nil {
		return nil, err
	}
	defer adminRows.Close()
	appointed := map[string]bool{}
	for adminRows.Next() {
		var id string
		if err := adminRows.Scan(&id); err != nil {
			return nil, err
		}
		appointed[id] = true
	}
	if err := adminRows.Err(); err != nil {
		return nil, err
	}
	for i := range candidates {
		root := s.roots.Has(candidates[i].ID)
		candidates[i].IsRoot = root
		candidates[i].IsPlatformAdmin = root || appointed[candidates[i].ID]
	}
	return candidates, nil
}

// EscapeLike escapes the LIKE wildcards and the escape character itself so a
// search term is matched literally.
func EscapeLike(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `%`, `\%`)
	s = strings.ReplaceAll(s, `_`, `\_`)
	return s
}
