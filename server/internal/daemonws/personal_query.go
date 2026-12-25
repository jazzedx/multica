package daemonws

import (
	"context"
	"encoding/json"
	"github.com/google/uuid"
	"github.com/gorilla/websocket"
	"github.com/multica-ai/multica/server/internal/personalroute"
	"github.com/multica-ai/multica/server/pkg/protocol"
	"net/http"
	"slices"
	"strings"
	"time"
)

// ConfigurePersonalRoute runs before the hub starts accepting connections. Encrypted
// request frames are unicast to one local socket and never enter the event relay.
func (h *Hub) ConfigurePersonalRoute(r *personalroute.Route) { h.personalRoute = r }

func (h *Hub) personalChallenge(identity ClientIdentity) http.Header {
	r := h.personalRoute
	if r == nil || !identity.SecureTransport || !slices.Contains(identity.RuntimeIDs, r.RuntimeID) || !slices.Contains(strings.Split(identity.Capabilities, ","), personalroute.Capability) {
		return nil
	}
	headers := make(http.Header)
	headers.Set(personalroute.ChallengeHeader, uuid.NewString())
	return headers
}

// The first client frame proves it holds the operator-enrolled host key. A
// runtime owner token alone can subscribe to this UUID, so it cannot attest B.
func (h *Hub) verifyPersonalPeer(conn *websocket.Conn, id string) bool {
	conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	conn.SetReadLimit(4096)
	var msg protocol.Message
	if conn.ReadJSON(&msg) != nil || msg.Type != personalroute.Proof {
		return false
	}
	var f personalroute.Frame
	if json.Unmarshal(msg.Payload, &f) != nil || f.ID != id {
		return false
	}
	_, err := h.personalRoute.Open(personalroute.Proof, f)
	return err == nil
}

func (c *client) acceptsPersonal() bool {
	r := c.hub.personalRoute
	return r != nil && c.identity.PersonalVerified && c.identity.SecureTransport && c.allowsRuntime(r.RuntimeID)
}
func (h *Hub) DispatchPersonalQuery(ctx context.Context, runtimeID string, body []byte) ([]byte, error) {
	r := h.personalRoute
	if r == nil || runtimeID != r.RuntimeID || len(body) > personalroute.MaxInput {
		return nil, personalroute.ErrUnavailable
	}
	h.mu.RLock()
	var peer *client
	for c := range h.byRuntime[runtimeID] {
		if c.acceptsPersonal() {
			if peer != nil {
				h.mu.RUnlock()
				return nil, personalroute.ErrUnavailable
			}
			peer = c
		}
	}
	h.mu.RUnlock()
	if peer == nil || !peer.identity.SessionGuard.Valid() {
		return nil, personalroute.ErrUnavailable
	}
	id := uuid.NewString()
	frame, err := r.Seal(personalroute.Request, id, body)
	if err != nil {
		return nil, err
	}
	reply := make(chan []byte, 1)
	peer.personalMu.Lock()
	if len(peer.personalPending) >= 8 {
		peer.personalMu.Unlock()
		return nil, personalroute.ErrUnavailable
	}
	if peer.personalPending == nil {
		peer.personalPending = make(map[string]chan []byte)
	}
	peer.personalPending[id] = reply
	peer.personalMu.Unlock()
	defer func() { peer.personalMu.Lock(); delete(peer.personalPending, id); peer.personalMu.Unlock() }()
	if ctx.Err() != nil || !peer.trySend(frame) {
		return nil, personalroute.ErrUnavailable
	}
	timer := time.NewTimer(35 * time.Second)
	defer timer.Stop()
	select {
	case data := <-reply:
		if len(data) > 0 && peer.allowsRuntime(runtimeID) {
			return data, nil
		}
	case <-peer.ctx.Done():
	case <-ctx.Done():
	case <-timer.C:
	}
	return nil, personalroute.ErrUnavailable
}
func (c *client) acceptPersonalResult(raw json.RawMessage) {
	if !c.acceptsPersonal() {
		return
	}
	var f personalroute.Frame
	if json.Unmarshal(raw, &f) != nil {
		return
	}
	c.personalMu.Lock()
	reply := c.personalPending[f.ID]
	c.personalMu.Unlock()
	if reply == nil {
		return
	}
	data, err := c.hub.personalRoute.Open(personalroute.Response, f)
	if err != nil {
		return
	}
	select {
	case reply <- data:
	default:
	}
}
