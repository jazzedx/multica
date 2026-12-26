package pipeline

import (
	"fmt"
	"strings"
	"testing"
)

// validDeclaration is a five-column pipeline: the required todo entry (agent
// handled), the person gate that confirms it, a squad column and the required
// done/cancelled tail. Every validation test breaks one thing in it and
// expects a readable reason.
func validDeclaration() Declaration {
	return Declaration{
		WorkflowName:        "测试流水线",
		WorkflowDescription: "智能体产出，人工门禁放行",
		InitialStatusKey:    "todo",
		Columns: []Column{
			{
				Key:          "todo",
				Name:         "待办",
				Category:     "unstarted",
				Color:        "#6b7280",
				Description:  "排队进入流水线",
				Instructions: "产出草稿并交付",
				Executor: Executor{
					Kind:  ExecutorAgent,
					Agent: Agent{Name: "Drafter", Brief: "写草稿", Instructions: "你写草稿。"},
				},
			},
			{
				Key:          "gate_1",
				Name:         "G1 确认",
				Category:     "started",
				Color:        "#6b7280",
				Description:  "人工确认",
				Instructions: "确认草稿可信后放行",
				Executor:     Executor{Kind: ExecutorMember},
			},
			{
				Key:          "stage_2",
				Name:         "阶段二",
				Category:     "started",
				Color:        "#2563eb",
				Description:  "小队交付",
				Instructions: "小队交付实现",
				Executor: Executor{
					Kind: ExecutorSquad,
					Squad: Squad{
						Name:        "交付小队",
						Description: "实现与自测",
						Leader:      "Builder",
						Members: []Agent{
							{Name: "Builder", Brief: "写实现", Instructions: "你写实现。"},
							{Name: "Reviewer", Brief: "做自测", Instructions: "你做自测。"},
						},
					},
				},
			},
			{
				Key:          "done",
				Name:         "已完成",
				Category:     "done",
				Color:        "#059669",
				Description:  "终态归档",
				Instructions: "终态归档",
				Executor:     Executor{Kind: ExecutorNone},
			},
			{
				Key:          "cancelled",
				Name:         "已取消",
				Category:     "closed",
				Color:        "#475569",
				Description:  "终态归档",
				Instructions: "终态归档",
				Executor:     Executor{Kind: ExecutorNone},
			},
		},
	}
}

func TestValidateRejectsConfirmationOnANonAgentColumn(t *testing.T) {
	decl := validDeclaration()
	// The person gate is not handled by an agent or squad.
	decl.Columns[1].ConfirmBeforeAdvance = true
	if err := Validate(decl); err == nil || !strings.Contains(err.Error(), "waits for confirmation") {
		t.Fatalf("Validate = %v, want a confirmation rejection", err)
	}
}

func TestValidateRejectsASkippableTerminalColumn(t *testing.T) {
	decl := validDeclaration()
	decl.Columns[3].Category = "done"
	decl.Columns[3].Skippable = true
	if err := Validate(decl); err == nil || !strings.Contains(err.Error(), "terminal") {
		t.Fatalf("Validate = %v, want a terminal skip rejection", err)
	}
}

func TestValidateAcceptsNoneExecutorAndStageFlags(t *testing.T) {
	decl := validDeclaration()
	decl.Columns[0].ConfirmBeforeAdvance = true
	decl.Columns[0].Skippable = true
	decl.Columns[1].Skippable = true
	if err := Validate(decl); err != nil {
		t.Fatalf("Validate: %v", err)
	}
}

func TestValidateAcceptsAWellFormedDeclaration(t *testing.T) {
	if err := Validate(validDeclaration()); err != nil {
		t.Fatalf("Validate: %v", err)
	}
}

func TestValidateRejectsADuplicateColumnKey(t *testing.T) {
	decl := validDeclaration()
	decl.Columns[1].Key = decl.Columns[0].Key

	err := Validate(decl)
	if err == nil {
		t.Fatal("Validate accepted two columns under one key")
	}
	if !strings.Contains(err.Error(), decl.Columns[0].Key) {
		t.Fatalf("error %q does not name the repeated key", err)
	}
}

func TestValidateRejectsAColumnWithoutAKey(t *testing.T) {
	decl := validDeclaration()
	decl.Columns[1].Key = "  "

	if err := Validate(decl); err == nil {
		t.Fatal("Validate accepted a column without a key")
	}
}

