package agentinvoke

import (
	"context"
	"errors"
	"fmt"
	"os"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/multica-ai/multica/server/internal/testutil"
	"github.com/multica-ai/multica/server/internal/util"
	db "github.com/multica-ai/multica/server/pkg/db/generated"
)

// executorFixture is one workspace with a squad led by a shared agent, a shared
// worker and an ordinary worker on its roster, and a member who holds a copy of
// both shared agents on a computer of their own.
type executorFixture struct {
	*testutil.Fixture
	q *db.Queries

	author, person, other      string
	authorDevice, device       string
	source, copy               string
	workerSource, workerCopy   string
	ordinary, squad, workspace string
}

func newExecutorFixture(t *testing.T) *executorFixture {
	t.Helper()
	url := os.Getenv("DATABASE_URL")
	if url == "" {
		t.Skip("DATABASE_URL not set")
	}
	pool, err := pgxpool.New(t.Context(), url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if err := pool.Ping(t.Context()); err != nil {
		t.Skipf("database unreachable: %v", err)
	}
	tag := uuid.NewString()
	base := testutil.New(pool, "", "")
	f := &executorFixture{q: db.New(pool)}
	f.author = base.User(t, "Author", "author-"+tag+"@multica.test")
	f.person = base.User(t, "Person", "person-"+tag+"@multica.test")
	f.other = base.User(t, "Other", "other-"+tag+"@multica.test")
	f.workspace = base.Workspace(t, "Executors", "executors-"+tag)
	f.Fixture = testutil.New(pool, f.workspace, f.author)
	for _, user := range []string{f.author, f.person, f.other} {
		f.Member(t, f.workspace, user, "member")
	}
	f.authorDevice = f.Runtime(t, "Author computer")
	f.device = f.Runtime(t, "Person computer", testutil.Cols{"owner_id": f.person})
	shared := testutil.Cols{"permission_mode": "public_to", "share_definition": true}
	f.source = f.Agent(t, "Lead", f.authorDevice, shared)
	f.workerSource = f.Agent(t, "Web", f.authorDevice, shared)
	f.ordinary = f.Agent(t, "Ordinary", f.authorDevice)
	for _, source := range []string{f.source, f.workerSource} {
		f.Insert(t, "agent_invocation_target", testutil.Cols{"agent_id": source, "target_type": "member", "target_id": f.person})
	}
	f.squad = f.Squad(t, "Delivery", f.source)
	f.SquadMember(t, f.squad, "agent", f.source, testutil.Cols{"role": "leader"})
	f.SquadMember(t, f.squad, "agent", f.workerSource)
	f.SquadMember(t, f.squad, "agent", f.ordinary)
	f.copy = f.Agent(t, "My lead", f.device, testutil.Cols{"owner_id": f.person, "definition_source_id": f.source})
	f.workerCopy = f.Agent(t, "My web", f.device, testutil.Cols{"owner_id": f.person, "definition_source_id": f.workerSource})
	return f
}

func (f *executorFixture) agent(t *testing.T, id string) db.Agent {
	t.Helper()
	a, err := f.q.GetAgent(t.Context(), util.MustParseUUID(id))
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func (f *executorFixture) loadSquad(t *testing.T) *db.Squad {
	t.Helper()
	s, err := f.q.GetSquadInWorkspace(t.Context(), db.GetSquadInWorkspaceParams{ID: util.MustParseUUID(f.squad), WorkspaceID: util.MustParseUUID(f.workspace)})
	if err != nil {
		t.Fatal(err)
	}
	return &s
}

func (f *executorFixture) resolve(t *testing.T, target, person string, inSquad bool) (Executor, error) {
	t.Helper()
	req := ExecutorRequest{WorkspaceID: util.MustParseUUID(f.workspace), Target: f.agent(t, target)}
	if person != "" {
		req.Person = util.MustParseUUID(person)
	}
	if inSquad {
		req.Squad = f.loadSquad(t)
	}
	return ResolveExecutor(t.Context(), f.q, req)
}

func TestResolveExecutor(t *testing.T) {
	type want struct {
		agent, source, definition string
		leader                    bool
		err                       error
	}
	exec := func(sql string, args ...func(*executorFixture) string) func(*testing.T, *executorFixture) {
		return func(t *testing.T, f *executorFixture) {
			t.Helper()
			var values []any
			for _, a := range args {
				values = append(values, a(f))
			}
			f.Exec(t, sql, values...)
		}
	}
	source := func(f *executorFixture) string { return f.source }
	mine := func(f *executorFixture) string { return f.copy }
	worker := func(f *executorFixture) string { return f.workerSource }
	myWorker := func(f *executorFixture) string { return f.workerCopy }
	ordinary := func(f *executorFixture) string { return f.ordinary }
	author := func(f *executorFixture) string { return f.author }
	person := func(f *executorFixture) string { return f.person }
	other := func(f *executorFixture) string { return f.other }
	nobody := func(*executorFixture) string { return "" }

	secondCopy := func(t *testing.T, f *executorFixture) {
		f.Agent(t, "Second", f.device, testutil.Cols{"owner_id": f.person, "definition_source_id": f.source})
	}
	foreignDevice := exec("UPDATE agent SET runtime_id=$2 WHERE id=$1", mine, func(f *executorFixture) string { return f.authorDevice })
	noDevice := exec("UPDATE agent SET runtime_id=NULL WHERE id=$1", mine)
	archivedCopy := exec("UPDATE agent SET archived_at=now() WHERE id=$1", mine)
	revoked := exec("DELETE FROM agent_invocation_target WHERE agent_id=$1", source)
	unshared := exec("UPDATE agent SET share_definition=false WHERE id=$1", source)
	archived := exec("UPDATE agent SET archived_at=now() WHERE id=$1", source)
	guest := exec("UPDATE member SET role='guest' WHERE user_id=$1", person)
	gone := exec("DELETE FROM member WHERE user_id=$1", person)

	for _, tc := range []struct {
		name    string
		prepare func(*testing.T, *executorFixture)
		target  func(*executorFixture) string
		person  func(*executorFixture) string
		squad   bool
		want    func(*executorFixture) want
		err     error
	}{
		{name: "author leads with the original", target: source, person: author, squad: true,
			want: func(f *executorFixture) want { return want{agent: f.source, source: f.source, leader: true} }},
		{name: "author's original outside a squad", target: source, person: author,
			want: func(f *executorFixture) want { return want{agent: f.source, source: f.source} }},
		{name: "author on somebody else's computer", target: source, person: author, squad: true, err: ErrSetupRequired,
			prepare: exec("UPDATE agent SET runtime_id=$2 WHERE id=$1", source, func(f *executorFixture) string { return f.device })},
		{name: "member leads with their copy", target: source, person: person, squad: true,
			want: func(f *executorFixture) want {
				return want{agent: f.copy, source: f.source, definition: f.source, leader: true}
			}},
		{name: "the copy itself leads", target: mine, person: person, squad: true,
			want: func(f *executorFixture) want {
				return want{agent: f.copy, source: f.source, definition: f.source, leader: true}
			}},
		{name: "source outside a squad", target: source, person: person,
			want: func(f *executorFixture) want { return want{agent: f.copy, source: f.source} }},
		{name: "copy outside a squad", target: mine, person: person,
			want: func(f *executorFixture) want { return want{agent: f.copy, source: f.source} }},
		{name: "roster worker", target: worker, person: person, squad: true,
			want: func(f *executorFixture) want {
				return want{agent: f.workerCopy, source: f.workerSource, definition: f.workerSource}
			}},
		{name: "roster worker named by its copy", target: myWorker, person: person, squad: true,
			want: func(f *executorFixture) want {
				return want{agent: f.workerCopy, source: f.workerSource, definition: f.workerSource}
			}},
		{name: "author as roster worker keeps the definition", target: worker, person: author, squad: true,
			want: func(f *executorFixture) want {
				return want{agent: f.workerSource, source: f.workerSource, definition: f.workerSource}
			}},
		{name: "shared agent not on the roster", target: worker, person: person, squad: true, err: ErrNotAllowed,
			prepare: exec("DELETE FROM squad_member WHERE member_id=$1", worker)},
		{name: "archived squad", target: source, person: person, squad: true, err: ErrDefinitionUnavailable,
			prepare: exec("UPDATE squad SET archived_at=now() WHERE id=$1", func(f *executorFixture) string { return f.squad })},

		{name: "ordinary agent", target: ordinary, person: person, squad: true,
			want: func(f *executorFixture) want { return want{agent: f.ordinary} }},
		{name: "ordinary agent with nobody behind the run", target: ordinary, person: nobody,
			want: func(f *executorFixture) want { return want{agent: f.ordinary} }},
		{name: "ordinary leader", target: ordinary, person: person, squad: true,
			prepare: exec("UPDATE squad SET leader_id=$2 WHERE id=$1", func(f *executorFixture) string { return f.squad }, ordinary),
			want:    func(f *executorFixture) want { return want{agent: f.ordinary, leader: true} }},
		{name: "unshared leader, person with a copy", prepare: unshared, target: source, person: person, squad: true, err: ErrDefinitionUnavailable},
		{name: "unshared leader, person with an archived copy", target: source, person: person, squad: true, err: ErrDefinitionUnavailable,
			prepare: func(t *testing.T, f *executorFixture) { unshared(t, f); archivedCopy(t, f) }},
		{name: "unshared leader, person without a copy", prepare: unshared, target: source, person: other, squad: true,
			want: func(f *executorFixture) want { return want{agent: f.source, leader: true} }},
		{name: "unshared leader, its author", prepare: unshared, target: source, person: author, squad: true,
			want: func(f *executorFixture) want { return want{agent: f.source, leader: true} }},
		{name: "personal roster slot whose definition was unshared", target: worker, person: person, squad: true, err: ErrDefinitionUnavailable,
			prepare: func(t *testing.T, f *executorFixture) {
				f.Exec(t, "UPDATE squad_member SET use_personal_runtime=true WHERE member_id=$1", f.workerSource)
				f.Exec(t, "UPDATE agent SET share_definition=false WHERE id=$1", f.workerSource)
			}},

		{name: "offline computer still resolves", target: source, person: person, squad: true,
			prepare: exec("UPDATE agent_runtime SET status='offline' WHERE id=$1", func(f *executorFixture) string { return f.device }),
			want: func(f *executorFixture) want {
				return want{agent: f.copy, source: f.source, definition: f.source, leader: true}
			}},
		{name: "no copy", prepare: exec("DELETE FROM agent WHERE id=$1", mine), target: source, person: person, squad: true, err: ErrSetupRequired},
		{name: "copy without a computer", prepare: noDevice, target: source, person: person, squad: true, err: ErrSetupRequired},
		{name: "copy without a computer named directly", prepare: noDevice, target: mine, person: person, err: ErrSetupRequired},
		{name: "archived copy named directly", prepare: archivedCopy, target: mine, person: person, err: ErrSetupRequired},
		{name: "archived copy in a squad", prepare: archivedCopy, target: mine, person: person, squad: true, err: ErrSetupRequired},
		{name: "copy on somebody else's computer", prepare: foreignDevice, target: source, person: person, squad: true, err: ErrSetupRequired},
		{name: "copy on somebody else's computer named directly", prepare: foreignDevice, target: mine, person: person,
			want: func(f *executorFixture) want { return want{agent: f.copy, source: f.source} }},
		{name: "two copies", prepare: secondCopy, target: source, person: person, squad: true, err: ErrBindingConflict},
		{name: "two copies, one named in a squad", prepare: secondCopy, target: mine, person: person, squad: true, err: ErrBindingConflict},

		{name: "grant withdrawn", prepare: revoked, target: source, person: person, squad: true, err: ErrDefinitionUnavailable},
		{name: "grant withdrawn from a copy", prepare: revoked, target: mine, person: person, err: ErrDefinitionUnavailable},
		{name: "unshared", prepare: unshared, target: mine, person: person, err: ErrDefinitionUnavailable},
		{name: "archived", prepare: archived, target: source, person: person, squad: true, err: ErrDefinitionUnavailable},
		{name: "archived, copy named", prepare: archived, target: mine, person: person, err: ErrDefinitionUnavailable},
		{name: "never granted", target: source, person: other, squad: true, err: ErrDefinitionUnavailable},

		{name: "guest", prepare: guest, target: source, person: person, squad: true, err: ErrNotAllowed},
		{name: "guest with a copy", prepare: guest, target: mine, person: person, err: ErrNotAllowed},
		{name: "former member", prepare: gone, target: source, person: person, squad: true, err: ErrNotAllowed},
		{name: "somebody else's copy", target: mine, person: other, squad: true, err: ErrNotAllowed},
		{name: "the author and a member's copy", target: mine, person: author, err: ErrNotAllowed},
		{name: "nobody behind the run", target: source, person: nobody, squad: true, err: ErrNotAllowed},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newExecutorFixture(t)
			if tc.prepare != nil {
				tc.prepare(t, f)
			}
			got, err := f.resolve(t, tc.target(f), tc.person(f), tc.squad)
			if !errors.Is(err, tc.err) {
				t.Fatalf("error = %v, want %v", err, tc.err)
			}
			var w want
			if tc.want != nil {
				w = tc.want(f)
			}
			have := want{agent: util.UUIDToString(got.Agent.ID), source: util.UUIDToString(got.Source.ID), definition: util.UUIDToString(got.DefinitionID), leader: got.IsLeader}
			if have != w {
				t.Fatalf("executor = %+v, want %+v", have, w)
			}
		})
	}
}

