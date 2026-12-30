package welink

import (
	"errors"
	"net/url"
	"strings"
)

// Group is a named set of workspace members a policy delivers to. A group
// with a WebhookURL is a WeLink group robot: its notifications go to that
// group assistant webhook instead of (or in addition to) its members.
type Group struct {
	ID         string   `json:"id"`
	Name       string   `json:"name"`
	MemberIDs  []string `json:"member_ids"`
	WebhookURL string   `json:"webhook_url,omitempty"`
}

// Recipient is one delivery target expanded from the selected groups: a
// workspace member (kind dm, id user id) or a group robot (kind group, id
// group id).
type Recipient struct {
	Kind string
	ID   string
}

// ParseWebhookURL validates a WeLink group-assistant webhook URL and returns
// its token. The token is what the webhook send endpoint authenticates with;
// the URL itself is kept so the settings page can show and edit it.
func ParseWebhookURL(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", errors.New("webhook url is required")
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme != "https" || parsed.Host == "" {
		return "", errors.New("webhook url must be a valid https url")
	}
	host := strings.ToLower(parsed.Hostname())
	if host != "welink.huaweicloud.com" && !strings.HasSuffix(host, ".welink.huaweicloud.com") {
		return "", errors.New("webhook url must be a WeLink group assistant url")
	}
	token := strings.TrimSpace(parsed.Query().Get("token"))
	if token == "" {
		return "", errors.New("webhook url is missing the token parameter")
	}
	return token, nil
}

// ExpandGroupMembers returns the members of the selected groups, in group
// order and de-duplicated. Unknown group ids contribute nothing.
func ExpandGroupMembers(groups []Group, groupIDs []string) []string {
	byID := make(map[string]Group, len(groups))
	for _, group := range groups {
		byID[group.ID] = group
	}
	seen := make(map[string]bool)
	members := make([]string, 0)
	for _, groupID := range groupIDs {
		group, ok := byID[strings.TrimSpace(groupID)]
		if !ok {
			continue
		}
		for _, memberID := range group.MemberIDs {
			memberID = strings.TrimSpace(memberID)
			if memberID == "" || seen[memberID] {
				continue
			}
			seen[memberID] = true
			members = append(members, memberID)
		}
	}
	return members
}

// ExpandGroupRecipients returns the delivery targets of the selected groups,
// in group order and de-duplicated: each group with a webhook contributes its
// group robot, and its members contribute dm recipients. Unknown group ids
// contribute nothing.
func ExpandGroupRecipients(groups []Group, groupIDs []string) []Recipient {
	byID := make(map[string]Group, len(groups))
	for _, group := range groups {
		byID[group.ID] = group
	}
	seen := make(map[Recipient]bool)
	recipients := make([]Recipient, 0)
	add := func(kind, id string) {
		id = strings.TrimSpace(id)
		if id == "" {
			return
		}
		recipient := Recipient{Kind: kind, ID: id}
		if seen[recipient] {
			return
		}
		seen[recipient] = true
		recipients = append(recipients, recipient)
	}
	for _, groupID := range groupIDs {
		group, ok := byID[strings.TrimSpace(groupID)]
		if !ok {
			continue
		}
		if strings.TrimSpace(group.WebhookURL) != "" {
			add(RecipientKindGroup, group.ID)
		}
		for _, memberID := range group.MemberIDs {
			add(RecipientKindDM, memberID)
		}
	}
	return recipients
}

// MoveMembers enforces the one-group-per-member rule: every listed member is
// removed from any other group and becomes a member of the target group. A
// conflicting save moves the member instead of rejecting the change.
func MoveMembers(groups []Group, targetID string, memberIDs []string) []Group {
	claimed := make(map[string]bool, len(memberIDs))
	ordered := make([]string, 0, len(memberIDs))
	for _, memberID := range memberIDs {
		memberID = strings.TrimSpace(memberID)
		if memberID == "" || claimed[memberID] {
			continue
		}
		claimed[memberID] = true
		ordered = append(ordered, memberID)
	}
	out := make([]Group, 0, len(groups))
	found := false
	for _, group := range groups {
		if group.ID == targetID {
			found = true
			group.MemberIDs = ordered
			out = append(out, group)
			continue
		}
		kept := make([]string, 0, len(group.MemberIDs))
		for _, memberID := range group.MemberIDs {
			if !claimed[strings.TrimSpace(memberID)] {
				kept = append(kept, memberID)
			}
		}
		group.MemberIDs = kept
		out = append(out, group)
	}
	if !found {
		out = append(out, Group{ID: targetID, MemberIDs: ordered})
	}
	return out
}
