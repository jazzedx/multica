// Package gitlabtask resolves registered GitLab projects for task requests.
package gitlabtask

import (
	"encoding/json"
	"net/url"
	"strconv"
	"strings"
)

// Lookup performs a credential-bound read. The result stays server-side.
type Lookup func(string) ([]byte, bool)

// Find uses the activity board's bounded search and full namespace match.
func Find(name string, get Lookup) (int, bool) {
	search := name
	if i := strings.LastIndex(search, "/"); i >= 0 {
		search = search[i+1:]
	}
	for page := 1; page <= 5; page++ {
		q := url.Values{"simple": {"true"}, "per_page": {"100"}, "search": {search}}
		if page > 1 {
			q.Set("page", strconv.Itoa(page))
		}
		data, ok := get("projects?" + q.Encode())
		if !ok {
			return 0, false
		}
		id, found, rows := ProjectIDFromList(data, name)
		if found {

			return id, true
		}
		if rows < 100 {
			break
		}
	}
	return 0, false
}

func ProjectIDFromList(data []byte, name string) (int, bool, int) {
	var rows []struct {
		ID                int    `json:"id"`
		PathWithNamespace string `json:"path_with_namespace"`
	}
	if json.Unmarshal(data, &rows) != nil {
		return 0, false, 0
	}
	folded := 0
	for _, row := range rows {
		if row.ID <= 0 {
			continue
		}
		if row.PathWithNamespace == name {
			return row.ID, true, len(rows)
		}
		if folded == 0 && strings.EqualFold(row.PathWithNamespace, name) {
			folded = row.ID
		}
	}
	if folded > 0 {
		return folded, true, len(rows)
	}
	return 0, false, len(rows)
}
