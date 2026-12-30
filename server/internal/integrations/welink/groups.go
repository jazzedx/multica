package welink

import (
	"errors"
	"fmt"
	"net/url"
	"strings"
)

// Group is a named set of workspace members a policy delivers to. A group
// with a WebhookURL is a WeLink group robot: its notifications go to that
// group assistant webhook instead of (or in addition to) its members. A group
// robot may carry the uploaded group roster and the accounts to @ in messages.
type Group struct {
	ID         string         `json:"id"`
	Name       string         `json:"name"`
	MemberIDs  []string       `json:"member_ids"`
	WebhookURL string         `json:"webhook_url,omitempty"`
	Roster     []RosterMember `json:"roster,omitempty"`
	AtAccounts []string       `json:"at_accounts,omitempty"`
}

// RosterMember is one WeLink group member parsed from an uploaded roster
// spreadsheet. Account is the WeLink account used to @ the member.
type RosterMember struct {
	Account     string `json:"account"`
	EmployeeNo  string `json:"employee_no,omitempty"`
	Name        string `json:"name,omitempty"`
	EnglishName string `json:"english_name,omitempty"`
	Nickname    string `json:"nickname,omitempty"`
	Department  string `json:"department,omitempty"`
}

const (
	// MaxRosterMembers bounds an uploaded group roster.
	MaxRosterMembers = 500
	// MaxAtAccounts is the WeLink webhook limit on atAccounts.
	MaxAtAccounts = 10
)

// NormalizeRoster trims roster fields, drops entries without an account and
// de-duplicates by account, keeping the first occurrence.
func NormalizeRoster(raw []RosterMember) []RosterMember {
	out := make([]RosterMember, 0, len(raw))
	seen := make(map[string]bool, len(raw))
	for _, member := range raw {
		member.Account = strings.TrimSpace(member.Account)
		if member.Account == "" || seen[member.Account] {
			continue
		}
		seen[member.Account] = true
		member.EmployeeNo = strings.TrimSpace(member.EmployeeNo)
		member.Name = strings.TrimSpace(member.Name)
		member.EnglishName = strings.TrimSpace(member.EnglishName)
		member.Nickname = strings.TrimSpace(member.Nickname)
		member.Department = strings.TrimSpace(member.Department)
		out = append(out, member)
	}
	return out
}

// NormalizeAtAccounts trims and de-duplicates the accounts to @ in messages.
func NormalizeAtAccounts(raw []string) []string {
	out := make([]string, 0, len(raw))
	seen := make(map[string]bool, len(raw))
	for _, account := range raw {
		account = strings.TrimSpace(account)
		if account == "" || seen[account] {
			continue
		}
		seen[account] = true
		out = append(out, account)
	}
	return out
}

// ValidateGroupRoster validates and normalizes a group robot's roster and the
// accounts to @: the roster is only valid for a webhook group, is bounded in
// size, and every mentioned account must come from the roster.
func ValidateGroupRoster(webhookURL string, rawRoster []RosterMember, rawAt []string) ([]RosterMember, []string, error) {
	roster := NormalizeRoster(rawRoster)
	at := NormalizeAtAccounts(rawAt)
	if strings.TrimSpace(webhookURL) == "" {
		if len(roster) > 0 || len(at) > 0 {
			return nil, nil, errors.New("group roster requires a webhook url")
		}
		return roster, at, nil
	}
	if len(roster) > MaxRosterMembers {
		return nil, nil, fmt.Errorf("group roster supports at most %d members", MaxRosterMembers)
	}
	if len(at) > MaxAtAccounts {
		return nil, nil, fmt.Errorf("at most %d accounts can be mentioned", MaxAtAccounts)
	}
	if len(at) > 0 {
		known := make(map[string]bool, len(roster))
		for _, member := range roster {
			known[member.Account] = true
		}
		for _, account := range at {
			if !known[account] {
				return nil, nil, errors.New("mentioned account is not in the group roster")
			}
		}
	}
	return roster, at, nil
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
