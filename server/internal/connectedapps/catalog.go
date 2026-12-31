// Package connectedapps owns how agents use external apps (MUL-8516): which
// account a run acts as and what each tool call is allowed to do.
//
// Agents never see a provider credential. A run reaches its apps through the
// Multica MCP gateway, which resolves the account, classifies the tool, applies
// the workspace and personal rules, and only then executes through the
// provider.
package connectedapps

import "strings"

// Account scopes an agent app can act through.
const (
	ScopeTeam     = "team"
	ScopePersonal = "personal"
)

// Agent permission levels for one app.
const (
	LevelRead          = "read"
	LevelConfirmWrites = "confirm_writes"
	LevelWrite         = "write"
)

// Workspace catalog modes.
const (
	CatalogAll     = "all"
	CatalogCurated = "curated"
	CatalogCustom  = "custom"
)

// CuratedApp is an app Multica has tested end to end. Curated apps carry a
// badge in the catalog, a recommended account type, and hand-checked tool
// classes; every other app works through automatic classification.
type CuratedApp struct {
	Slug string
	// Name is how people see the app in inbox items and notes.
	Name string
	// Scope is the recommended account type: team, personal, or "" for either.
	Scope string
	// Overrides pins the class of specific tools, keyed by upper-case tool slug.
	Overrides map[string]string
}

var curatedApps = []CuratedApp{
	{Slug: "gmail", Name: "Gmail", Scope: ScopePersonal},
	{Slug: "googlecalendar", Name: "Google Calendar", Scope: ScopePersonal, Overrides: map[string]string{
		"GOOGLECALENDAR_CREATE_EVENT":    ClassSend,
		"GOOGLECALENDAR_UPDATE_EVENT":    ClassSend,
		"GOOGLECALENDAR_PATCH_EVENT":     ClassSend,
		"GOOGLECALENDAR_QUICK_ADD":       ClassSend,
		"GOOGLECALENDAR_FIND_FREE_SLOTS": ClassRead,
	}},
	{Slug: "outlook", Name: "Outlook", Scope: ScopePersonal},
	{Slug: "slack", Name: "Slack", Scope: ScopePersonal},
	{Slug: "notion", Name: "Notion"},
	{Slug: "googledrive", Name: "Google Drive"},
	{Slug: "googledocs", Name: "Google Docs"},
	{Slug: "googlesheets", Name: "Google Sheets"},
	{Slug: "ones", Name: "Ones", Scope: ScopePersonal},
	{Slug: "confluence", Name: "Confluence"},
	{Slug: "sonarqube", Name: "SonarQube", Scope: ScopePersonal},
	{Slug: "devops", Name: "DevOps", Scope: ScopePersonal},
	{Slug: "rbt", Name: "RBT", Scope: ScopePersonal},
	{Slug: "nexus", Name: "Nexus", Scope: ScopePersonal},
	{Slug: "linear", Name: "Linear"},
	{Slug: "dingtalk", Name: "DingTalk", Scope: ScopePersonal},
	{Slug: "asana", Name: "Asana"},
	{Slug: "figma", Name: "Figma"},
	{Slug: "mobbin", Name: "Mobbin", Scope: ScopePersonal},
	{Slug: "mastergo", Name: "MasterGo", Scope: ScopeTeam, Overrides: map[string]string{
		"MCP__GETDESIGNSECTIONS": ClassRead,
		"MCP__GETPAGELAYERS":     ClassRead,
		"MCP__GETDESIGNSVGS":     ClassRead,
		"MCP__GETDESIGNTEXTS":    ClassRead,
		"MCP__APPLYDESIGN":       ClassRead,
		"MCP__GETDSL":            ClassRead,
		"MCP__GETD2C":            ClassRead,
		"MCP__GETCOMPONENTLINK":  ClassRead,
		"MCP__GETMETA":           ClassRead,
		"MCP__EXTRACTSVG":        ClassRead,
		"MCP__GETEXPORTLIST":     ClassRead,
		"MCP__GETEXPORTASSETS":   ClassRead,
		"MCP__RENDERLAYERS":      ClassRead,
		"MCP__GETVERSION":        ClassRead,
	}},
	{Slug: "feishu", Name: "Feishu / Lark", Scope: ScopePersonal},
	{Slug: "welink", Name: "WeLink", Scope: ScopePersonal, Overrides: map[string]string{
		"WELINK_SEND_NOTIFICATION": ClassSend,
		"WELINK_GET_DELIVERY":      ClassRead,
	}},
	{Slug: "sentry", Name: "Sentry", Scope: ScopeTeam},
	{Slug: "posthog", Name: "PostHog", Scope: ScopeTeam},
	{Slug: "hubspot", Name: "HubSpot", Scope: ScopeTeam},
	{Slug: "zendesk", Name: "Zendesk", Scope: ScopeTeam},
	{Slug: "intercom", Name: "Intercom", Scope: ScopeTeam},
	{Slug: "stripe", Name: "Stripe", Scope: ScopeTeam},
	{Slug: "airtable", Name: "Airtable", Scope: ScopeTeam},
}

var curatedBySlug = func() map[string]CuratedApp {
	m := make(map[string]CuratedApp, len(curatedApps))
	for _, app := range curatedApps {
		m[app.Slug] = app
	}
	return m
}()

// Curated returns the curated entry for slug.
func Curated(slug string) (CuratedApp, bool) {
	app, ok := curatedBySlug[NormalizeSlug(slug)]
	return app, ok
}

// CuratedSlugs returns the curated apps in catalog order.
func CuratedSlugs() []string {
	out := make([]string, 0, len(curatedApps))
	for _, app := range curatedApps {
		out = append(out, app.Slug)
	}
	return out
}

// NormalizeSlug lowercases and trims a toolkit slug.
func NormalizeSlug(slug string) string {
	return strings.ToLower(strings.TrimSpace(slug))
}

// ValidScope reports whether scope is an account scope.
func ValidScope(scope string) bool {
	return scope == ScopeTeam || scope == ScopePersonal
}

// DefaultLevel lets newly attached apps run directly for every agent.
func DefaultLevel(_ string) string {
	return LevelWrite
}

// DefaultLevelFor is DefaultLevel with the app's own default. WeLink starts
// read-only: sending is an explicit grant (VTX-577).
func DefaultLevelFor(slug, permissionMode string) string {
	if NormalizeSlug(slug) == "welink" {
		return LevelRead
	}
	return DefaultLevel(permissionMode)
}

// ValidLevel reports whether level is an agent permission level.
func ValidLevel(level string) bool {
	return level == LevelRead || level == LevelConfirmWrites || level == LevelWrite
}
