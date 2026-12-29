package handler

import (
	"context"
	"log/slog"
	"strings"
	"time"

	"github.com/multica-ai/multica/server/internal/integrations/welink"
	"github.com/multica-ai/multica/server/internal/serverconn"
)

// WeLink push event hooks (VTX-409 A-2).

// welinkSenderMode reports the upstream gate in effect for the settings page:
// mock (inert, the A-2 default), real, or disabled for an unknown setting.
func (h *Handler) welinkSenderMode() string {
	mode := h.WelinkConfig.UpstreamMode
	if mode == "" {
		mode = welink.ModeMock
	}
	switch mode {
	case welink.ModeMock, welink.ModeReal:
		return string(mode)
	default:
		return "disabled"
	}
}

// welinkNotifyOpsSample is the ops-alert event hook of VTX-409 A-2: after a
// server sample is stored, evaluate it against the ops board's alert rules and
// write matching ops_alert rows to the push queue. The queue row is inert in
// A-2 (mock upstream); the alert only becomes visible in the settings page's
// delivery log. A failure here never fails the sample itself.
func (h *Handler) welinkNotifyOpsSample(ctx context.Context, s savedServer, sample serverconn.Sample) {
	if h.DB == nil || s.Workspace == "" || s.ID == "" {
		return
	}
	link := h.welinkOpsBoardLink(ctx, s.Workspace)
	if _, err := welink.EnqueueOpsSample(ctx, h.DB, h.WelinkConfig, welink.Workspace{ID: s.Workspace}, s.ID, s.Name, sample, link, time.Now()); err != nil && ctx.Err() == nil {
		slog.WarnContext(ctx, "weLink ops alert enqueue failed", "workspace_id", s.Workspace, "server_id", s.ID, "error", err)
	}
}

// welinkOpsBoardLink builds the browser link for the ops board in a
// workspace, or "" when the app origin is not configured.
func (h *Handler) welinkOpsBoardLink(ctx context.Context, workspaceID string) string {
	if h.cfg.AppURL == "" || h.DB == nil {
		return ""
	}
	var slug string
	if err := h.DB.QueryRow(ctx, `SELECT slug FROM workspace WHERE id = $1`, workspaceID).Scan(&slug); err != nil {
		slog.Warn("weLink ops board link: workspace slug unavailable", "workspace_id", workspaceID, "error", err)
		return ""
	}
	return strings.TrimRight(h.cfg.AppURL, "/") + "/" + slug + "/boards?view=ops"
}