func TestValidateRejectsNextOrBackThatIsNotAnotherColumn(t *testing.T) {
	cases := map[string]func(*Declaration){
		"next is the column itself": func(d *Declaration) { d.Columns[0].NextStatusKey = "stage_1" },
		"next is unknown":           func(d *Declaration) { d.Columns[0].NextStatusKey = "nowhere" },
		"back is the column itself": func(d *Declaration) { d.Columns[2].BackStatusKey = "stage_2" },
		"back is unknown":           func(d *Declaration) { d.Columns[2].BackStatusKey = "nowhere" },
	}
	for name, breakIt := range cases {
		t.Run(name, func(t *testing.T) {
			decl := validDeclaration()
			breakIt(&decl)

			err := Validate(decl)
			if err == nil {
				t.Fatal("Validate accepted a route outside the workflow")
			}
			if !strings.Contains(err.Error(), "nowhere") && !strings.Contains(err.Error(), "stage_") {
				t.Fatalf("error %q does not name the offending route", err)
			}
		})
	}
}

func TestValidateRejectsAPersonColumnWithNoAgentAfterIt(t *testing.T) {
	cases := map[string]func(*Declaration){
		"person column ends the pipeline": func(d *Declaration) {
			d.Columns = d.Columns[:2]
		},
		"person column is followed by another person column": func(d *Declaration) {
			d.Columns[2].Executor = Executor{Kind: ExecutorMember}
		},
	}
	for name, breakIt := range cases {
		t.Run(name, func(t *testing.T) {
			decl := validDeclaration()
			breakIt(&decl)

			err := Validate(decl)
			if err == nil {
				t.Fatal("Validate accepted a person column the platform would not read as a gate")
			}
			if !strings.Contains(err.Error(), "gate_1") {
				t.Fatalf("error %q does not name the person column", err)
			}
		})
	}
}

func TestValidateAcceptsAMemberExitWithoutAnAgentAfterIt(t *testing.T) {
	decl := validDeclaration()
	decl.Columns[1].MemberExit = true
	decl.Columns = []Column{decl.Columns[0], decl.Columns[1], decl.Columns[3], decl.Columns[4]}

	if err := Validate(decl); err != nil {
		t.Fatalf("Validate rejected a member exit column: %v", err)
	}
}

// The first column may be handed to a person: it is where an issue enters the
// pipeline, an entry station rather than a gate between two AI stages.
func TestValidateAcceptsAPersonColumnAsTheEntryStation(t *testing.T) {
	decl := validDeclaration()
	decl.Columns = []Column{decl.Columns[0], decl.Columns[2], decl.Columns[3], decl.Columns[4]}
	decl.Columns[0].Executor = Executor{Kind: ExecutorMember}
	decl.InitialStatusKey = decl.Columns[0].Key

	if err := Validate(decl); err != nil {
		t.Fatalf("Validate rejected a person-handled entry station: %v", err)
	}
}

// A person column no agent or squad column precedes is not a gate: nothing
// hands work to it, so the workbench draws it as an ordinary station. Only
// the first column may be handed to a person without one before it.
func TestValidateRejectsAPersonColumnWithNoAgentOrSquadBeforeIt(t *testing.T) {
	decl := validDeclaration()
	decl.Columns[0].Executor = Executor{Kind: ExecutorMember}

	err := Validate(decl)
	if err == nil {
		t.Fatal("Validate accepted a person column that no agent or squad column precedes")
	}
	if !strings.Contains(err.Error(), "gate_1") {
		t.Fatalf("error %q does not name the column that is not a gate", err)
	}
}

func TestValidateRejectsAnExecutorItCannotResolve(t *testing.T) {
	cases := map[string]func(*Declaration){
		"agent without a name": func(d *Declaration) {
			d.Columns[0].Executor.Agent.Name = " "
		},
		"unknown executor kind": func(d *Declaration) {
			d.Columns[0].Executor.Kind = "project_lead"
		},
		"squad without a name": func(d *Declaration) {
			d.Columns[2].Executor.Squad.Name = ""
		},
		"squad without members": func(d *Declaration) {
			d.Columns[2].Executor.Squad.Members = nil
		},
		"squad member without a name": func(d *Declaration) {
			d.Columns[2].Executor.Squad.Members[1].Name = ""
		},
		"squad led by an agent outside the squad": func(d *Declaration) {
			d.Columns[2].Executor.Squad.Leader = "Outsider"
		},
	}
	for name, breakIt := range cases {
		t.Run(name, func(t *testing.T) {
			decl := validDeclaration()
			breakIt(&decl)

			if err := Validate(decl); err == nil {
				t.Fatal("Validate accepted an executor it cannot seed")
			}
		})
	}
}

