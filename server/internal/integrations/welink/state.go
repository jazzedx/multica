package welink

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"time"
)

// Errors of the binding state machine.
var (
	ErrStateMalformed      = errors.New("weLink binding state is malformed")
	ErrStateSignature      = errors.New("weLink binding state signature is invalid")
	ErrStateExpired        = errors.New("weLink binding state has expired")
	ErrStateReplayed       = errors.New("weLink binding state was already used")
	ErrStateSecretMissing  = errors.New("weLink binding state machine needs a signing secret")
	ErrExchangeInvalid     = errors.New("weLink binding exchange returned no userId")
	ErrExchangeCodeMissing = errors.New("weLink binding callback code is empty")
)

// Binding is the result of a completed OAuth/scan callback: the multica user
// and the WeLink userId they are bound to.
type Binding struct {
	UserID       string    `json:"user_id"`
	WorkspaceID  string    `json:"workspace_id,omitempty"`
	WelinkUserID string    `json:"welink_user_id"`
	Source       string    `json:"source"`
	BoundAt      time.Time `json:"bound_at"`
}

// ExchangeFunc turns the OAuth/scan code from the callback into a WeLink
// userId. A-2 tests use a mock; VTX-410 B plugs the real exchange in here.
type ExchangeFunc func(ctx context.Context, code string) (welinkUserID string, err error)

// stateClaims is the signed payload of a state token.
type stateClaims struct {
	UserID      string `json:"u"`
	WorkspaceID string `json:"w,omitempty"`
	Nonce       string `json:"n"`
	IssuedAt    int64  `json:"iat"`
	ExpiresAt   int64  `json:"exp"`
}

// StateMachine issues and verifies the OAuth/scan state token: HMAC-SHA256
// over a base64url JSON payload, an expiry timestamp and a one-time nonce.
// VTX-409 A-2 builds the skeleton against a mock exchange; VTX-410 B only
// connects the real callback and does not rewrite it.
type StateMachine struct {
	secret []byte
	ttl    time.Duration
	now    func() time.Time
	mu     sync.Mutex
	used   map[string]int64
}

// NewStateMachine builds a state machine signed with secret. The TTL defaults
// to 10 minutes.
func NewStateMachine(secret []byte, ttl time.Duration) (*StateMachine, error) {
	if len(secret) == 0 {
		return nil, ErrStateSecretMissing
	}
	if ttl <= 0 {
		ttl = 10 * time.Minute
	}
	return &StateMachine{
		secret: append([]byte(nil), secret...),
		ttl:    ttl,
		now:    time.Now,
		used:   map[string]int64{},
	}, nil
}

// Issue creates a signed state token for userID (optionally scoped to a
// workspace). The nonce makes the token single-use on callback.
func (m *StateMachine) Issue(userID, workspaceID string) (string, error) {
	if strings.TrimSpace(userID) == "" {
		return "", ErrStateMalformed
	}
	now := m.now()
	claims := stateClaims{
		UserID:      userID,
		WorkspaceID: workspaceID,
		Nonce:       randomHex(16),
		IssuedAt:    now.Unix(),
		ExpiresAt:   now.Add(m.ttl).Unix(),
	}
	body, err := json.Marshal(claims)
	if err != nil {
		return "", err
	}
	payload := base64.RawURLEncoding.EncodeToString(body)
	return payload + "." + m.sign(payload), nil
}

func (m *StateMachine) sign(payload string) string {
	mac := hmac.New(sha256.New, m.secret)
	_, _ = mac.Write([]byte(payload))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

// Verify checks the token's signature and expiry and returns its claims.
// It does not consume the token; Callback does.
func (m *StateMachine) Verify(state string) (stateClaims, error) {
	var claims stateClaims
	payload, sig, ok := strings.Cut(strings.TrimSpace(state), ".")
	if !ok || payload == "" || sig == "" {
		return claims, ErrStateMalformed
	}
	expected := m.sign(payload)
	if !hmac.Equal([]byte(sig), []byte(expected)) {
		return claims, ErrStateSignature
	}
	body, err := base64.RawURLEncoding.DecodeString(payload)
	if err != nil || json.Unmarshal(body, &claims) != nil || claims.UserID == "" || claims.Nonce == "" || claims.ExpiresAt == 0 {
		return claims, ErrStateMalformed
	}
	if m.now().Unix() > claims.ExpiresAt {
		return claims, ErrStateExpired
	}
	return claims, nil
}

// consume verifies the token and marks its nonce used, refusing a replay.
func (m *StateMachine) consume(state string) (stateClaims, error) {
	claims, err := m.Verify(state)
	if err != nil {
		return claims, err
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	for nonce, expires := range m.used {
		if m.now().Unix() > expires {
			delete(m.used, nonce)
		}
	}
	if _, seen := m.used[claims.Nonce]; seen {
		return stateClaims{}, ErrStateReplayed
	}
	m.used[claims.Nonce] = claims.ExpiresAt
	return claims, nil
}

// Callback validates the state from the OAuth/scan callback, exchanges the
// code for a WeLink userId and returns the binding to persist. A state token
// cannot be replayed.
func (m *StateMachine) Callback(ctx context.Context, state, code string, exchange ExchangeFunc) (Binding, error) {
	claims, err := m.consume(state)
	if err != nil {
		return Binding{}, err
	}
	if strings.TrimSpace(code) == "" {
		return Binding{}, ErrExchangeCodeMissing
	}
	if exchange == nil {
		return Binding{}, ErrExchangeInvalid
	}
	welinkUserID, err := exchange(ctx, code)
	if err != nil {
		return Binding{}, err
	}
	welinkUserID = strings.TrimSpace(welinkUserID)
	if welinkUserID == "" {
		return Binding{}, ErrExchangeInvalid
	}
	return Binding{
		UserID:       claims.UserID,
		WorkspaceID:  claims.WorkspaceID,
		WelinkUserID: welinkUserID,
		Source:       "oauth",
		BoundAt:      m.now(),
	}, nil
}

// MockExchange is the A-2 callback stub: it maps an auth code to a mock
// WeLink userId ("mock-" + code). A test can override the map or return an
// error through MockExchanging.
func MockExchange(codes map[string]string) ExchangeFunc {
	return func(_ context.Context, code string) (string, error) {
		if id, ok := codes[code]; ok {
			return id, nil
		}
		return "mock-" + code, nil
	}
}

// randomNonceHex exposes the nonce generator to tests through Issue.
func newNonce() string {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return hex.EncodeToString([]byte(time.Now().String()))
	}
	return hex.EncodeToString(b)
}
