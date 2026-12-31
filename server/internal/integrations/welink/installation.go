package welink

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/multica-ai/multica/server/internal/util/secretbox"
)

// Installation is the single instance-wide WeLink app. AppID is stored in
// plaintext; AppSecret is only ever held decrypted in memory.
type Installation struct {
	ID          string
	AppID       string
	AppSecret   string
	Status      string
	HasSecret   bool
	InstalledAt *time.Time
}

// Binding statuses of welink_user_binding.
const (
	BindingStatusBound       = "bound"
	BindingStatusUnbound     = "unbound"
	BindingStatusNeedsFollow = "needs_follow"
)

// UserBinding is one member's WeLink identity binding.
type UserBinding struct {
	ID           string
	UserID       string
	WelinkUserID string
	Source       string
	Status       string
	BoundAt      *time.Time
	UpdatedAt    *time.Time
}

// LoadInstallation reads the instance-wide WeLink app row and opens its
// secret with box. No row returns (nil, nil). A row whose secret cannot be
// opened (missing or rotated key) is an error so the caller does not treat it
// as configured.
func LoadInstallation(ctx context.Context, db DBTX, box *secretbox.Box) (*Installation, error) {
	var inst Installation
	var appID *string
	var sealed []byte
	err := db.QueryRow(ctx, `
		SELECT id::text, app_id, app_secret_encrypted, status, installed_at
		FROM welink_installation
		ORDER BY created_at ASC
		LIMIT 1`).Scan(&inst.ID, &appID, &sealed, &inst.Status, &inst.InstalledAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if appID != nil {
		inst.AppID = strings.TrimSpace(*appID)
	}
	if len(sealed) > 0 {
		inst.HasSecret = true
		if box != nil {
			plain, err := box.Open(sealed)
			if err != nil {
				return nil, err
			}
			inst.AppSecret = string(plain)
		}
	}
	return &inst, nil
}

// UpsertBinding writes a member's WeLink binding. A rebind (new OAuth code or
// employee number) replaces the previous userId and marks the binding bound
// again, clearing a previous needs_follow state.
func UpsertBinding(ctx context.Context, db DBTX, userID, welinkUserID, source string, now time.Time) error {
	if now.IsZero() {
		now = time.Now()
	}
	_, err := db.Exec(ctx, `
		INSERT INTO welink_user_binding (user_id, welink_user_id, source, status, bound_at, created_at, updated_at)
		VALUES ($1, $2, $3, 'bound', $4, $4, $4)
		ON CONFLICT (user_id) DO UPDATE
		SET welink_user_id = EXCLUDED.welink_user_id,
		    source = EXCLUDED.source,
		    status = 'bound',
		    bound_at = EXCLUDED.bound_at,
		    updated_at = EXCLUDED.updated_at`,
		userID, welinkUserID, source, now)
	return err
}

// UnbindUser clears a member's WeLink identity. The row stays so the settings
// page can still read an explicit unbound status.
func UnbindUser(ctx context.Context, db DBTX, userID string, now time.Time) error {
	if now.IsZero() {
		now = time.Now()
	}
	_, err := db.Exec(ctx, `
		UPDATE welink_user_binding
		SET welink_user_id = NULL, status = 'unbound', bound_at = NULL, updated_at = $2
		WHERE user_id = $1`, userID, now)
	return err
}

// LoadBinding reads a member's binding. No row returns a nil binding.
func LoadBinding(ctx context.Context, db DBTX, userID string) (*UserBinding, error) {
	var b UserBinding
	var welinkUserID *string
	var boundAt, updatedAt *time.Time
	err := db.QueryRow(ctx, `
		SELECT id::text, user_id::text, welink_user_id, source, status, bound_at, updated_at
		FROM welink_user_binding
		WHERE user_id = $1`, userID).Scan(&b.ID, &b.UserID, &welinkUserID, &b.Source, &b.Status, &boundAt, &updatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if welinkUserID != nil {
		b.WelinkUserID = strings.TrimSpace(*welinkUserID)
	}
	b.BoundAt = boundAt
	b.UpdatedAt = updatedAt
	return &b, nil
}
