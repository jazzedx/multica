package daemon

import (
	"context"
	"strings"
	"time"

	"github.com/multica-ai/multica/server/internal/cli"
)

// usingDaemonCredential reports whether the client authenticates with the
// daemon's own credential rather than the user login.
func (d *Daemon) usingDaemonCredential() bool {
	return strings.HasPrefix(d.client.Token(), cli.DaemonCredentialPrefix)
}

// adoptDaemonCredential switches the client to the daemon's own credential:
// the stored one when it was issued for the current login, server and daemon
// id, otherwise a freshly traded one. A server that does not issue them (404)
// or a failed trade leaves the daemon on the user login.
func (d *Daemon) adoptDaemonCredential(ctx context.Context) {
	if d.userLogin == "" || d.cfg.DaemonID == "" {
		return
	}
	if stored, ok := cli.LoadDaemonCredential(d.cfg.Profile); ok &&
		stored.ServerURL == d.cfg.ServerBaseURL &&
		stored.DaemonID == d.cfg.DaemonID &&
		stored.LoginFingerprint == cli.LoginFingerprint(d.userLogin) {
		d.client.SetToken(stored.Token)
		return
	}
	d.tradeUserLogin(ctx)
}

// tradeUserLogin exchanges the user login for a new daemon credential and
// stores it. A credential that cannot be stored is still used for this run.
func (d *Daemon) tradeUserLogin(ctx context.Context) {
	d.client.SetToken(d.userLogin)
	reqCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	token, err := d.client.IssueDaemonCredential(reqCtx, d.cfg.DaemonID, d.cfg.Profile)
	if err != nil {
		d.logger.Debug("daemon credential not issued; staying on the user login", "error", err)
		return
	}
	if err := cli.SaveDaemonCredential(d.cfg.Profile, cli.DaemonCredential{
		ServerURL:        d.cfg.ServerBaseURL,
		DaemonID:         d.cfg.DaemonID,
		LoginFingerprint: cli.LoginFingerprint(d.userLogin),
		Token:            token,
	}); err != nil {
		d.logger.Warn("daemon credential could not be saved; the next start trades the login again", "error", err)
	}
	d.client.SetToken(token)
	d.logger.Info("daemon authenticated with its own credential")
}

// recoverRejectedDaemonCredential handles a stored credential the server no
// longer accepts: it is dropped and the user login traded again. Reports
// whether the client changed tokens, i.e. whether a retry can succeed.
func (d *Daemon) recoverRejectedDaemonCredential(ctx context.Context, err error) bool {
	if !isUnauthorizedError(err) || !d.usingDaemonCredential() {
		return false
	}
	d.logger.Warn("daemon credential rejected by server; trading the user login again")
	if clearErr := cli.ClearDaemonCredential(d.cfg.Profile); clearErr != nil {
		d.logger.Warn("could not remove the rejected daemon credential", "error", clearErr)
	}
	d.tradeUserLogin(ctx)
	return true
}
