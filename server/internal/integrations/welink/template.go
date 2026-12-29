package welink

import (
	"regexp"
	"strings"
)

// templateToken matches a {变量} placeholder in the event template copy.
var templateToken = regexp.MustCompile(`\{([^{}]+)\}`)

// RenderTemplate fills the event's notification template from Fields. It is
// generic: the template and the variables are declared with the event in the
// catalog, never in this function.
//
// {事件名} and {场景} fall back to the catalog's own label and scene; every
// other variable comes from fields (the workspace name is injected by Enqueue
// as {工作区}).
func RenderTemplate(def EventDefinition, fields map[string]string) Message {
	vars := make(map[string]string, len(fields)+2)
	for k, v := range fields {
		vars[k] = v
	}
	if _, ok := vars["事件名"]; !ok {
		vars["事件名"] = def.Label
	}
	if _, ok := vars["场景"]; !ok && def.Scene != "" {
		vars["场景"] = def.Scene
	}
	renderSegment := func(segment string) (string, bool) {
		missing := false
		out := templateToken.ReplaceAllStringFunc(segment, func(match string) string {
			key := match[1 : len(match)-1]
			value, ok := vars[key]
			if !ok || strings.TrimSpace(value) == "" {
				missing = true
				return ""
			}
			return value
		})
		out = strings.TrimSpace(out)
		if missing {
			return "", false
		}
		return out, out != ""
	}
	render := func(line string) (string, bool) {
		// A " · " separated segment that references an empty variable is
		// dropped entirely, so an absent task number leaves no stray
		// separator behind.
		segments := strings.Split(line, " · ")
		kept := make([]string, 0, len(segments))
		for _, segment := range segments {
			if rendered, ok := renderSegment(segment); ok {
				kept = append(kept, rendered)
			}
		}
		out := strings.TrimSpace(strings.Join(kept, " · "))
		// A line left with only a label and punctuation ("详细请访问:") is
		// dropped.
		if strings.Trim(out, " ·:-：") == "" {
			return "", false
		}
		return out, true
	}

	msg := Message{}
	msg.Title, _ = render(def.Template.Title)
	lines := make([]string, 0, len(def.Template.Body))
	for _, line := range def.Template.Body {
		if rendered, ok := render(line); ok {
			lines = append(lines, rendered)
		}
	}
	msg.Content = strings.Join(lines, "\n")
	return msg
}
