package main

// personalCopy names a colleague's personal copy of a shared agent. Such a copy
// is not in the member's agent list, so this is asked only after that list has
// no answer. Servers without the endpoint leave the id as it is.
func (l actorDisplayLookup) personalCopy(id string) string {
	if l.state == nil {
		return ""
	}
	if !l.state.personalCopiesLoaded {
		l.state.personalCopiesLoaded = true
		l.state.personalCopies = map[string]string{}
		if l.client == nil || l.client.WorkspaceID == "" {
			return ""
		}
		var copies []map[string]any
		if err := l.client.GetJSON(l.ctx, "/api/agents/personal-copies", &copies); err == nil {
			for _, c := range copies {
				if copyID := strVal(c, "id"); copyID != "" {
					l.state.personalCopies[copyID] = strVal(c, "name")
				}
			}
		}
	}
	return l.state.personalCopies[id]
}
