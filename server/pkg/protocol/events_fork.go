package protocol

// Events that exist only in this fork.
const (
	// EventProjectIssueOrderChanged carries {project_id}: the task order all
	// viewers of a project share changed (an issue was pinned, unpinned or
	// moved). It is deliberately not a "project:" event: clients answer that
	// prefix by refreshing the project catalog, workflows and issue tables,
	// none of which show this order.
	EventProjectIssueOrderChanged = "project_issue_order:changed"
)
