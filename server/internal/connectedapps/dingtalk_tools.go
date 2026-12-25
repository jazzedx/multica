package connectedapps

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

const (
	// dingtalkToolFailureTTL is how long a DingTalk service that failed to list
	// its tools is left alone, so one hanging service does not delay every call.
	dingtalkToolFailureTTL = time.Minute
	// dingtalkToolCacheKeep bounds how long unused cache entries stay in memory.
	dingtalkToolCacheKeep = time.Hour
)

// DingTalkReplyError is an error reply from a DingTalk MCP service: the service
// answered, unlike a timeout or a broken connection.
type DingTalkReplyError struct {
	Method  string
	Status  int // HTTP status
	Code    int // JSON-RPC error code, 0 when there is none
	Message string
}

func (e *DingTalkReplyError) Error() string {
	return fmt.Sprintf("dingtalk mcp %s failed: %s", e.Method, firstNonEmpty(e.Message, fmt.Sprintf("HTTP %d", e.Status)))
}

// dingtalkAuthRejected reports whether DingTalk refused the access token before
// acting on the request. Only then is repeating a tool call safe: after any
// other error the call may already have taken effect.
func dingtalkAuthRejected(err error) bool {
	var reply *DingTalkReplyError
	return errors.As(err, &reply) && reply.Status == http.StatusUnauthorized
}

// dingtalkListRetryable reports whether listing tools again with a refreshed
// token may help. Listing changes nothing, so this is wider than
// dingtalkAuthRejected: any reply short of a server error counts.
func dingtalkListRetryable(err error) bool {
	var reply *DingTalkReplyError
	return errors.As(err, &reply) && reply.Status < http.StatusInternalServerError
}

// dingtalkServerTools is one DingTalk service's tools as one authorization sees
// them. A failed refresh keeps the last good list and records the failure.
type dingtalkServerTools struct {
	at       time.Time // last successful listing, zero when there was none
	tools    []DingTalkMCPTool
	failedAt time.Time
	err      error
}

func (c dingtalkServerTools) current(now time.Time) bool {
	return !c.at.IsZero() && now.Sub(c.at) <= dingtalkToolCacheTTL ||
		!c.failedAt.IsZero() && now.Sub(c.failedAt) <= dingtalkToolFailureTTL
}

func (c dingtalkServerTools) unused(now time.Time) bool {
	return now.Sub(c.at) > dingtalkToolCacheKeep && now.Sub(c.failedAt) > dingtalkToolCacheKeep
}

func dingtalkConnectionCachePrefix(id pgtype.UUID) string {
	return util.UUIDToString(id) + ":"
}

// dingtalkToolCacheKey separates accounts, and one account's authorizations:
// members of different DingTalk organizations see different tools.
func dingtalkToolCacheKey(row db.DingtalkAppConnection, serverID string) string {
	return fmt.Sprintf("%s%d:%s", dingtalkConnectionCachePrefix(row.ID), row.AuthVersion, serverID)
}

// dropTools forgets every cached tool list of one connection.
func (d *dingtalkSupport) dropTools(id pgtype.UUID) {
	prefix := dingtalkConnectionCachePrefix(id)
	d.mu.Lock()
	defer d.mu.Unlock()
	for key := range d.tools {
		if strings.HasPrefix(key, prefix) {
			delete(d.tools, key)
		}
	}
}

// serverForTool returns the service a tool slug names. The longest matching
// server id wins, so a server "doc" never claims the tools of "doc-export".
func (d *dingtalkSupport) serverForTool(toolSlug string) (DingTalkServer, bool) {
	upper := strings.ToUpper(toolSlug)
	var best DingTalkServer
	bestLen := 0
	for _, srv := range d.servers {
		prefix := dingtalkServerSlugPrefix(srv.ID)
		if len(prefix) > bestLen && strings.HasPrefix(upper, prefix) {
			best, bestLen = srv, len(prefix)
		}
	}
	return best, bestLen > 0
}

// dingtalkEntryForAccount finds one tool, asking only the service its slug names.
func (s *Service) dingtalkEntryForAccount(ctx context.Context, workspaceID, triggeredBy pgtype.UUID, scope, toolSlug string) (dingtalkToolEntry, error) {
	if s.dingtalk == nil {
		return dingtalkToolEntry{}, ErrAccountMissing
	}
	var servers []DingTalkServer
	if srv, ok := s.dingtalk.serverForTool(toolSlug); ok {
		servers = []DingTalkServer{srv}
	}
	entries, _, _, err := s.dingtalkEntriesForAccount(ctx, workspaceID, triggeredBy, scope, servers)
	if err != nil {
		return dingtalkToolEntry{}, err
	}
	entry, ok := s.dingtalkFindTool(entries, toolSlug)
	if !ok {
		return dingtalkToolEntry{}, errDingTalkToolNotFound
	}
	return entry, nil
}

// expireRejectedDingTalkToken marks the account expired after DingTalk refused
// a token it had just issued. row is the row that token was read from. If the
// account was authorized again or refreshed meanwhile, nothing changes and
// callErr is returned.
func (s *Service) expireRejectedDingTalkToken(ctx context.Context, row db.DingtalkAppConnection, callErr error) error {
	n, err := s.q.ExpireDingTalkAppConnection(ctx, db.ExpireDingTalkAppConnectionParams{
		ID: row.ID, AuthVersion: row.AuthVersion, AccessToken: row.AccessToken,
	})
	if err != nil {
		return err
	}
	if n == 0 {
		return callErr
	}
	s.dingtalk.dropTools(row.ID)
	slog.InfoContext(ctx, "connectedapps: dingtalk account sign-in expired",
		"connection_id", util.UUIDToString(row.ID), "scope", row.Scope, "reason", "refreshed_token_rejected")
	return ErrAccountMissing
}
