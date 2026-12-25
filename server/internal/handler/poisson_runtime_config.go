package handler

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"errors"
	"net/url"
	"os"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/auth"
)

// ConfigurePoissonRuntimeQuery initializes a runtime-only gateway. No fallback
// URL or service credential is retained. The host key cannot mint MCP grants.
func (h *Handler) ConfigurePoissonRuntimeQuery(origin, runtimeID string, secret []byte, get poissonAccountReader, dispatch func(context.Context, string, []byte) ([]byte, error)) error {
	h.poissonQuery = nil
	u, err := url.Parse(origin)
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.RawPath != "" || (u.Path != "" && u.Path != "/") {
		return errors.New("personal query gateway requires a verified HTTPS origin")
	}
	if len(secret) < 32 || auth.ValidateJWTSecret(string(secret)) != nil || get == nil || dispatch == nil {
		return errors.New("personal query gateway requires an account store and a strong JWT signing secret")
	}
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte("multica-poisson-private-query:runtime-dispatch:v1"))
	id, err := uuid.Parse(runtimeID)
	if err != nil || id == uuid.Nil || id.String() != runtimeID {
		return errors.New("personal query gateway requires a canonical runtime UUID")
	}
	h.poissonQuery = &poissonQueryGateway{mcpURL: u.Scheme + "://" + u.Host + poissonMCPPath, signingKey: mac.Sum(nil), getAccount: get, runtimeID: runtimeID, syncAgent: os.Getenv("MULTICA_POISSON_SYNC_AGENT_ID"), dispatch: dispatch}
	return nil
}
