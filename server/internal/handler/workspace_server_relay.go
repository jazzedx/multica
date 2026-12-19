package handler

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"time"

	"github.com/multica-ai/multica/server/internal/relay"
	"github.com/multica-ai/multica/server/internal/serverconn"
	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

func (h *Handler) relayServerCall(ctx context.Context, s savedServer, secret string, op serverconn.Operation) (any, error) {
	if h.RelaySessions == nil {
		return nil, relay.ErrOffline
	}
	probe := s.Target.Secure() && s.Fingerprint == ""
	if probe {
		if op.Operation != "test" {
			return nil, serverconn.ErrConfig
		}
		secret = ""
	}
	body, err := json.Marshal(serverconn.RelayCall{Target: s.Target, Path: op.Path, Command: op.Command, Timeout: op.Timeout, Secret: secret})
	if err != nil {
		return nil, err
	}
	req := relay.Request{Kind: "server", ResourceID: s.Target.RelayResourceID(), Operation: op.Operation, ContentLength: int64(len(body)), Auth: relay.Auth{Mode: "fixed"}}
	budget := 30 * time.Second
	if op.Operation == "exec" {
		budget = op.ExecDuration() + 15*time.Second
	}
	ctx, cancel := context.WithTimeout(ctx, budget)
	defer cancel()
	route := relayRoute{Workspace: s.Workspace, Kind: "server", Resource: s.ID, Primary: s.RelayID.String(), UpdatedAt: s.UpdatedAt, Fallbacks: s.fallbacks, ReadOnly: op.Operation == "read" || op.Operation == "list" || op.Operation == "sample" || op.Operation == "test"}
	resp, err := h.dispatchRouted(ctx, route, func(ctx context.Context, station string) (*http.Response, error) {
		return h.RelaySessions.Dispatch(ctx, s.Workspace, station, req, io.NopCloser(bytes.NewReader(body)))
	})
	if err != nil {
		return nil, relay.ErrOffline
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusForbidden:
		var reason struct {
			Error string `json:"error"`
		}
		data, readErr := io.ReadAll(io.LimitReader(resp.Body, 257))
		if s.Protocol == "ssh" && readErr == nil && len(data) <= 256 && json.Unmarshal(data, &reason) == nil && reason.Error == relayprotocol.SSHHostUntrusted {
			return nil, errRelaySSHHostUntrusted
		}
		if readErr == nil && len(data) <= 256 && json.Unmarshal(data, &reason) == nil && reason.Error == relayprotocol.WorkspaceConnectionsDisabled {
			return nil, errRelayWorkspaceConnectionsDisabled
		}
		if op.Operation == "exec" {
			return nil, errRelayUpgradeRequired
		}
		return nil, serverconn.ErrUnavailable
	case http.StatusBadRequest:
		if op.Operation == "exec" {
			return nil, errRelayUpgradeRequired
		}
		return nil, serverconn.ErrOperation
	case http.StatusTooManyRequests:
		return nil, errServerBusy
	case http.StatusOK, http.StatusConflict:
	default:
		return nil, serverconn.ErrUnavailable
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, relayprotocol.MaxServerResultBytes+1))
	if err != nil || len(data) > relayprotocol.MaxServerResultBytes {
		return nil, serverconn.ErrUnavailable
	}
	if probe {
		var pin struct {
			Fingerprint string `json:"host_fingerprint"`
		}
		if resp.StatusCode != http.StatusConflict || json.Unmarshal(data, &pin) != nil || pin.Fingerprint == "" {
			return nil, serverconn.ErrUnavailable
		}
		t := s.Target
		t.Fingerprint = pin.Fingerprint
		if t.Validate() != nil {
			return nil, serverconn.ErrUnavailable
		}
		return nil, &serverconn.HostKey{Fingerprint: pin.Fingerprint}
	}
	if resp.StatusCode != http.StatusOK {
		return nil, serverconn.ErrUnavailable
	}
	switch op.Operation {
	case "test":
		var reply struct {
			Status string `json:"status"`
		}
		if json.Unmarshal(data, &reply) == nil && reply.Status == "connected" {
			return reply, nil
		}
	case "read":
		var reply serverconn.File
		if json.Unmarshal(data, &reply) == nil && reply.Content != nil {
			return reply, nil
		}
	case "list":
		var reply serverconn.Listing
		if json.Unmarshal(data, &reply) == nil && reply.Entries != nil {
			return reply, nil
		}
	case "exec":
		var reply serverconn.ExecResult
		if json.Unmarshal(data, &reply) == nil {
			return reply, nil
		}
	case "sample":
		var reply serverconn.Sample
		if json.Unmarshal(data, &reply) == nil && !reply.SampledAt.IsZero() && (reply.Status == "available" || reply.Status == "partial" || reply.Status == "unavailable") {
			reply.SampledAt = time.Now().UTC()
			if reply.LastSuccess != nil {
				reply.LastSuccess = &reply.SampledAt
			}
			return reply, nil
		}
	}
	return nil, serverconn.ErrUnavailable
}
