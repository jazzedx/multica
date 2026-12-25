package featureflags

import (
	"context"
	"os"
	"testing"

	"github.com/multica-ai/multica/server/pkg/featureflag"
)

// This deployment does not offer the hosted product's billing, the plugin
// catalog or Composio apps. They stay off only because upstream defaults
// these flags to false; this file pins that, so an upstream release that
// turns one on by default fails here instead of shipping it silently. The
// test names upstream's constants and helpers on purpose: if upstream
// renames or removes a flag (graduating the feature), this file stops
// compiling and the merge has to decide what to do about it.
func TestDeploymentKeepsHostedProductFlagsOffByDefault(t *testing.T) {
	keys := []string{BillingWorkspaceSubscriptions, PluginsV1, ComposioMCPApps}
	t.Setenv(featureflag.EnvFlagFile, "")
	for _, key := range keys {
		env := featureflag.EnvOverridePrefix + flagEnvName(key)
		// t.Setenv registers the restore; Unsetenv makes the flag truly unset.
		t.Setenv(env, "")
		os.Unsetenv(env)
	}

	flags, err := featureflag.NewServiceFromEnv()
	if err != nil {
		t.Fatalf("NewServiceFromEnv: %v", err)
	}
	ctx := context.Background()

	helpers := map[string]func(context.Context, *featureflag.Service) bool{
		BillingWorkspaceSubscriptions: BillingWorkspaceSubscriptionsEnabled,
		PluginsV1:                     PluginsV1Enabled,
		ComposioMCPApps:               ComposioMCPAppsEnabled,
	}
	public := EvaluateFrontendPublicFlags(ctx, flags)
	for _, key := range keys {
		if helpers[key](ctx, flags) {
			t.Errorf("%s is on by default; this deployment does not offer it", key)
		}
		enabled, published := public[key]
		if !published {
			t.Errorf("%s is not published to the web app, which then falls back to its own default", key)
		}
		if enabled {
			t.Errorf("%s is published to the web app as on by default", key)
		}
	}
}

// flagEnvName mirrors the env provider's naming: upper case, separators as
// underscores.
func flagEnvName(key string) string {
	out := make([]byte, 0, len(key))
	for i := 0; i < len(key); i++ {
		c := key[i]
		switch {
		case c >= 'a' && c <= 'z':
			out = append(out, c-'a'+'A')
		case c >= 'A' && c <= 'Z', c >= '0' && c <= '9':
			out = append(out, c)
		default:
			out = append(out, '_')
		}
	}
	return string(out)
}
