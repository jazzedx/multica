package welink

import "strings"

// Group is a named set of workspace members a policy delivers to.
type Group struct {
	ID        string   `json:"id"`
	Name      string   `json:"name"`
	MemberIDs []string `json:"member_ids"`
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
