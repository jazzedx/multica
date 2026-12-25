package handler

import "github.com/multica-ai/multica/server/internal/connectedapps"

// nativeAppSlugs lists the apps this server connects without the app backend.
// Which ones exist depends on the server's configuration, such as the apps
// secret key.
func nativeAppSlugs(apps *connectedapps.Service) []string {
	slugs := []string{}
	for _, app := range apps.CLIApps() {
		slugs = append(slugs, app.Slug)
	}
	for _, app := range apps.NativeApps() {
		slugs = append(slugs, app.Slug)
	}
	return slugs
}
