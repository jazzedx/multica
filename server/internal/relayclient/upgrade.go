//go:build linux || windows

package relayclient

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"runtime"

	"github.com/multica-ai/multica/server/internal/cli"
	"github.com/multica-ai/multica/server/pkg/relayprotocol"
)

// UpgradeInstalled ends Run after the server installed a new executable for
// this station. The caller restarts the station from Path.
type UpgradeInstalled struct{ Path string }

func (e *UpgradeInstalled) Error() string {
	return "relay upgraded; restart required from " + e.Path
}

// installUpgrade is replaced by tests.
var installUpgrade = cli.InstallVerifiedArchive

func (s *calls) stationResource(i relayprotocol.Invoke, req relayprotocol.Request) (resource, bool) {
	if !req.ValidStationUpgrade() || i.ResourceID != s.site.RelayID {
		return resource{}, false
	}
	return resource{Kind: "station", ID: i.ResourceID, Target: runtime.GOOS + "/" + runtime.GOARCH}, true
}

func (s *calls) performUpgrade(ctx context.Context, req relayprotocol.Request, body io.Reader) (*http.Response, error) {
	if !req.ValidStationUpgrade() || req.Target != runtime.GOOS+"/"+runtime.GOARCH {
		return nil, errDenied
	}
	archive, err := io.ReadAll(io.LimitReader(body, req.ContentLength+1))
	if err != nil || int64(len(archive)) != req.ContentLength {
		return nil, errInvalid
	}
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	path, err := installUpgrade(archive, req.ReleaseSHA256)
	if err != nil {
		return serverResponse(http.StatusUnprocessableEntity, map[string]string{"error": fmt.Sprintf("install failed: %v", err)})
	}
	s.installed.Store(&path)
	return serverResponse(http.StatusOK, map[string]string{"status": "installed"})
}

// announceUpgrade runs after the call's reply is written, so the server
// learns of the installation before the session closes.
func (s *calls) announceUpgrade() {
	if path := s.installed.Swap(nil); path != nil {
		select {
		case s.upgraded <- *path:
		default:
		}
	}
}
