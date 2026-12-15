//go:build linux || windows

package relayclient

// Knowledge-base sync runs here, in the station itself: the server asks for a
// provider read (spaces, tree, page, asset) and the station talks to the
// upstream wiki over its REST API. Nothing about a sync depends on an MCP
// server, an adapter package or Python being installed on the station — the
// platform protocols live in internal/externalwiki, shared with the server's
// direct connection mode.
//
// The request body is a bounded JSON object of ids; credentials arrive in the
// call's auth (a personal access token, a domain account, or an application's
// id and secret for the hosted platforms).

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/multica-ai/multica/server/internal/externalwiki"
	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

// kbSyncArgs is the request body of one sync read. Only the fields the
// operation needs may be set.
type kbSyncArgs struct {
	Team    string `json:"team,omitempty"`
	SpaceID string `json:"space_id,omitempty"`
	RootID  string `json:"root_id,omitempty"`
	PageID  string `json:"page_id,omitempty"`
	AssetID string `json:"asset_id,omitempty"`
	// Parent resumes a tree walk, for providers that list one level at a time.
	Parent string `json:"parent,omitempty"`
	// Site overrides the resource's target for this call, so a sync source can
	// name its own endpoint instead of the station's configured one.
	Site string `json:"site,omitempty"`
}

// kbSyncCredential is what the call's auth amounts to at the upstream service.
type kbSyncCredential struct {
	bearer   string
	username string
	secret   string
}

func kbSyncCredentialOf(auth relayprotocol.Auth) (kbSyncCredential, error) {
	if auth.PAT != "" {
		// A hosted platform pairs the personal access token (the application
		// secret) with the account name (the application id).
		return kbSyncCredential{bearer: auth.PAT, username: auth.Username}, nil
	}
	if auth.Username == "" || auth.Secret == "" {
		return kbSyncCredential{}, errors.New("a personal access token or a domain account is required")
	}
	return kbSyncCredential{username: auth.Username, secret: auth.Secret}, nil
}

// external converts the station credential into the shared provider's form.
// The hosted platforms sign in an application, whose id travels as the
// username and whose secret is the personal access token.
func (c kbSyncCredential) external() externalwiki.Credential {
	return externalwiki.Credential{
		PAT:      c.bearer,
		Username: c.username,
		Secret:   c.secret,
		AppID:    c.username,
	}
}

// kbSyncBaseURL resolves the upstream site: this call's override, else the
// resource target when the operator configured one, else the deployment's
// default for the provider.
func kbSyncBaseURL(r resource, args kbSyncArgs, provider string) (string, error) {
	raw := strings.TrimSpace(args.Site)
	if raw == "" {
		raw = strings.TrimSpace(r.Target)
	}
	return externalwiki.NormalizeSite(externalwiki.Provider(provider), raw)
}

// readKBSyncArgs parses the bounded argument object.
func readKBSyncArgs(body io.Reader, length int64) (kbSyncArgs, error) {
	var args kbSyncArgs
	raw, err := io.ReadAll(io.LimitReader(body, relayprotocol.MaxKBSyncArgSize+1))
	if err != nil || int64(len(raw)) > relayprotocol.MaxKBSyncArgSize || (length >= 0 && int64(len(raw)) != length) {
		return args, errInvalid
	}
	if strictJSON(raw, &args) != nil {
		return kbSyncArgs{}, errInvalid
	}
	for _, id := range []string{args.Team, args.SpaceID, args.PageID, args.AssetID, args.RootID, args.Parent} {
		if id != "" && !externalwiki.ValidID(id) {
			return kbSyncArgs{}, errInvalid
		}
	}
	if len(args.Site) > relayprotocol.MaxKBSyncSiteBytes {
		return kbSyncArgs{}, errInvalid
	}
	return args, nil
}

// errTooLarge marks an attachment above the sync engine's per-asset limit.
var errTooLarge = errors.New("kb sync: object exceeds the size limit")

// kbSyncFailure is a refused read that carries its own status and reason. A
// plain error turned into a bare 502, so a source with no personal access
// token, a page the token cannot see and a site that is actually down all read
// the same way on the server.
type kbSyncFailure struct {
	status  int
	message string
}

func (e *kbSyncFailure) Error() string { return e.message }

// relayUpstreamStatus carries an upstream status to the call result.
type relayUpstreamStatus struct{ status int }

func (e *relayUpstreamStatus) Error() string {
	return fmt.Sprintf("upstream returned HTTP %d", e.status)
}

// kbSyncErrorOf maps the shared provider's error vocabulary onto the relay's:
// a rejected credential stays a 401, a throttle or an outage keeps its status,
// and every other refusal keeps its own words instead of becoming a bare 502.
func kbSyncErrorOf(err error) error {
	var failure *externalwiki.Failure
	var denied *externalwiki.PermissionDenied
	switch {
	case err == nil:
		return nil
	case errors.Is(err, externalwiki.ErrTooLarge):
		return errTooLarge
	case errors.Is(err, externalwiki.ErrCredentialRejected):
		return errUnauthorized
	case errors.As(err, &denied):
		// The application's credentials were accepted; a scope is missing. The
		// message names it, which is more useful than a bare 403.
		return &kbSyncFailure{status: http.StatusForbidden, message: denied.Message}
	case errors.As(err, &failure):
		switch failure.Status {
		case http.StatusTooManyRequests:
			return &relayUpstreamStatus{status: http.StatusTooManyRequests}
		case http.StatusBadGateway:
			return &kbSyncFailure{status: http.StatusBadGateway, message: failure.Message}
		default:
			if failure.Status >= http.StatusInternalServerError {
				return &relayUpstreamStatus{status: failure.Status}
			}
			return &kbSyncFailure{status: failure.Status, message: failure.Message}
		}
	default:
		return errUpstream
	}
}

// runKBSync performs one native sync read and returns its JSON reply.
func runKBSync(ctx context.Context, client *http.Client, r resource, req relayprotocol.Request, auth relayprotocol.Auth, body io.Reader) (*http.Response, error) {
	if !req.ValidKBSyncCall() {
		return nil, errInvalid
	}
	args, err := readKBSyncArgs(body, req.ContentLength)
	if err != nil {
		return nil, err
	}
	cred, err := kbSyncCredentialOf(auth)
	if err != nil {
		return nil, errDenied
	}
	if externalwiki.Hosted(externalwiki.Provider(req.Provider)) && cred.username == "" {
		// The hosted platforms sign in an application: the app id travels as
		// the username so the same auth carries a token connection.
		return nil, &kbSyncFailure{status: http.StatusUnauthorized, message: "this platform needs the application's id and secret"}
	}
	base, err := kbSyncBaseURL(r, args, req.Provider)
	if err != nil {
		return nil, errInvalid
	}
	reply, err := externalwiki.Read(client, externalwiki.Provider(req.Provider), base, req.Operation, externalwiki.Args{
		Team:        args.Team,
		SpaceID:     args.SpaceID,
		RootID:      args.RootID,
		PageID:      args.PageID,
		AssetID:     args.AssetID,
		ParentToken: args.Parent,
	}, cred.external())
	if err != nil {
		return nil, kbSyncErrorOf(err)
	}
	data, err := json.Marshal(reply)
	if err != nil {
		return nil, errUpstream
	}
	return rpcResult(http.StatusOK, data), nil
}
