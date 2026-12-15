package auth

import (
	"context"
	"sync/atomic"
)

// AccessExemption reports whether a user may use the API whatever
// ACCESS_ALLOWED_EMAILS says. It exempts workspace service accounts, whose
// placeholder address is outside every company domain and which never sign
// in interactively.
type AccessExemption func(ctx context.Context, userID string) (bool, error)

var activeAccessExemption atomic.Pointer[AccessExemption]

// SetAccessExemption installs the process-wide exemption. Passing nil
// removes it.
func SetAccessExemption(fn AccessExemption) {
	if fn == nil {
		activeAccessExemption.Store(nil)
		return
	}
	activeAccessExemption.Store(&fn)
}

// accessExempt consults the installed exemption for a credential that
// carries only a user ID.
func accessExempt(ctx context.Context, userID string) (bool, error) {
	fn := activeAccessExemption.Load()
	if fn == nil {
		return false, nil
	}
	return (*fn)(ctx, userID)
}
