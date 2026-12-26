// Package pipeline seeds a development pipeline into a workspace from a
// declaration: the columns it runs through, who handles each column (an agent,
// a squad or a person), the instruction each column carries, and the column an
// issue moves to next or falls back to. Seeding only writes what the
// declaration says; a new pipeline is a new declaration, not a new copy of this
// logic.
//
// Seeding is idempotent and never overwrites what a workspace already has: a
// status, agent, squad or workflow whose key or name is taken is left
// exactly as it is, so a member's later edit survives a re-run and an existing
// workspace can be backfilled in place.
package pipeline

// Executor kinds a column can hand an issue to. They are the handler type
// strings the workflow engine stores.
const (
	ExecutorAgent  = "agent"
	ExecutorSquad  = "squad"
	ExecutorMember = "member"
	// ExecutorNone parks the column without handing the issue to anyone. It is
	// how a linear pipeline declares entry or terminal columns the board keeps
	// as plain statuses (todo, done, cancelled).
	ExecutorNone = "none"
)

// Limits mirrored from the status catalog and the workflow engine, which both
// reject a longer value at write time. A declaration that overflows one fails
// here, before anything is stored.
const (
	MaxColumns           = 50
	MaxNameRunes         = 64
	MaxDescriptionRunes  = 256
	MaxInstructionsRunes = 8000
)

// Declaration is one pipeline as data.
type Declaration struct {
	// WorkflowName is the pipeline's name as a person reads it in the UI.
	WorkflowName string
	// WorkflowDescription is the one line the workflow list shows.
	WorkflowDescription string
	// InitialStatusKey is the column an issue enters the pipeline on. It must
	// be one of Columns.
	InitialStatusKey string
	// ReuseNamedStatuses lets a column whose key is missing take over the
	// workspace's existing active status of the same name instead of failing:
	// the column is addressed by that status's key and the workflow's routes
	// and initial key are remapped to it. It keeps a second pipeline seedable
	// in a workspace whose catalog already holds a status of that name (for
	// example another pipeline's 开发 column).
	ReuseNamedStatuses bool
	// RestoreArchivedStatuses lets a column whose key is still owned by an
	// archived status reactivate that row under the same key with the
	// declared name, category and color instead of failing. It is for a
	// pipeline re-seeded into a workspace that retired an earlier version of
	// its own statuses; archived statuses of unrelated keys are untouched.
	RestoreArchivedStatuses bool
	// Columns are the pipeline's columns in flow order.
	Columns []Column
	// Agents are extra roster entries seeded without handling a column, for
	// specialists a column's instructions wake by mention (for example an
	// optional UI designer). A column's own executor agents are seeded too;
	// names already present in the roster are kept.
	// already present in the roster are kept.
	Agents []Agent
	// Squads are extra teams seeded without handling a column, grouping the
	// pipeline's agents under one leader. A column's own executor squad is
	// seeded too; names already present in the workspace are kept.
	Squads []Squad
	// RefreshStatusDescriptions rewrites the description of an existing
	// non-system status under a declared key to the declared description.
	// It is for a pipeline whose status copy is owned by the declaration and
	// changed in a later seed; names stay as a workspace set them.
	RefreshStatusDescriptions bool
	// LegacyStatusKeys maps a declared column key to an earlier key the same
	// column used in existing workspaces. Seeding resolves the column to an
	// active status under the legacy key, or restores its archived row when
	// RestoreArchivedStatuses is set, so a key rename keeps existing boards
	// and workflows on one status instead of creating a duplicate column.
	LegacyStatusKeys map[string]string
}

// Column is one status column of the pipeline and the handoff stored on it.
type Column struct {
	// Key identifies the column in the status catalog and in the workflow.
	Key string
	// Name is the column's title in the status catalog.
	Name string
	// Category and Color are the status catalog's own fields.
	Category string
	Color    string
	// Description is the status catalog's description of the column.
	Description string
	// Instructions is the handoff instruction stored on the column, shown on
	// the workbench as the step's summary.
	Instructions string
	// Executor is who an issue entering the column is handed to.
	Executor Executor
	// ConfirmBeforeAdvance holds an agent or squad column after its run ends:
	// the handler is told not to move the issue on and a person confirms the
	// next stage. It applies only to agent and squad columns.
	ConfirmBeforeAdvance bool
	// Skippable lets a person confirm the next stage past this one: the stage
	// is offered as skippable and can be jumped over with one action. Terminal
	// columns cannot be skippable.
	Skippable bool
	// MemberExit marks a person-handled column that intentionally ends a path
	// without handing off to an agent or squad after it: an exception exit a
	// person resolves without a further agent stage, rather than a
	// confirmation gate. Validate accepts a member column whose next column
	// (its NextStatusKey, or the following board column when unset) is not an
	// agent or squad only when this is set.
	MemberExit bool
	// NextStatusKey and BackStatusKey optionally pin where an issue goes when
	// it moves on or is sent back. Empty means the board order decides.
	NextStatusKey string
	BackStatusKey string
}

// Executor names who an issue entering a column is handed to. Only the field
// matching Kind is read.
type Executor struct {
	// Kind is ExecutorAgent, ExecutorSquad, ExecutorMember or ExecutorNone.
	Kind string
	// Agent is the roster entry to seed when Kind is ExecutorAgent.
	Agent Agent
	// Squad is the squad to seed when Kind is ExecutorSquad.
	Squad Squad
}

// Agent is a roster entry a column needs seeded.
type Agent struct {
	// Name is the agent's name in the roster, and how a column refers to it.
	Name string
	// Brief is the agent's one-line description.
	Brief string
	// Instructions is the agent's system prompt.
	Instructions string
	// Role is the member's role label when the agent is staffed in a squad
	// (for example developer, reviewer, qa, merger). A squad's leader always
	// gets leader; a role a person already set on the member is kept.
	Role string
}

// Squad is a squad the pipeline seeds: the agents it staffs and the one that
// leads them.
type Squad struct {
	// Name is the squad's name, and how a column refers to it.
	Name string
	// Description is the squad's one-line description.
	Description string
	// Leader is the name of the member agent that leads the squad.
	Leader string
	// Members are the agents the squad staffs, leader included.
	Members []Agent
}
