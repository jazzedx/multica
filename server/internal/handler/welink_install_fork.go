package handler

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/multica-ai/multica/server/internal/custom/welinkapp"
	"github.com/multica-ai/multica/server/internal/integrations/welink"
	"github.com/multica-ai/multica/server/internal/logger"
)

// WeLink app credentials and member binding (VTX-410 B).
//
// The instance-wide app credentials are entered by a platform administrator
// on the WeLink settings page and sealed with secretbox (MULTICA_WELINK_SECRET_KEY).
// A member binds their own WeLink identity from the Apps page: the primary
// path is OAuth/scan (state machine from VTX-409 A-2), the fallback is an
// employee number looked up through the read-only contact API. The app
// secret never leaves the server and is never returned to a client.

var (
	errWelinkSecretKeyMissing   = errors.New("weLink secret key is not configured")
	errWelinkCredentialsMissing = errors.New("weLink app credentials are not configured")
)

const (
	welinkInstallTestTitle   = "Multica WeLink 连接测试"
	welinkInstallTestContent = "这是一条来自 Multica 的连接测试消息，收到即表示 WeLink 应用接入可用。"
)

const (
	welinkBindModeLightapp = "lightapp"
	welinkBindModeOAuth    = "oauth"
	// welinkJSAPIScript is the online WeLink JSAPI bundle the login-free
	// entry page loads (docs: 轻应用 › 开发须知 › 引入线上的JSAPI).
	welinkJSAPIScript = "https://open.welink.huaweicloud.com/wecode/docs/jsapi/2.0.1/hwh5-cloudonline.js"
)

// welinkBindMode picks the primary scan target. lightapp (default) encodes the
// login-free entry page so a scan never hits the WeLink SSO login wall; oauth
// restores the legacy authorize-URL QR for rollback via
// MULTICA_WELINK_BIND_MODE=oauth.
func welinkBindMode() string {
	if strings.ToLower(strings.TrimSpace(os.Getenv("MULTICA_WELINK_BIND_MODE"))) == welinkBindModeOAuth {
		return welinkBindModeOAuth
	}
	return welinkBindModeLightapp
}

// SaveWelinkInstallationRequest is PUT /api/welink/notify/installation.
type SaveWelinkInstallationRequest struct {
	AppID     string `json:"app_id"`
	AppSecret string `json:"app_secret"`
}

// WelinkInstallationResponse is the instance-wide app state returned by the
// credential endpoints. The secret itself is never part of it.
type WelinkInstallationResponse struct {
	Status    string `json:"status"`
	AppID     string `json:"app_id"`
	HasSecret bool   `json:"has_secret"`
	Sender    string `json:"sender"`
	Rotated   bool   `json:"rotated,omitempty"`
}

// WelinkBindingResponse is GET /api/welink/bind/status and the result of the
// bind/unbind endpoints.
type WelinkBindingResponse struct {
	Status       string  `json:"status"`
	WelinkUserID string  `json:"welink_user_id,omitempty"`
	Source       string  `json:"source,omitempty"`
	BoundAt      *string `json:"bound_at,omitempty"`
	// UpdatedAt is the binding row version; a rebind or re-authorization moves
	// it so the client can tell a fresh completion from the previous binding.
	UpdatedAt *string `json:"updated_at,omitempty"`
	// Available is true when the instance has usable app credentials.
	Available bool `json:"available"`
}

// BeginWelinkBindingRequest is POST /api/welink/bind/begin.
type BeginWelinkBindingRequest struct {
	WorkspaceID string `json:"workspace_id"`
}

// BeginWelinkBindingResponse carries the authorization URL to open or render
// as a QR code.
type BeginWelinkBindingResponse struct {
	AuthorizeURL string `json:"authorize_url"`
	// LightappEntryURL is the login-free (JSAPI) entry page the member scans
	// with WeLink; the entry page captures HWH5.getAuthCode inside the client
	// and posts it back, so no SSO login wall appears. Empty in oauth mode.
	LightappEntryURL string `json:"lightapp_entry_url,omitempty"`
}

// EmployeeNoBindingRequest is POST /api/welink/bind/employee-no.
type EmployeeNoBindingRequest struct {
	EmployeeNo string `json:"employee_no"`
}

func (h *Handler) isWelinkPlatformAdmin(r *http.Request) (bool, error) {
	userID := requestUserID(r)
	if userID == "" {
		return false, nil
	}
	return h.platformAdminStore().IsPlatformAdmin(r.Context(), userID)
}

