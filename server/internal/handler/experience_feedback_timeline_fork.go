package handler

import (
	"github.com/jackc/pgx/v5/pgtype"

	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// Values of handler_source in experience_feedback_event.payload: whether the
// recorded handler was chosen by the actor or taken from the linked task.
const (
	feedbackHandlerSourceAssignment = "assignment"
	feedbackHandlerSourceTask       = "task"
)

// How the timeline describes the task on one side of an event. A hidden task
// and a deleted one share "unavailable", so that the answer never tells which
// of the two it is. The field is left out when the event recorded nothing.
const (
	feedbackEventIssueNone        = "none"
	feedbackEventIssueUnavailable = "unavailable"
	feedbackEventIssueVisible     = "visible"
)

// recordFeedbackHandlerChange adds the handler before and after an update to
// an event payload. The database rewrites the handler when the primary task
// changes, so the two rows are compared instead of trusting the request.
func recordFeedbackHandlerChange(payload map[string]any, before, after db.ExperienceFeedback, assigning bool) {
	if !assigning && before.HandlerType == after.HandlerType && before.HandlerID == after.HandlerID {
		return
	}
	source := feedbackHandlerSourceTask
	if assigning {
		source = feedbackHandlerSourceAssignment
	}
	payload["handler_source"] = source
	payload["from_handler_type"] = before.HandlerType.String
	payload["from_handler_id"] = uuidToString(before.HandlerID)
	payload["handler_type"] = after.HandlerType.String
	payload["handler_id"] = uuidToString(after.HandlerID)
}

// taskDerivedHandler reports whether the handler in this event came from the
// linked task. Events written before handler_source existed, and those the
// issue trigger writes, are classified by action: only a direct assignment
// names a handler the actor picked. Anything unknown counts as task-derived.
func (p feedbackEventPayload) taskDerivedHandler() bool {
	switch p.HandlerSource {
	case feedbackHandlerSourceAssignment:
		return false
	case "":
		return p.Action != "created" && p.Action != "set_handler" && p.Action != "accept"
	default:
		return true
	}
}

// redactFeedbackEventHandler removes the handler from an event the viewer may
// not learn it from. Outside the hub the header, the list and the filters all
// hide the assignee of a linked task, and the timeline must not reveal it.
func redactFeedbackEventHandler(acc experienceFeedbackAccess, p feedbackEventPayload) feedbackEventPayload {
	if acc.seesHub() || !p.taskDerivedHandler() {
		return p
	}
	p.handlerRedacted = p.FromHandlerType != nil || p.FromHandlerID != nil || p.HandlerID != ""
	return p.withoutHandler()
}

// redactHiddenTaskHandler removes a handler taken from a task when the event
// names a task this viewer may not see: the header hides that task's assignee
// too. visible holds only the tasks the viewer may see. A deleted task cannot
// be told from a hidden one, so its handler changes are left out as well. The
// entry itself stays: hub members work with the task links it describes.
func redactHiddenTaskHandler(p feedbackEventPayload, visible map[string]ExperienceFeedbackEventIssueView) feedbackEventPayload {
	if !p.taskDerivedHandler() {
		return p
	}
	for _, ref := range []string{p.IssueID, stringValue(p.FromIssueID)} {
		if _, ok := visible[ref]; ref != "" && !ok {
			return p.withoutHandler()
		}
	}
	return p
}

func (p feedbackEventPayload) withoutHandler() feedbackEventPayload {
	p.HandlerType, p.HandlerID = "", ""
	p.FromHandlerType, p.FromHandlerID = nil, nil
	return p
}

// emptyAfterRedaction reports whether a sync entry recorded nothing but a
// handler change this viewer may not see. Showing it would only tell them when
// the assignee of a hidden task changed.
func (p feedbackEventPayload) emptyAfterRedaction(ev db.ExperienceFeedbackEvent) bool {
	return p.handlerRedacted && p.Action == "sync_issue" && !ev.FromStatus.Valid && !ev.ToStatus.Valid
}

// feedbackEventIssueSide resolves one side of a task change. visible holds
// only the tasks this viewer may see, keyed by the recorded reference; any
// other reference is reported without its id.
func feedbackEventIssueSide(recorded bool, ref string, visible map[string]ExperienceFeedbackEventIssueView) (string, *ExperienceFeedbackEventIssueView) {
	if !recorded {
		return "", nil
	}
	if ref == "" {
		return feedbackEventIssueNone, nil
	}
	if view, ok := visible[ref]; ok {
		return feedbackEventIssueVisible, &view
	}
	return feedbackEventIssueUnavailable, nil
}

// setFeedbackEventIssues fills the task sides of a timeline entry.
func setFeedbackEventIssues(view *ExperienceFeedbackEventView, p feedbackEventPayload, visible map[string]ExperienceFeedbackEventIssueView) {
	switch p.Action {
	case "link_issue":
		// Older events carry no from_issue_id at all, so a first link and an
		// unrecorded replacement look the same; an empty value means "none".
		view.FromIssueState, view.FromIssue = feedbackEventIssueSide(p.FromIssueID != nil, stringValue(p.FromIssueID), visible)
		view.ToIssueState, view.ToIssue = feedbackEventIssueSide(true, p.IssueID, visible)
	case "add_issue", "remove_issue", "sync_issue":
		view.ToIssueState, view.ToIssue = feedbackEventIssueSide(p.IssueID != "", p.IssueID, visible)
	}
}

// feedbackContentChanges lists the fields an edit changes in before. An
// invalid newType keeps the current type.
func feedbackContentChanges(before db.ExperienceFeedback, title, body, sceneKey string, newType pgtype.Text) []ExperienceFeedbackEventChangeView {
	fromType := before.TypeKey
	if before.TypeOverride.Valid {
		fromType = before.TypeOverride.String
	}
	toType := fromType
	if newType.Valid {
		toType = newType.String
	}
	var changes []ExperienceFeedbackEventChangeView
	for _, c := range []ExperienceFeedbackEventChangeView{
		{Field: "title", From: before.Title, To: title},
		{Field: "body", From: before.Body, To: body},
		{Field: "scene_key", From: before.SceneKey, To: sceneKey},
		{Field: "type_key", From: fromType, To: toType},
	} {
		if c.From != c.To {
			changes = append(changes, c)
		}
	}
	return changes
}