// A lookup that failed is not a refusal: callers retry the one and report the
// other.
func TestExecutorKeepsLookupFailuresApart(t *testing.T) {
	f := newExecutorFixture(t)
	ctx, cancel := context.WithCancel(t.Context())
	source, mine, squad := f.agent(t, f.source), f.agent(t, f.copy), f.loadSquad(t)
	issue := db.Issue{ID: squad.ID, WorkspaceID: squad.WorkspaceID, CreatorType: "member", CreatorID: mine.OwnerID}
	cancel()
	_, resolveErr := ResolveExecutor(ctx, f.q, ExecutorRequest{WorkspaceID: squad.WorkspaceID, Target: source, Squad: squad, Person: mine.OwnerID})
	_, invokeErr := InvocableBy(ctx, f.q, mine, mine.OwnerID)
	person, squadErr := SquadEventPerson(ctx, f.q, issue, squad.ID)
	_, copyErr := CopyEventPerson(ctx, f.q, issue, mine)
	for name, err := range map[string]error{"ResolveExecutor": resolveErr, "InvocableBy": invokeErr, "SquadEventPerson": squadErr, "CopyEventPerson": copyErr} {
		if !errors.Is(err, context.Canceled) {
			t.Errorf("%s error = %v, want the lookup failure", name, err)
		}
	}
	if person.Valid {
		t.Error("a failed lookup must not fall back to the issue creator")
	}
}

