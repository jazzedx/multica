package issueworkflow

import "github.com/multica-ai/multica/server/internal/issuestatus"

// ReviewTargets follows the workflow's own forward and return paths. A
// workspace using Default without an explicit return path can resume work.
// Named workflows that omit the return path do not gain an extra transition.
func (d Definition) ReviewTargets(effective func(string) string) (approve, sendBack string) {
	step, ok := d.Step(issuestatus.InReview)
	if !ok {
		return "", ""
	}
	approve = d.nextStatus(step.StatusKey, effective)
	sendBack = step.BackStatusKey
	if sendBack == "" && d.IsDefault && d.Has(issuestatus.InProgress) {
		sendBack = issuestatus.InProgress
	}
	if approve == step.StatusKey || approve == sendBack {
		approve = ""
	}
	if sendBack == step.StatusKey {
		sendBack = ""
	}
	return approve, sendBack
}