// welinkRealForCredentials returns the real WeLink client for the given
// credentials. Tests swap in h.WelinkReal to point at a fake open platform.
func (h *Handler) welinkRealForCredentials(appID, appSecret string) *welink.RealUpstream {
	if h.WelinkReal != nil {
		return h.WelinkReal
	}
	return welink.NewRealUpstream(welink.RealConfig{
		Credentials: func(context.Context) (string, string, error) {
			return appID, appSecret, nil
		},
	})
}

// welinkRealClient builds the real client backed by the stored installation.
func (h *Handler) welinkRealClient() (*welink.RealUpstream, error) {
	if h.WelinkReal != nil {
		return h.WelinkReal, nil
	}
	if h.WelinkBox == nil {
		return nil, errWelinkSecretKeyMissing
	}
	box := h.WelinkBox
	return welink.NewRealUpstream(welink.RealConfig{
		Credentials: func(ctx context.Context) (string, string, error) {
			inst, err := welink.LoadInstallation(ctx, h.DB, box)
			if err != nil {
				return "", "", err
			}
			if inst == nil || inst.AppID == "" || inst.AppSecret == "" {
				return "", "", errWelinkCredentialsMissing
			}
			return inst.AppID, inst.AppSecret, nil
		},
	}), nil
}

// SaveWelinkInstallation stores the instance-wide app credentials. Only a
// platform administrator may call it. Saving new credentials resets the
// installation to not_connected: the connection test must pass again, and any
// previously issued secret is no longer valid at WeLink.
func (h *Handler) SaveWelinkInstallation(w http.ResponseWriter, r *http.Request) {
	var req SaveWelinkInstallationRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	isAdmin, err := h.isWelinkPlatformAdmin(r)
	if err != nil {
		slog.Warn("welink platform admin check failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to check platform administrator access")
		return
	}
	if !isAdmin {
		writeError(w, http.StatusForbidden, "only a platform administrator may configure the WeLink app")
		return
	}
	appID := strings.TrimSpace(req.AppID)
	appSecret := strings.TrimSpace(req.AppSecret)
	if appID == "" {
		writeErrorCode(w, http.StatusBadRequest, "welink_app_id_required", "app_id is required")
		return
	}
	if appSecret == "" {
		writeErrorCode(w, http.StatusBadRequest, "welink_app_secret_required", "app_secret is required")
		return
	}
	if h.WelinkBox == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{
			"error": "MULTICA_WELINK_SECRET_KEY is not configured on the server",
			"code":  "welink_secret_key_missing",
			"stage": "config",
		})
		return
	}
	sealed, err := h.WelinkBox.Seal([]byte(appSecret))
	if err != nil {
		slog.Warn("welink app secret seal failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to store the WeLink app secret")
		return
	}
	ctx := r.Context()
	var existingID string
	err = h.DB.QueryRow(ctx, `SELECT id::text FROM welink_installation ORDER BY created_at ASC LIMIT 1`).Scan(&existingID)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		slog.Warn("welink installation lookup failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load weLink installation")
		return
	}
	rotated := existingID != ""
	if rotated {
		_, err = h.DB.Exec(ctx, `
			UPDATE welink_installation
			SET app_id = $2, app_secret_encrypted = $3, status = 'not_connected', installed_at = NULL, updated_at = now()
			WHERE id = $1`, existingID, appID, sealed)
	} else {
		_, err = h.DB.Exec(ctx, `
			INSERT INTO welink_installation (app_id, app_secret_encrypted, status, created_at, updated_at)
			VALUES ($1, $2, 'not_connected', now(), now())`, appID, sealed)
	}
	if err != nil {
		slog.Warn("welink installation save failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to save weLink installation")
		return
	}
	writeJSON(w, http.StatusOK, WelinkInstallationResponse{
		Status:    welinkInstallationNotConnected,
		AppID:     appID,
		HasSecret: true,
		Sender:    h.welinkSenderMode(),
		Rotated:   rotated,
	})
}

