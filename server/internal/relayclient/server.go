//go:build linux || windows

package relayclient

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"

	"github.com/multica-ai/multica/server/internal/serverconn"
	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

func (s *calls) performServer(ctx context.Context, r resource, req relayprotocol.Request, body io.Reader) (*http.Response, error) {
	if !req.ValidServerCall() || req.ResourceID != r.ID {
		return nil, errDenied
	}
	raw, err := io.ReadAll(io.LimitReader(body, req.ContentLength+1))
	var call serverconn.RelayCall
	if err != nil || int64(len(raw)) != req.ContentLength || strictJSON(raw, &call) != nil {
		return nil, errInvalid
	}
	op := serverconn.Operation{Operation: req.Operation, Path: call.Path, Command: call.Command, Timeout: call.Timeout}
	if op.Operation == "test" && op.Path != "" || op.Operation != "test" && op.Validate() != nil {
		return nil, errInvalid
	}
	if r.Server == nil {
		if !r.workspace && (!s.trustSSHKnownHosts || call.Target.Protocol != "ssh") {
			return nil, errDenied
		}
		target := call.Target
		if target.Validate() != nil || target != call.Target {
			return nil, errInvalid
		}
		if target.RelayResourceID() != req.ResourceID {
			return nil, errDenied
		}
		if !r.workspace {
			return performKnownHostServer(ctx, target, call.Secret, op)
		}
		r.Server = &target
	}
	target := *r.Server
	if target.Secure() && target.Fingerprint == "" && req.Operation != "test" {
		return nil, errDenied
	}
	// Compare the complete binding even when the invitation's resource ID matches.
	expected := target
	expected.Name = call.Target.Name
	probe := req.Operation == "test" && target.Secure() && call.Target.Fingerprint == ""
	if probe {
		expected.Fingerprint = ""
	}
	if expected != call.Target {
		return nil, errDenied
	}
	var v any
	status := http.StatusOK
	if probe {
		if call.Secret != "" {
			return nil, errDenied
		}
		observed, err := serverconn.ProbeHostKey(ctx, target)
		if errors.Is(err, serverconn.ErrConfig) {
			return nil, errInvalid
		}
		if err != nil {
			return nil, err
		}
		if !r.workspace && observed != target.Fingerprint {
			return nil, errDenied
		}
		status = http.StatusConflict
		v = map[string]string{"host_fingerprint": observed}
	} else {
		if target.ValidateCredential(call.Secret) != nil {
			return nil, errInvalid
		}
		v, err = serverconn.Execute(ctx, target, call.Secret, op)
		if errors.Is(err, serverconn.ErrConfig) || errors.Is(err, serverconn.ErrPath) || errors.Is(err, serverconn.ErrOperation) {
			return nil, errInvalid
		}
		if err != nil {
			return nil, err
		}
	}
	return serverResponse(status, v)
}

func performKnownHostServer(ctx context.Context, target serverconn.Target, secret string, op serverconn.Operation) (*http.Response, error) {
	keys, err := currentKnownHostKeys(target)
	var result any
	if err == nil {
		result, err = serverconn.ExecuteKnownHostSSH(ctx, target, secret, op, keys)
	}
	var observed *serverconn.HostKey
	switch {
	case errors.Is(err, serverconn.ErrSSHHostUntrusted):
		return serverResponse(http.StatusForbidden, map[string]string{"error": relayprotocol.SSHHostUntrusted})
	case errors.As(err, &observed):
		return serverResponse(http.StatusConflict, map[string]string{"host_fingerprint": observed.Fingerprint})
	case errors.Is(err, serverconn.ErrConfig), errors.Is(err, serverconn.ErrOperation), errors.Is(err, serverconn.ErrPath):
		return nil, errInvalid
	case err != nil:
		return nil, err
	default:
		return serverResponse(http.StatusOK, result)
	}
}

func serverResponse(status int, v any) (*http.Response, error) {
	data, err := json.Marshal(v)
	if err != nil || len(data) > relayprotocol.MaxServerResultBytes {
		return nil, serverconn.ErrUnavailable
	}
	return &http.Response{StatusCode: status, Header: http.Header{"Content-Type": []string{"application/json"}}, Body: io.NopCloser(bytes.NewReader(data))}, nil
}
