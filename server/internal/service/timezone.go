package service

import (
	"context"
	"strings"
	"time"
	_ "time/tzdata" // keep IANA zone lookups working in minimal containers

	"github.com/jackc/pgx/v5/pgtype"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// NormalizeRequesterTimezone validates an IANA timezone name supplied by a
// client before it is persisted on a task and later rendered into the chat
// prompt (VTX-141). Anything that is not a plain, loadable IANA name is
// dropped: the value is display-only, but it still reaches prompt text, so
// arbitrary strings must never pass through. Returns "" when unusable.
func NormalizeRequesterTimezone(name string) string {
	name = strings.TrimSpace(name)
	if name == "" || name == "Local" || len(name) > 64 {
		return ""
	}
	if strings.HasPrefix(name, "/") || strings.Contains(name, "..") {
		return ""
	}
	if _, err := time.LoadLocation(name); err != nil {
		return ""
	}
	return name
}

type requesterTimezoneKey struct{}

// WithRequesterTimezone carries the timezone the chat sender's client reported
// for this message into the send transaction. An empty or invalid value makes
// the service fall back to the sender's saved user.timezone, then to none.
func WithRequesterTimezone(ctx context.Context, timezone string) context.Context {
	return context.WithValue(ctx, requesterTimezoneKey{}, timezone)
}

func requesterTimezoneFromContext(ctx context.Context) string {
	tz, _ := ctx.Value(requesterTimezoneKey{}).(string)
	return tz
}

// resolveRequesterTimezone picks the timezone a chat turn is rendered in:
// the value the sending client reported, else the sender's saved viewing
// timezone, else none (the prompt then states UTC only).
func (s *TaskService) resolveRequesterTimezone(ctx context.Context, qtx *db.Queries, senderID pgtype.UUID) pgtype.Text {
	if tz := NormalizeRequesterTimezone(requesterTimezoneFromContext(ctx)); tz != "" {
		return pgtype.Text{String: tz, Valid: true}
	}
	if !senderID.Valid {
		return pgtype.Text{}
	}
	user, err := qtx.GetUser(ctx, senderID)
	if err != nil {
		return pgtype.Text{}
	}
	if tz := NormalizeRequesterTimezone(user.Timezone.String); tz != "" {
		return pgtype.Text{String: tz, Valid: true}
	}
	return pgtype.Text{}
}