func TestIsLeaderOrCopy(t *testing.T) {
	leader := testUUID()
	squad := db.Squad{LeaderID: leader}
	for _, tc := range []struct {
		name  string
		squad db.Squad
		agent db.Agent
		want  bool
	}{
		{"leader", squad, db.Agent{ID: leader}, true},
		{"copy of the leader", squad, db.Agent{ID: testUUID(), DefinitionSourceID: leader}, true},
		{"copy of another agent", squad, db.Agent{ID: testUUID(), DefinitionSourceID: testUUID()}, false},
		{"worker", squad, db.Agent{ID: testUUID()}, false},
		{"squad without a leader", db.Squad{}, db.Agent{ID: testUUID()}, false},
	} {
		if got := IsLeaderOrCopy(tc.squad, tc.agent); got != tc.want {
			t.Errorf("%s: got %v, want %v", tc.name, got, tc.want)
		}
	}
}

// InvocableBy must be Invocable's member rule, whatever the state.
func TestInvocableByMatchesInvocable(t *testing.T) {
	for i, change := range []string{
		"SELECT 1",
		"DELETE FROM agent_invocation_target WHERE agent_id=(SELECT definition_source_id FROM agent WHERE id=$1)",
		"UPDATE agent SET share_definition=false WHERE id=(SELECT definition_source_id FROM agent WHERE id=$1)",
		"UPDATE agent SET archived_at=now() WHERE id=(SELECT definition_source_id FROM agent WHERE id=$1)",
		"UPDATE agent SET permission_mode='private' WHERE id=(SELECT definition_source_id FROM agent WHERE id=$1)",
		"UPDATE member SET role='guest' WHERE user_id=(SELECT owner_id FROM agent WHERE id=$1)",
		"DELETE FROM member WHERE user_id=(SELECT owner_id FROM agent WHERE id=$1)",
	} {
		t.Run(fmt.Sprint(i), func(t *testing.T) {
			f := newExecutorFixture(t)
			if i > 0 {
				f.Exec(t, change, f.copy)
			}
			f.Exec(t, "UPDATE agent SET permission_mode='public_to' WHERE id=$1", f.ordinary)
			f.Insert(t, "agent_invocation_target", testutil.Cols{"agent_id": f.ordinary, "target_type": "workspace", "target_id": f.workspace})
			allowed := 0
			for _, id := range []string{f.source, f.copy, f.workerSource, f.workerCopy, f.ordinary} {
				for _, user := range []string{f.author, f.person, f.other, ""} {
					var userID pgtype.UUID
					if user != "" {
						userID = util.MustParseUUID(user)
					}
					agent := f.agent(t, id)
					got, err := InvocableBy(t.Context(), f.q, agent, userID)
					if err != nil {
						t.Fatal(err)
					}
					if want := Invocable(t.Context(), f.q, agent, "member", user, "", f.workspace); got != want {
						t.Errorf("agent %s for %q: got %v, want %v", agent.Name, user, got, want)
					}
					if got {
						allowed++
					}
				}
			}
			if allowed == 0 {
				t.Error("the comparison covered no allowed case")
			}
		})
	}
}

