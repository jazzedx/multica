package handler

import (
	"context"
	"errors"
	"mime"
	"net/http"

	"github.com/multica-ai/multica/server/internal/relay"
	"github.com/multica-ai/multica/server/internal/repoactivity"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

var (
	errActivityRelayHTTPS     = errors.New("GitLab repository activity requires HTTPS")
	errActivityRelayOffline   = errors.New("GitLab workspace relay is offline or unavailable")
	errActivityRelayTimeout   = errors.New("GitLab relay timed out; check connectivity and update the relay client")
	errActivityRelayDenied    = errors.New("GitLab relay rejected repository activity; check access and update the relay client")
	errActivityRelayOperation = errors.New("GitLab relay could not process repository activity; update the relay client")
)

func (h *Handler) activityRelayAccess(r *http.Request, member db.Member, source repositorySource, personalConfigured func() bool) error {
	conn := source.relayConnection
	if !member.UserID.Valid || isMachineCredentialActor(r) || conn.WorkspaceID != member.WorkspaceID {
		return repoactivity.ErrDenied
	}
	if !h.isVCSAvailable() || conn.Provider != "gitlab" || len(source.Name) > 4096 || !relayRepository.MatchString(source.Name) {
		return repoactivity.ErrDenied
	}
	if !h.PoissonRequestHTTPS(r) || !relayHTTPS(conn.InstanceUrl) {
		return errActivityRelayHTTPS
	}
	// A board service token is the workspace's own read credential, so it
	// stands in for the per-member binding this check otherwise requires.
	if source.boardToken != "" {
		return nil
	}
	switch conn.AuthMode {
	case "personal":
		if _, _, ok, _ := h.codeHostIdentity(r.Context(), *conn, source.relayMember); ok {
			return nil
		}
		if h.relayGitPersonalAllowed(*conn, source.relayMember) && personalConfigured() {
			return nil
		}
	case "fixed":
		if h.isVCSConfigured() && (conn.BoardTokenEncrypted != "" || conn.AccessTokenEncrypted != "") {
			return nil
		}
	}
	return repoactivity.ErrDenied
}

func (h *Handler) activityRelayClient(ctx context.Context, source repositorySource) (repoactivity.Client, error) {
	c := repoactivity.Client{Provider: "gitlab"}
	if h.RelaySessions == nil {
		return c, errActivityRelayOffline
	}
	conn := source.relayConnection
	var auth relay.Auth
	if source.boardToken != "" {
		// Reads act as the board service token, not as the requesting member.
		auth = relay.Auth{Mode: "token", Username: gitUsername(*conn, source.boardLogin), Secret: source.boardToken}
	} else {
		memberAuth, err := h.relayGitAuth(ctx, *conn, source.relayMember)
		if err != nil {
			return c, repoactivity.ErrDenied
		}
		auth = memberAuth
	}
	c.ReadProject = func(ctx context.Context, path string) (*http.Response, error) {
		req := relay.Request{Operation: "repository_activity", Repository: source.Name, ActivityPath: path, Auth: auth}
		res, err := h.dispatchGitRelay(ctx, *conn, req, gitRelayCall{user: source.relayMember, readOnly: true, boardToken: source.boardToken != ""})
		if err != nil {
			switch {
			case errors.Is(err, errGitRelayGrantChanged):
				return nil, repoactivity.ErrDenied
			case errors.Is(err, context.DeadlineExceeded), errors.Is(ctx.Err(), context.DeadlineExceeded):
				return nil, errActivityRelayTimeout
			case errors.Is(err, relay.ErrOffline):
				return nil, errActivityRelayOffline
			default:
				return nil, repoactivity.ErrProvider
			}
		}
		if err := activityRelayResponseError(res); err != nil {
			res.Body.Close()
			return nil, err
		}
		return res, nil
	}
	return c, nil
}

func activityRelayResponseError(res *http.Response) error {
	switch res.StatusCode {
	case http.StatusOK:
		media, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
		if media != "application/json" {
			return repoactivity.ErrProvider
		}
	case http.StatusBadRequest, http.StatusNotImplemented:
		return errActivityRelayOperation
	case http.StatusForbidden:
		return errActivityRelayDenied
	case http.StatusRequestEntityTooLarge:
		return repoactivity.ErrLimited
	case http.StatusGatewayTimeout:
		return errActivityRelayTimeout
	}
	return nil
}