// TestWelinkInstallation sends a test notification-center card with the
// stored credentials and, on success, flips the installation to active. The
// recipient is the caller's own bound WeLink identity: the test proves the
// credential works end to end without exposing another member's userId.
func (h *Handler) TestWelinkInstallation(w http.ResponseWriter, r *http.Request) {
	isAdmin, err := h.isWelinkPlatformAdmin(r)
	if err != nil {
		slog.Warn("welink platform admin check failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to check platform administrator access")
		return
	}
	if !isAdmin {
		writeError(w, http.StatusForbidden, "only a platform administrator may test the WeLink app")
		return
	}
	if h.WelinkBox == nil {
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{
			"error": "MULTICA_WELINK_SECRET_KEY is not configured on the server",
			"code":  "welink_secret_key_missing",
			"stage": "config",
		})
		return
	}
	ctx := r.Context()
	inst, err := welink.LoadInstallation(ctx, h.DB, h.WelinkBox)
	if err != nil {
		slog.Warn("welink installation load failed", append(logger.RequestAttrs(r), "error", err)...)
		writeJSON(w, http.StatusInternalServerError, map[string]any{
			"error": "failed to read the stored WeLink credentials",
			"code":  "welink_installation_unreadable",
			"stage": "config",
		})
		return
	}
	if inst == nil || inst.AppID == "" || inst.AppSecret == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error": "save the WeLink app credentials first",
			"code":  "welink_not_configured",
			"stage": "config",
		})
		return
	}
	userID := requestUserID(r)
	binding, err := welink.LoadBinding(ctx, h.DB, userID)
	if err != nil {
		slog.Warn("welink binding lookup failed", append(logger.RequestAttrs(r), "error", err)...)
		writeJSON(w, http.StatusInternalServerError, map[string]any{
			"error": "failed to load the WeLink binding",
			"code":  "welink_binding_unreadable",
			"stage": "binding",
		})
		return
	}
	if binding == nil || binding.Status == welinkBindingUnbound || binding.WelinkUserID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{
			"error": "bind your WeLink account before running the connection test",
			"code":  "welink_not_bound",
			"stage": "binding",
		})
		return
	}
	upstream := h.welinkRealForCredentials(inst.AppID, inst.AppSecret)
	msg := welink.Message{Title: welinkInstallTestTitle, Content: welinkInstallTestContent}
	if h.cfg.AppURL != "" {
		msg.URLPath = strings.TrimRight(h.cfg.AppURL, "/") + "/apps"
	}
	resp, sendErr := upstream.SendNotificationCenter(ctx, welink.NotificationRequest{
		ToUserList: []string{binding.WelinkUserID},
		MsgType:    "text",
		MsgTitle:   msg.Normalized().Title,
		MsgContent: msg.Normalized().Content,
		URLPath:    msg.Normalized().URLPath,
	})
	result := welink.Classify(resp, sendErr)
	if result.Class != welink.ClassSuccess {
		if _, err := h.DB.Exec(ctx, `UPDATE welink_installation SET status = 'not_connected', updated_at = now() WHERE id = $1`, inst.ID); err != nil {
			slog.Warn("welink installation reset failed", append(logger.RequestAttrs(r), "error", err)...)
		}
		code := result.Code
		if code == "" {
			code = "network"
		}
		writeJSON(w, http.StatusBadGateway, map[string]any{
			"error":  result.ErrMsg,
			"code":   code,
			"stage":  "service",
			"status": welinkInstallationNotConnected,
		})
		return
	}
	if _, err := h.DB.Exec(ctx, `
		UPDATE welink_installation
		SET status = 'active', installed_at = now(), updated_at = now()
		WHERE id = $1`, inst.ID); err != nil {
		slog.Warn("welink installation activation failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to activate the WeLink installation")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"status":     welinkInstallationActive,
		"app_id":     inst.AppID,
		"has_secret": true,
		"sender":     h.welinkSenderMode(),
		"stage":      "service",
	})
}

func (h *Handler) welinkBindingResponse(ctx context.Context, userID string) (WelinkBindingResponse, error) {
	resp := WelinkBindingResponse{Status: welinkBindingUnbound}
	binding, err := welink.LoadBinding(ctx, h.DB, userID)
	if err != nil {
		return resp, err
	}
	if binding != nil {
		switch binding.Status {
		case welinkBindingBound, welinkBindingNeedsFollow:
			resp.Status = binding.Status
			resp.WelinkUserID = binding.WelinkUserID
			resp.Source = binding.Source
		default:
			resp.Status = welinkBindingUnbound
		}
		if binding.BoundAt != nil {
			s := binding.BoundAt.UTC().Format(time.RFC3339)
			resp.BoundAt = &s
		}
		if binding.UpdatedAt != nil {
			s := binding.UpdatedAt.UTC().Format(time.RFC3339Nano)
			resp.UpdatedAt = &s
		}
	}
	inst, err := welink.LoadInstallation(ctx, h.DB, nil)
	if err != nil {
		return resp, err
	}
	resp.Available = inst != nil && inst.AppID != "" && inst.HasSecret
	return resp, nil
}

