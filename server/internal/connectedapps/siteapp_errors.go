package connectedapps

import (
	"errors"
	"fmt"

	"github.com/multica-ai/multica/server/internal/relay"
)

// SiteAppInputError is a connect request the member can correct. Code is the
// stable name clients translate; Message is the English fallback and never
// contains upstream text.
type SiteAppInputError struct {
	Code    string
	Message string
}

func (e *SiteAppInputError) Error() string { return e.Message }

// Codes a site app connect attempt can fail with.
const (
	SiteAppCodeAddressInvalid   = "site_address_invalid"
	SiteAppCodeUsernameInvalid  = "username_invalid"
	SiteAppCodePasswordInvalid  = "password_invalid"
	SiteAppCodeRelayRequired    = "relay_required"
	SiteAppCodeRelayUnavailable = "relay_unavailable"
	SiteAppCodeRelayNotAllowed  = "relay_not_allowed"
	SiteAppCodeRelayOffline     = "relay_offline"
	SiteAppCodeRelayFailed      = "relay_failed"
	SiteAppCodeConnectFailed    = "connect_failed"
	// SiteAppCodeMembershipRequired: the person was removed or became a guest
	// while the sign-in ran, so the account was not saved.
	SiteAppCodeMembershipRequired = "membership_required"
)

var (
	// ErrSiteAppRelayOffline means the bound relay station has no live session.
	ErrSiteAppRelayOffline = errors.New("connectedapps: relay offline")
	// ErrSiteAppRelayFailed means the relay station did not complete the call.
	ErrSiteAppRelayFailed = errors.New("connectedapps: relay call failed")
	// ErrSiteAppMembershipRequired means the person signing in is no longer a
	// member of the workspace, or is a guest.
	ErrSiteAppMembershipRequired = errors.New("connectedapps: workspace membership required")
)

func siteAddressError(message string) error {
	return &SiteAppInputError{Code: SiteAppCodeAddressInvalid, Message: message}
}

// siteRelayDispatchError gives a failed relay call its type and keeps the
// cause for the server log.
func siteRelayDispatchError(err error) error {
	if errors.Is(err, relay.ErrOffline) {
		return fmt.Errorf("%w: %w", ErrSiteAppRelayOffline, err)
	}
	return fmt.Errorf("%w: %w", ErrSiteAppRelayFailed, err)
}
