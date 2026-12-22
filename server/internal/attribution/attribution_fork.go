package attribution

import "github.com/jackc/pgx/v5/pgtype"

// SystemEvent builds attribution for a run the platform starts by itself on an
// issue, for a person who neither acted now nor created the issue: the person
// the squad's last leader run was for, or the owner of the assigned copy. It is
// a delegation, never HumanAction, so it unlocks nothing that needs the
// person's own action.
func SystemEvent(person, issueID pgtype.UUID) Result {
	if !person.Valid {
		return Unattributed(EvidenceIssueAssignment, issueID)
	}
	return finalizeAttribution(Result{UserID: person, Source: SourceDelegation, EvidenceKind: EvidenceIssueAssignment, EvidenceRefID: issueID})
}
