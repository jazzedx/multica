package rundelivery

// A change delivery can opt into independent verification. A release record
// references an existing approval and cannot start a deployment or grant access.
type changeSet struct {
	Track    string `json:"track"`
	Version  string `json:"version"`
	SelfTest string `json:"self_test"`
}

func (c *changeSet) valid() bool {
	return c == nil || ((c.Track == "fix" || c.Track == "project") && required(&c.Version, 140) && required(&c.SelfTest, 2000))
}

type verification struct {
	Stage         string `json:"stage"`
	Version       string `json:"version"`
	Decision      string `json:"decision"`
	Reason        string `json:"reason"`
	CodeCheck     string `json:"code_check,omitempty"`
	AllowedCase   string `json:"allowed_case,omitempty"`
	DeniedCase    string `json:"denied_case,omitempty"`
	Authorization string `json:"authorization,omitempty"`
	Rollback      string `json:"rollback,omitempty"`
}
type verified struct {
	verification
	metadata
}

func required(text *string, max int) bool { return clean(text, max) && *text != "" }

func (v *verification) valid() bool {
	if !required(&v.Version, 140) || !required(&v.Reason, 2000) || v.Decision != "passed" && v.Decision != "returned" {
		return false
	}
	for _, s := range []*string{&v.CodeCheck, &v.AllowedCase, &v.DeniedCase, &v.Authorization, &v.Rollback} {
		if !clean(s, 1000) {
			return false
		}
	}
	technical := v.CodeCheck != "" || v.AllowedCase != "" || v.DeniedCase != ""
	release := v.Authorization != "" || v.Rollback != ""
	switch v.Stage {
	case "technical":
		return !release && (v.Decision == "returned" || v.CodeCheck != "" && v.AllowedCase != "" && v.DeniedCase != "")
	case "release":
		return !technical && (v.Decision == "returned" || v.Authorization != "" && v.Rollback != "")
	case "online":
		return !technical && !release
	}
	return false
}

func (v state) pendingCheck() string {
	if !v.received() || v.Delivery.Change == nil {
		return ""
	}
	for _, stage := range []string{"technical", "release", "online"} {
		entry, ok := v.Checks[stage]
		if !ok {
			return stage
		}
		if entry.Decision != "passed" || entry.Version != v.Delivery.Change.Version {
			return "returned"
		}
	}
	return ""
}

func (v state) checkAllowed(who actor) bool {
	if !who.authorized || who.kind != "member" || !v.independent(who.id) || v.reviewed || v.ScopeChanged {
		return false
	}
	switch v.pendingCheck() {
	case "technical":
		return true
	case "release", "online":
		return who.manager
	}
	return false
}

// Once a requirement takes the change path, another run cannot discard its
// checks by submitting a plain answer or by reverting an escalation.
func (v state) currentRun(m *material) bool {
	if v.obsolete {
		return false
	}
	if m == nil {
		return v.Delivery != nil
	}
	if v.requiredTrack == "" {
		return true
	}
	return m.Change != nil && (v.requiredTrack != "project" || m.Change.Track == "project")
}