func TestSquadEventPerson(t *testing.T) {
	f := newExecutorFixture(t)
	issueID := f.Issue(t, "Parent", testutil.Cols{"assignee_type": "squad", "assignee_id": f.squad})
	person := func(squad string) string {
		t.Helper()
		issue, err := f.q.GetIssue(t.Context(), util.MustParseUUID(issueID))
		if err != nil {
			t.Fatal(err)
		}
		got, err := SquadEventPerson(t.Context(), f.q, issue, util.MustParseUUID(squad))
		if err != nil {
			t.Fatal(err)
		}
		return util.UUIDToString(got)
	}
	run := func(squad, originator string, leader bool, age string) {
		t.Helper()
		cols := testutil.Cols{"issue_id": issueID, "squad_id": squad, "runtime_id": f.device, "status": "completed",
			"completed_at": testutil.Raw("now()"), "is_leader_task": leader, "created_at": testutil.Raw("now() - interval '" + age + "'")}
		if originator != "" {
			cols["originator_user_id"], cols["accountable_user_id"] = originator, originator
		}
		f.Task(t, f.copy, cols)
	}

	if got := person(f.squad); got != f.author {
		t.Errorf("no run, no requester: got %s, want the creator", got)
	}
	f.Exec(t, "UPDATE issue SET creator_type='agent', creator_id=$2 WHERE id=$1", issueID, f.ordinary)
	if got := person(f.squad); got != "" {
		t.Errorf("agent creator is no person, got %s", got)
	}
	f.Exec(t, "UPDATE issue SET requester_user_id=$2 WHERE id=$1", issueID, f.other)
	run(f.squad, f.author, false, "1 minute")
	if got := person(f.squad); got != f.other {
		t.Errorf("only a worker ran: got %s, want the requester", got)
	}
	run(f.squad, f.author, true, "3 minutes")
	run(f.squad, f.person, true, "2 minutes")
	run(f.squad, "", true, "1 minute")
	if got := person(f.squad); got != f.person {
		t.Errorf("got %s, want the person of the latest leader run", got)
	}
	if got := person(f.Squad(t, "Another", f.ordinary)); got != f.other {
		t.Errorf("another squad's leader run counted: got %s, want the requester", got)
	}
}

