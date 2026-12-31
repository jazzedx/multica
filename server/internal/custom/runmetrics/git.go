package runmetrics

import (
	"fmt"
	"net/url"
	"strings"
)

// A missing write token only blocks operations that require that member's
// identity. The actual checkout and push authorization remain independent.
func CodeHostWarning(instances []string) string {
	var hosts []string
	for _, instance := range instances {
		u, err := url.Parse(strings.TrimSpace(instance))
		if err == nil && (u.Scheme == "https" || u.Scheme == "http") && u.Host != "" {
			hosts = append(hosts, u.Scheme+"://"+u.Host)
		} else if strings.TrimSpace(instance) != "" {
			hosts = append(hosts, "the configured code host")
		}
	}
	if len(hosts) == 0 {
		return ""
	}
	return fmt.Sprintf("[Code host token missing]\nThe requesting member has no personal write token bound for %s. For read-only work, continue with authorized sources. A missing push permission alone does not block reading, analysis or review. If required read access is denied, report the affected repository and ask the member or repository administrator to check read access.\nDo not commit, push, open a pull request or merge one. Never substitute machine credentials, another account's token or passwords in URLs. If the task requires a write, ask the member to bind a personal token under Settings → Connected accounts. Report any existing work so it can be recovered.\n\n", strings.Join(hosts, ", "))
}