func TestValidateRejectsADeclaredSquadItCannotResolve(t *testing.T) {
	cases := map[string]func(*Squad){
		"unnamed squad":                           func(s *Squad) { s.Name = " " },
		"squad without members":                   func(s *Squad) { s.Members = nil },
		"squad member without a name":             func(s *Squad) { s.Members[0].Name = " " },
		"squad led by an agent outside the squad": func(s *Squad) { s.Leader = "Outsider" },
	}
	for name, breakIt := range cases {
		t.Run(name, func(t *testing.T) {
			decl := validDeclaration()
			squad := Squad{
				Name:    "独立小队",
				Leader:  "Builder",
				Members: []Agent{{Name: "Builder"}, {Name: "Reviewer"}},
			}
			breakIt(&squad)
			decl.Squads = []Squad{squad}

			if err := Validate(decl); err == nil {
				t.Fatal("Validate accepted a declared squad it cannot seed")
			}
		})
	}
}

func TestValidateRejectsAnInitialColumnThatIsNotDeclared(t *testing.T) {
	decl := validDeclaration()
	decl.InitialStatusKey = "nowhere"

	err := Validate(decl)
	if err == nil {
		t.Fatal("Validate accepted an initial column the pipeline does not have")
	}
	if !strings.Contains(err.Error(), "nowhere") {
		t.Fatalf("error %q does not name the initial column", err)
	}
}

func TestValidateRejectsTextOverTheCatalogLimits(t *testing.T) {
	cases := map[string]func(*Declaration){
		"column name": func(d *Declaration) {
			d.Columns[0].Name = strings.Repeat("名", MaxNameRunes+1)
		},
		"column description": func(d *Declaration) {
			d.Columns[0].Description = strings.Repeat("述", MaxDescriptionRunes+1)
		},
		"column instructions": func(d *Declaration) {
			d.Columns[0].Instructions = strings.Repeat("令", MaxInstructionsRunes+1)
		},
		"workflow name": func(d *Declaration) {
			d.WorkflowName = strings.Repeat("名", MaxNameRunes+1)
		},
		"workflow description": func(d *Declaration) {
			d.WorkflowDescription = strings.Repeat("述", MaxDescriptionRunes+1)
		},
		"workflow without a name": func(d *Declaration) {
			d.WorkflowName = "  "
		},
	}
	for name, breakIt := range cases {
		t.Run(name, func(t *testing.T) {
			decl := validDeclaration()
			breakIt(&decl)

			if err := Validate(decl); err == nil {
				t.Fatal("Validate accepted text the catalog would reject")
			}
		})
	}
}

func TestValidateRejectsTooManyColumns(t *testing.T) {
	decl := validDeclaration()
	decl.Columns = nil
	for i := 0; i <= MaxColumns; i++ {
		key := fmt.Sprintf("stage_%d", i)
		decl.Columns = append(decl.Columns, Column{
			Key:          key,
			Name:         "列",
			Category:     "started",
			Color:        "#2563eb",
			Instructions: "做事",
			Executor:     Executor{Kind: ExecutorAgent, Agent: Agent{Name: "Drafter"}},
		})
	}
	decl.InitialStatusKey = decl.Columns[0].Key

	if err := Validate(decl); err == nil {
		t.Fatalf("Validate accepted %d columns", len(decl.Columns))
	}
}

func TestValidateRejectsAPipelineWithoutColumns(t *testing.T) {
	decl := validDeclaration()
	decl.Columns = nil

	if err := Validate(decl); err == nil {
		t.Fatal("Validate accepted a pipeline without columns")
	}
}

func TestValidateRequiresTheFixedStatuses(t *testing.T) {
	for _, key := range []string{"todo", "done", "cancelled"} {
		t.Run("missing "+key, func(t *testing.T) {
			decl := validDeclaration()
			kept := make([]Column, 0, len(decl.Columns))
			for _, column := range decl.Columns {
				if column.Key != key {
					kept = append(kept, column)
				}
			}
			decl.Columns = kept

			if err := Validate(decl); err == nil || !strings.Contains(err.Error(), key) {
				t.Fatalf("Validate = %v, want a missing %q rejection", err, key)
			}
		})
	}
}