func TestCopyEventPerson(t *testing.T) {
	for _, tc := range []struct {
		name    string
		prepare func(*testing.T, *executorFixture, string)
		agent   func(*executorFixture) string
		err     error
	}{
		{name: "the copy's owner, not the issue's creator"},
		{name: "private project of others", err: ErrNotAllowed, prepare: func(t *testing.T, f *executorFixture, issue string) {
			project := f.Project(t, "Private", testutil.Cols{"visibility": "private"})
			f.Exec(t, "UPDATE issue SET project_id=$2 WHERE id=$1", issue, project)
		}},
		{name: "grant withdrawn", err: ErrDefinitionUnavailable, prepare: func(t *testing.T, f *executorFixture, _ string) {
			f.Exec(t, "DELETE FROM agent_invocation_target WHERE agent_id=$1", f.source)
		}},
		{name: "owner is a guest", err: ErrNotAllowed, prepare: func(t *testing.T, f *executorFixture, _ string) {
			f.Exec(t, "UPDATE member SET role='guest' WHERE user_id=$1", f.person)
		}},
		{name: "not a copy", err: ErrNotAllowed, agent: func(f *executorFixture) string { return f.ordinary }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newExecutorFixture(t)
			issueID := f.Issue(t, "Parent", testutil.Cols{"assignee_type": "agent", "assignee_id": f.copy})
			if tc.prepare != nil {
				tc.prepare(t, f, issueID)
			}
			agent, want := f.copy, f.person
			if tc.agent != nil {
				agent = tc.agent(f)
			}
			if tc.err != nil {
				want = ""
			}
			issue, err := f.q.GetIssue(t.Context(), util.MustParseUUID(issueID))
			if err != nil {
				t.Fatal(err)
			}
			got, err := CopyEventPerson(t.Context(), f.q, issue, f.agent(t, agent))
			if !errors.Is(err, tc.err) || util.UUIDToString(got) != want {
				t.Fatalf("got %s, %v; want %s, %v", util.UUIDToString(got), err, want, tc.err)
			}
		})
	}
}