// GetWelinkBinding returns the caller's own WeLink binding state for the Apps
// page card.
func (h *Handler) GetWelinkBinding(w http.ResponseWriter, r *http.Request) {
	userID := requestUserID(r)
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "sign in required")
		return
	}
	resp, err := h.welinkBindingResponse(r.Context(), userID)
	if err != nil {
		slog.Warn("welink binding unavailable", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load the WeLink binding")
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (h *Handler) welinkBindRedirectURI(r *http.Request) string {
	origin := strings.TrimRight(strings.TrimSpace(h.cfg.AppURL), "/")
	if origin == "" {
		origin = strings.TrimRight(strings.TrimSpace(r.Header.Get("Origin")), "/")
	}
	if origin == "" {
		return ""
	}
	return origin + "/api/welink/bind/callback"
}

// BeginWelinkBinding issues a signed state and returns the WeLink OAuth URL
// the member opens (or scans) to authorize their own account.
func (h *Handler) BeginWelinkBinding(w http.ResponseWriter, r *http.Request) {
	userID := requestUserID(r)
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "sign in required")
		return
	}
	var req BeginWelinkBindingRequest
	if r.Body != nil {
		_ = json.NewDecoder(r.Body).Decode(&req)
	}
	workspaceID := strings.TrimSpace(req.WorkspaceID)
	if workspaceID == "" {
		workspaceID = h.resolveWorkspaceID(r)
	}
	if h.WelinkState == nil {
		writeErrorCode(w, http.StatusServiceUnavailable, "welink_secret_key_missing", "MULTICA_WELINK_SECRET_KEY is not configured on the server")
		return
	}
	redirectURI := h.welinkBindRedirectURI(r)
	if redirectURI == "" {
		writeErrorCode(w, http.StatusBadRequest, "welink_callback_not_configured", "the application origin is not configured")
		return
	}
	ctx := r.Context()
	inst, err := welink.LoadInstallation(ctx, h.DB, nil)
	if err != nil {
		slog.Warn("welink installation load failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load weLink installation")
		return
	}
	if inst == nil || inst.AppID == "" || !inst.HasSecret {
		writeErrorCode(w, http.StatusBadRequest, "welink_not_configured", "the WeLink app is not configured yet")
		return
	}
	state, err := h.WelinkState.Issue(userID, workspaceID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "failed to issue the binding state")
		return
	}
	authorizeURL := h.welinkRealForCredentials(inst.AppID, inst.AppSecret).AuthorizeURL(inst.AppID, redirectURI, state)
	resp := BeginWelinkBindingResponse{AuthorizeURL: authorizeURL}
	if welinkBindMode() == welinkBindModeLightapp {
		origin := strings.TrimRight(strings.TrimSpace(h.cfg.AppURL), "/")
		if origin == "" {
			origin = strings.TrimRight(strings.TrimSpace(r.Header.Get("Origin")), "/")
		}
		if origin != "" {
			resp.LightappEntryURL = origin + "/api/welink/entry?state=" + url.QueryEscape(state)
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

// WelinkBindCallback handles the OAuth redirect: it verifies the state,
// exchanges the code for a WeLink userId and stores the binding. A browser
// redirect lands back on the Apps page; an API client (or a test) gets JSON.
func (h *Handler) WelinkBindCallback(w http.ResponseWriter, r *http.Request) {
	if h.WelinkState == nil {
		writeErrorCode(w, http.StatusServiceUnavailable, "welink_secret_key_missing", "MULTICA_WELINK_SECRET_KEY is not configured on the server")
		return
	}
	query := r.URL.Query()
	state := query.Get("state")
	code := query.Get("code")
	upstream, err := h.welinkRealClient()
	if err != nil {
		writeErrorCode(w, http.StatusServiceUnavailable, "welink_not_configured", err.Error())
		return
	}
	redirectURI := h.welinkBindRedirectURI(r)
	binding, err := h.WelinkState.Callback(r.Context(), state, code, func(ctx context.Context, authCode string) (string, error) {
		// OAuth authorize codes exchange through the backendlogin token
		// endpoint; the tickets endpoint only takes JSAPI login-free codes.
		return upstream.ExchangeCode(ctx, authCode, redirectURI)
	})
	if err != nil {
		slog.Warn("welink bind callback failed", append(logger.RequestAttrs(r), "error", err)...)
		if target := h.welinkBindRedirectTarget(r.Context(), "", "welink=error"); target != "" {
			http.Redirect(w, r, target, http.StatusFound)
			return
		}
		writeErrorCode(w, http.StatusBadRequest, "welink_bind_failed", err.Error())
		return
	}
	if err := welink.UpsertBinding(r.Context(), h.DB, binding.UserID, binding.WelinkUserID, binding.Source, binding.BoundAt); err != nil {
		slog.Warn("welink binding save failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to save the WeLink binding")
		return
	}
	if target := h.welinkBindRedirectTarget(r.Context(), binding.WorkspaceID, "welink=bound"); target != "" {
		http.Redirect(w, r, target, http.StatusFound)
		return
	}
	resp, err := h.welinkBindingResponse(r.Context(), binding.UserID)
	if err != nil {
		slog.Warn("welink binding response failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load the WeLink binding")
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

// welinkBindRedirectTarget builds the Apps page URL a browser callback lands
// on, or "" when the app origin is not configured.
func (h *Handler) welinkBindRedirectTarget(ctx context.Context, workspaceID, query string) string {
	origin := strings.TrimRight(strings.TrimSpace(h.cfg.AppURL), "/")
	if origin == "" {
		return ""
	}
	var slug string
	if workspaceID != "" {
		_ = h.DB.QueryRow(ctx, `SELECT slug FROM workspace WHERE id = $1`, workspaceID).Scan(&slug)
	}
	if slug == "" {
		_ = h.DB.QueryRow(ctx, `SELECT slug FROM workspace ORDER BY created_at ASC LIMIT 1`).Scan(&slug)
	}
	if slug == "" {
		return origin + "/apps?" + query
	}
	return origin + "/" + slug + "/apps?" + query
}

// BindWelinkEmployeeNo is the fallback binding path: an employee number is
// resolved to a WeLink userId through the read-only contact API.
func (h *Handler) BindWelinkEmployeeNo(w http.ResponseWriter, r *http.Request) {
	userID := requestUserID(r)
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "sign in required")
		return
	}
	var req EmployeeNoBindingRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	employeeNo := strings.TrimSpace(req.EmployeeNo)
	if employeeNo == "" {
		writeErrorCode(w, http.StatusBadRequest, "welink_employee_no_required", "employee_no is required")
		return
	}
	upstream, err := h.welinkRealClient()
	if err != nil {
		writeErrorCode(w, http.StatusServiceUnavailable, "welink_not_configured", err.Error())
		return
	}
	ctx := r.Context()
	welinkUserID, err := upstream.LookupEmployeeNo(ctx, employeeNo)
	if err != nil {
		slog.Warn("welink employee lookup failed", append(logger.RequestAttrs(r), "error", err)...)
		writeErrorCode(w, http.StatusBadGateway, "welink_employee_lookup_failed", err.Error())
		return
	}
	if err := welink.UpsertBinding(ctx, h.DB, userID, welinkUserID, "employee_no", time.Now()); err != nil {
		slog.Warn("welink binding save failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to save the WeLink binding")
		return
	}
	resp, err := h.welinkBindingResponse(ctx, userID)
	if err != nil {
		slog.Warn("welink binding response failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load the WeLink binding")
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

// UnbindWelink clears the caller's WeLink binding.
func (h *Handler) UnbindWelink(w http.ResponseWriter, r *http.Request) {
	userID := requestUserID(r)
	if userID == "" {
		writeError(w, http.StatusUnauthorized, "sign in required")
		return
	}
	if err := welink.UnbindUser(r.Context(), h.DB, userID, time.Now()); err != nil {
		slog.Warn("welink unbind failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to unbind WeLink")
		return
	}
	resp, err := h.welinkBindingResponse(r.Context(), userID)
	if err != nil {
		slog.Warn("welink binding response failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load the WeLink binding")
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

// LightappBindRequest is POST /api/welink/bind/lightapp: the login-free auth
// code captured inside the WeLink client by the entry page, paired with the
// state issued by BeginWelinkBinding for the member who opened the dialog.
type LightappBindRequest struct {
	State string `json:"state"`
	Code  string `json:"code"`
}

// BindWelinkLightapp binds the scanning member without any SSO login wall:
// the entry page inside the WeLink client captures HWH5.getAuthCode and posts
// it here with the state. Reuses the state machine and the same code exchange
// as the OAuth callback; the binding source is recorded as "lightapp".
func (h *Handler) BindWelinkLightapp(w http.ResponseWriter, r *http.Request) {
	if h.WelinkState == nil {
		writeErrorCode(w, http.StatusServiceUnavailable, "welink_secret_key_missing", "MULTICA_WELINK_SECRET_KEY is not configured on the server")
		return
	}
	var req LightappBindRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return
	}
	state := strings.TrimSpace(req.State)
	code := strings.TrimSpace(req.Code)
	if state == "" || code == "" {
		writeError(w, http.StatusBadRequest, "state and code are required")
		return
	}
	upstream, err := h.welinkRealClient()
	if err != nil {
		writeErrorCode(w, http.StatusServiceUnavailable, "welink_not_configured", err.Error())
		return
	}
	binding, err := h.WelinkState.Callback(r.Context(), state, code, func(ctx context.Context, authCode string) (string, error) {
		// Login-free (JSAPI) codes exchange through /api/auth/v1/tickets;
		// the OAuth backendlogin token endpoint rejects them with 60007.
		return upstream.ExchangeLightappCode(ctx, authCode)
	})
	if err != nil {
		slog.Warn("welink lightapp bind failed", append(logger.RequestAttrs(r), "error", err)...)
		writeErrorCode(w, http.StatusBadRequest, "welink_bind_failed", err.Error())
		return
	}
	if err := welink.UpsertBinding(r.Context(), h.DB, binding.UserID, binding.WelinkUserID, "lightapp", binding.BoundAt); err != nil {
		slog.Warn("welink binding save failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to save the WeLink binding")
		return
	}
	resp, err := h.welinkBindingResponse(r.Context(), binding.UserID)
	if err != nil {
		slog.Warn("welink binding response failed", append(logger.RequestAttrs(r), "error", err)...)
		writeError(w, http.StatusInternalServerError, "failed to load the WeLink binding")
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

// welinkEntryCSP widens the global CSP for the login-free entry page only:
// the page loads the WeLink JSAPI from its own host, and its script lives on
// our origin (no 'unsafe-inline'), so script-src gains exactly the SDK host.
const welinkEntryCSP = "default-src 'self'; " +
	"script-src 'self' https://open.welink.huaweicloud.com; " +
	"style-src 'self' 'unsafe-inline'; " +
	"img-src 'self' https: data:; " +
	"connect-src 'self' wss:; " +
	"frame-ancestors 'none'; " +
	"object-src 'none'; " +
	"base-uri 'self'; " +
	"form-action 'self'"

// WelinkEntryPage serves the login-free entry page (GET /api/welink/entry),
// rendered inside the WeLink client webview after a scan: it loads the WeLink
// JSAPI from a same-origin script (the global CSP blocks inline scripts and
// third-party hosts), captures HWH5.getAuthCode and posts it to
// /api/welink/bind/lightapp with the state from the query string. No multica
// session is required; the signed state identifies the member who started the
// dialog.
func (h *Handler) WelinkEntryPage(w http.ResponseWriter, r *http.Request) {
	appID := ""
	if h.WelinkBox != nil {
		inst, err := welink.LoadInstallation(r.Context(), h.DB, h.WelinkBox)
		if err == nil && inst != nil {
			appID = inst.AppID
		}
	}
	w.Header().Set("Content-Security-Policy", welinkEntryCSP)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write([]byte(welinkEntryPageHTML(appID)))
}

// WelinkEntryScript serves the entry page's JavaScript from our own origin so
// the page CSP can stay free of 'unsafe-inline'.
func (h *Handler) WelinkEntryScript(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/javascript; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = w.Write([]byte(welinkEntryScript))
}

// welinkEntryScript is the entry page logic, kept out of the HTML so the CSP
// stays inline-free. The page opens on a confirm card ("授权 Vertex Multica");
// only after the member confirms does it load the WeLink JSAPI dynamically,
// race getAuthCode against a timeout (a plain browser has no native bridge and
// the promise may never settle), and post the code with the signed state.
const welinkEntryScript = `(function () {
  var params = new URLSearchParams(location.search);
  var state = params.get("state") || "";
  var body = document.body;
  var appId = body.getAttribute("data-app-id") || "";
  var sdkUrl = body.getAttribute("data-sdk") || "";
  var bindEndpoint = body.getAttribute("data-bind-endpoint") || "/api/welink/bind/lightapp";
  var views = {
    confirm: document.getElementById("view-confirm"),
    progress: document.getElementById("view-progress"),
    success: document.getElementById("view-success"),
    error: document.getElementById("view-error")
  };
  var errorStatusEl = document.getElementById("error-status");
  var errorDetailEl = document.getElementById("error-detail");
  function show(name) {
    Object.keys(views).forEach(function (key) {
      if (views[key]) views[key].className = "card" + (key === name ? "" : " hidden");
    });
  }
  function fail(status, detail) {
    errorStatusEl.textContent = status;
    errorDetailEl.textContent = detail || "";
    show("error");
  }
  function succeed() { show("success"); }

  if (!state) {
    fail("缺少绑定状态", "请返回 Vertex Multica 应用页重新获取二维码。");
    return;
  }
  if (!appId) {
    fail("WeLink 应用未配置", "请联系平台管理员在 Vertex Multica 设置 › 集成 › WeLink 通知中保存凭据。");
    return;
  }
  if (!window.fetch || !window.Promise) {
    fail("当前 WeLink 版本过低", "请在手机 WeLink 客户端内打开本页面。");
    return;
  }

  var sdkPromise = null;
  function loadSdk() {
    if (window.HWH5 && typeof window.HWH5.getAuthCode === "function") {
      return Promise.resolve();
    }
    if (sdkPromise) return sdkPromise;
    sdkPromise = new Promise(function (resolve, reject) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        reject(new Error("sdk_timeout"));
      }, 8000);
      var sdk = document.createElement("script");
      sdk.src = sdkUrl;
      sdk.async = true;
      sdk.onload = function () {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (window.HWH5 && typeof window.HWH5.getAuthCode === "function") resolve();
        else reject(new Error("sdk_unavailable"));
      };
      sdk.onerror = function () {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new Error("sdk_load_failed"));
      };
      document.head.appendChild(sdk);
    });
    return sdkPromise;
  }

  function capture() {
    show("progress");
    loadSdk().then(function () {
      var authTimeout = setTimeout(function () {
        fail("WeLink 免登超时", "当前环境没有 WeLink 客户端桥接或桥接未响应。请在手机 WeLink 客户端内打开，或在 Vertex Multica 中用工号绑定。");
      }, 6000);
      Promise.resolve(window.HWH5.getAuthCode({ clientId: appId })).then(function (res) {
        clearTimeout(authTimeout);
        var code = res && (res.code || (res.data && res.data.code));
        if (!code) {
          fail("未取到免登授权码", "请返回 Vertex Multica 应用页重试，或在 Vertex Multica 中用工号绑定。");
          return;
        }
        fetch(bindEndpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ state: state, code: code })
        }).then(function (resp) {
          return resp.json().then(function (data) { return [resp.status, data]; });
        }).then(function (pair) {
          if (pair[0] === 200 && pair[1] && pair[1].status === "bound") {
            succeed();
            return;
          }
          fail("授权失败", "请返回 Vertex Multica 应用页重新获取二维码，或在 Vertex Multica 中用工号绑定。");
        }).catch(function () {
          fail("授权请求失败", "请检查网络后重试，或返回 Vertex Multica 应用页重新获取二维码。");
        });
      }).catch(function () {
        clearTimeout(authTimeout);
        fail("免登授权失败", "请返回 Vertex Multica 应用页重试，或在 Vertex Multica 中用工号绑定。");
      });
    }).catch(function (err) {
      var reason = String((err && err.message) || err);
      if (reason === "sdk_load_failed") {
        fail("WeLink JSAPI 加载失败", "请检查网络后重试，或在 Vertex Multica 中用工号绑定。");
      } else {
        fail("当前环境不支持 WeLink 免登", "请在手机 WeLink 客户端内扫码打开本页面，或在 Vertex Multica 中用工号绑定。");
      }
    });
  }

  var confirmBtn = document.getElementById("confirm");
  if (confirmBtn) confirmBtn.addEventListener("click", function () {
    confirmBtn.disabled = true;
    capture();
  });
  var retryBtn = document.getElementById("retry");
  if (retryBtn) retryBtn.addEventListener("click", function () {
    retryBtn.disabled = true;
    capture();
  });
})();`

// welinkEntryPageHTML builds the standalone entry page shown inside the WeLink
// webview after a scan: a confirm card ("授权 Vertex Multica") first, then the
// processing state, a productized success page, or an error card with retry.
// It is intentionally vanilla: it runs without the multica bundle, and the app
// id is the only server-side value it embeds (the secret never is). The page
// logic lives in /api/welink/entry.js so the CSP stays inline-free.
func welinkEntryPageHTML(appID string) string {
	appIDJSON, err := json.Marshal(appID)
	if err != nil {
		appIDJSON = []byte(`""`)
	}
	sdkJSON, _ := json.Marshal(welinkJSAPIScript)
	return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"/>
<title>授权 Vertex Multica</title>
<style>
*{box-sizing:border-box}
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;background:#f5f6f7;color:#1f2328;display:flex;min-height:100vh;align-items:center;justify-content:center;padding:24px 16px}
main{width:100%;max-width:400px}
.card{background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:28px 24px;text-align:center}
.hidden{display:none}
.brand{display:inline-flex;align-items:center;gap:8px;margin-bottom:20px}
.logo{display:inline-flex;width:28px;height:28px;border-radius:7px;background:#1f2328;color:#fff;font-size:15px;font-weight:700;align-items:center;justify-content:center}
.brand-name{font-size:13px;font-weight:600;letter-spacing:.01em;color:#1f2328}
h1{font-size:19px;font-weight:600;margin:0 0 8px;line-height:1.4}
.desc{font-size:14px;color:#57606a;margin:0;line-height:1.65}
.scopes{list-style:none;margin:18px 0 0;padding:14px 16px;background:#f6f8fa;border-radius:8px;text-align:left}
.scopes li{font-size:13px;color:#57606a;line-height:1.7;padding-left:14px;position:relative}
.scopes li::before{content:"";position:absolute;left:0;top:.72em;width:4px;height:4px;border-radius:50%;background:#8c959f}
.btn{display:block;width:100%;margin-top:20px;padding:11px 16px;font-size:15px;font-weight:600;border-radius:8px;border:1px solid #d0d7de;background:#fff;color:#1f2328;cursor:pointer}
.btn.primary{background:#1f2328;border-color:#1f2328;color:#fff}
.btn:disabled{opacity:.6}
.hint{font-size:12px;color:#8b949e;margin:14px 0 0;line-height:1.6}
.state{font-size:15px;font-weight:600;margin:12px 0 0;line-height:1.6}
.detail{font-size:12px;color:#8b949e;margin:8px 0 0;line-height:1.6;word-break:break-word}
.ok{color:#1a7f37}.err{color:#cf222e}.wait{color:#57606a}
.check,.mark{display:inline-flex;width:44px;height:44px;border-radius:50%;align-items:center;justify-content:center;font-size:22px;font-weight:700;margin-bottom:14px}
.check{background:#dafbe1;color:#1a7f37}
.mark{background:#ffebe9;color:#cf222e}
.spinner{display:inline-block;width:26px;height:26px;border:2px solid #d0d7de;border-top-color:#1f2328;border-radius:50%;animation:spin .8s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
</style>
</head>
<body data-app-id=` + string(appIDJSON) + ` data-sdk=` + string(sdkJSON) + ` data-bind-endpoint="/api/welink/bind/lightapp">
<main>
<section id="view-confirm" class="card">
  <div class="brand"><span class="logo" aria-hidden="true">V</span><span class="brand-name">Vertex Multica</span></div>
  <h1>授权 Vertex Multica</h1>
  <p class="desc">绑定你的 WeLink 账号，接收任务阻塞与运维告警通知。</p>
  <ul class="scopes">
    <li>读取你的 WeLink 身份，用于消息推送</li>
    <li>仅用于通知投递，不会访问其他 WeLink 数据</li>
  </ul>
  <button id="confirm" class="btn primary" type="button">确认授权</button>
  <p class="hint">请在 WeLink 客户端内完成授权</p>
</section>
<section id="view-progress" class="card hidden">
  <span class="spinner" aria-hidden="true"></span>
  <p class="state wait">正在获取 WeLink 身份…</p>
  <p class="detail">Authorization in progress…</p>
</section>
<section id="view-success" class="card hidden">
  <span class="check" aria-hidden="true">✓</span>
  <h1>授权成功</h1>
  <p class="state ok">已成功授权 Vertex Multica</p>
  <p class="desc">你的 WeLink 账号已绑定，现在可以接收来自 Vertex Multica 的任务与告警通知。</p>
  <p class="hint">可以关闭本页面，返回 Vertex Multica 继续操作。</p>
</section>
<section id="view-error" class="card hidden">
  <span class="mark" aria-hidden="true">!</span>
  <h1>授权未完成</h1>
  <p id="error-status" class="state err"></p>
  <p id="error-detail" class="detail"></p>
  <button id="retry" class="btn" type="button">重新授权</button>
</section>
</main>
<script src="/api/welink/entry.js"></script>
</body>
</html>`
}

// welinkPersonalConnection presents the member's global WeLink binding as a
// Connected Apps personal account for the current workspace.
func (h *Handler) welinkPersonalConnection(ctx context.Context, userID string) (AppConnectionResponse, bool) {
	if h.ConnectedApps == nil || !h.ConnectedApps.IsWeLinkApp(welinkapp.Slug) {
		return AppConnectionResponse{}, false
	}
	binding, err := welink.LoadBinding(ctx, h.DB, userID)
	if err != nil {
		return AppConnectionResponse{}, false
	}
	return connectionFromWelink(binding)
}

// connectionFromWelink presents the member's global WeLink identity binding as
// a personal Connected Apps account. The binding is user-scoped, so the same
// account is already connected in every workspace without another scan.
func connectionFromWelink(binding *welink.UserBinding) (AppConnectionResponse, bool) {
	if binding == nil {
		return AppConnectionResponse{}, false
	}
	status := ""
	switch welinkapp.BindingStateOf(binding) {
	case welinkapp.BindingBound:
		status = "active"
	case welinkapp.BindingNeedsFollow:
		status = "expired"
	default:
		return AppConnectionResponse{}, false
	}
	connectedAt := ""
	if binding.BoundAt != nil {
		connectedAt = binding.BoundAt.UTC().Format(time.RFC3339)
	}
	return AppConnectionResponse{
		ID:          binding.ID,
		ToolkitSlug: welinkapp.Slug,
		Status:      status,
		ConnectedAt: connectedAt,
		Metadata: &AppConnectionMetadata{
			Brand:    welinkapp.Slug,
			AuthMode: binding.Source,
		},
	}, true
}