func TestValidateRejectsFixedStatusesOutOfPlace(t *testing.T) {
	decl := validDeclaration()
	decl.Columns[3], decl.Columns[4] = decl.Columns[4], decl.Columns[3]
	if err := Validate(decl); err == nil || (!strings.Contains(err.Error(), "done") && !strings.Contains(err.Error(), "cancelled")) {
		t.Fatalf("Validate = %v, want a fixed tail order rejection", err)
	}

	decl = validDeclaration()
	decl.Columns[0], decl.Columns[1] = decl.Columns[1], decl.Columns[0]
	if err := Validate(decl); err == nil || !strings.Contains(err.Error(), "todo") {
		t.Fatalf("Validate = %v, want a fixed head order rejection", err)
	}

	decl = validDeclaration()
	backlog := decl.Columns[0]
	backlog.Key = "backlog"
	backlog.Name = "需求池"
	backlog.Executor = Executor{Kind: ExecutorNone}
	decl.Columns = append([]Column{backlog}, decl.Columns...)
	decl.Columns[0], decl.Columns[1] = decl.Columns[1], decl.Columns[0]
	if err := Validate(decl); err == nil || !strings.Contains(err.Error(), "backlog") {
		t.Fatalf("Validate = %v, want a backlog head order rejection", err)
	}
}

func TestValidateRejectsAHandoffOnParkedOrTerminalColumns(t *testing.T) {
	t.Run("parked backlog", func(t *testing.T) {
		decl := validDeclaration()
		backlog := decl.Columns[0]
		backlog.Key = "backlog"
		backlog.Category = "unstarted"
		backlog.Executor = Executor{Kind: ExecutorAgent, Agent: Agent{Name: "Drafter"}}
		decl.Columns = append([]Column{backlog}, decl.Columns...)

		if err := Validate(decl); err == nil || !strings.Contains(err.Error(), "parked") {
			t.Fatalf("Validate = %v, want a parked handoff rejection", err)
		}
	})

	t.Run("done terminal", func(t *testing.T) {
		decl := validDeclaration()
		decl.Columns[3].Executor = Executor{Kind: ExecutorAgent, Agent: Agent{Name: "Drafter"}}
		if err := Validate(decl); err == nil || !strings.Contains(err.Error(), "terminal") {
			t.Fatalf("Validate = %v, want a terminal handoff rejection", err)
		}
	})
}

func TestValidateChecksStrictAndMaxReturnsRules(t *testing.T) {
	decl := validDeclaration()
	decl.Columns[2].Strict = true
	decl.Columns[2].BackStatusKey = "todo"
	if err := Validate(decl); err != nil {
		t.Fatalf("Validate rejected a strict column: %v", err)
	}

	decl = validDeclaration()
	decl.Columns[2].BackStatusKey = "todo"
	decl.Columns[2].MaxReturns = 3
	if err := Validate(decl); err == nil || !strings.Contains(err.Error(), "blocked") {
		t.Fatalf("Validate = %v, want a missing blocked column rejection", err)
	}

	blocked := Column{
		Key: "blocked", Name: "阻塞", Category: "started", Color: "#dc2626",
		Description: "阻塞", Instructions: "阻塞", Executor: Executor{Kind: ExecutorMember}, MemberExit: true,
	}
	decl.Columns = append(decl.Columns[:3], append([]Column{blocked}, decl.Columns[3:]...)...)
	if err := Validate(decl); err != nil {
		t.Fatalf("Validate rejected max_returns with a blocked column: %v", err)
	}

	decl.Columns[2].MaxReturns = 21
	if err := Validate(decl); err == nil || !strings.Contains(err.Error(), "20") {
		t.Fatalf("Validate = %v, want a max returns limit rejection", err)
	}
}

func TestValidateChecksStatusReferencesInInstructions(t *testing.T) {
	decl := validDeclaration()
	decl.Columns[0].Instructions = "完成后移至 {{status:stage_2}}"
	if err := Validate(decl); err != nil {
		t.Fatalf("Validate rejected a declared status reference: %v", err)
	}

	decl.Columns[0].Instructions = "完成后移至 {{status:nowhere}}"
	if err := Validate(decl); err == nil || !strings.Contains(err.Error(), "nowhere") {
		t.Fatalf("Validate = %v, want an undeclared status reference rejection", err)
	}
}
