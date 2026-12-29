package gitlabtask

import (
	"encoding/json"
	"net/url"
	"strconv"
	"strings"
)

// Scope contains only the repository paths that must remain registered on the
// same connection through dispatch. Never use a cached id as authorization.
type Scope struct {
	Source, Target string
}

func (s Scope) Allowed(has func(string) bool) bool {
	return s.Source != "" && has(s.Source) && (s.Target == "" || has(s.Target))
}

func number(s string) bool {
	n, err := strconv.Atoi(s)
	return err == nil && n > 0 && strconv.Itoa(n) == s
}

func byID(id string, get Lookup) string {
	if !number(id) {
		return ""
	}
	data, ok := get("projects/" + id)
	var project struct {
		ID   int    `json:"id"`
		Path string `json:"path_with_namespace"`
	}
	if !ok || json.Unmarshal(data, &project) != nil || strconv.Itoa(project.ID) != id || !strings.Contains(project.Path, "/") {
		return ""
	}
	return project.Path
}

// Resolve is called only after endpoint validation and the live task check.
// Numeric reads are restricted to project details, MR and repository reads.
// The only new numeric write is creation of an MR. Resolve before sending it;
// never replay a write on a path error.
func Resolve(method, path string, segments []string, body json.RawMessage, has func(string) bool, get Lookup) (string, Scope, bool) {
	deny := func() (string, Scope, bool) { return "", Scope{}, false }
	if len(segments) < 2 || segments[0] != "projects" {
		return deny()
	}
	ref := segments[1]
	create := method == "POST" && len(segments) == 3 && segments[2] == "merge_requests"
	numeric := number(ref)
	if numeric && !create && (method != "GET" || (len(segments) > 2 && segments[2] != "merge_requests" && segments[2] != "repository")) {
		return deny()
	}
	scope := Scope{Source: ref}
	if numeric {
		scope.Source = byID(ref, get)
	}
	if !strings.Contains(scope.Source, "/") || !has(scope.Source) {
		return deny()
	}
	if create {
		target, ok := targetID(path, body)
		if !ok {
			return deny()
		}
		if target != "" {
			scope.Target = byID(target, get)
			if scope.Target == "" || !has(scope.Target) {
				return deny()
			}
		}
	}
	if !numeric && (method == "GET" || create) {
		if id, ok := Find(ref, get); ok {
			_, tail, _ := strings.Cut(strings.TrimPrefix(path, "/"), "/")
			suffix := ""
			if i := strings.IndexAny(tail, "/?"); i >= 0 {
				suffix = tail[i:]
			}
			path = "projects/" + strconv.Itoa(id) + suffix
		}
	}
	return path, scope, true
}

// Accept one canonical target from the query or JSON. Reject conflicting
// representations rather than relying on GitLab's parameter precedence.
func targetID(path string, body json.RawMessage) (string, bool) {
	_, query, _ := strings.Cut(path, "?")
	values, err := url.ParseQuery(query)
	if err != nil {
		return "", false
	}
	var id string
	for k, v := range values {
		if strings.HasPrefix(strings.ToLower(k), "target_project_id") {
			if k != "target_project_id" || len(v) != 1 || !number(v[0]) {
				return "", false
			}
			id = v[0]
		}
	}
	if len(body) == 0 {
		return id, true
	}
	dec := json.NewDecoder(strings.NewReader(string(body)))
	tok, err := dec.Token()
	if err != nil || tok != json.Delim('{') {
		return "", false
	}
	for dec.More() {
		key, err := dec.Token()
		var v json.RawMessage
		if err != nil || dec.Decode(&v) != nil {
			return "", false
		}
		k := key.(string)
		if !strings.HasPrefix(strings.ToLower(k), "target_project_id") {
			continue
		}
		if k != "target_project_id" || id != "" {
			return "", false
		}
		if v[0] == '"' {
			if json.Unmarshal(v, &id) != nil {
				return "", false
			}
		} else {
			id = string(v)
		}
		if !number(id) {
			return "", false
		}
	}
	return id, true
}
