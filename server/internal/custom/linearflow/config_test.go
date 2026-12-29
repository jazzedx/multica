package linearflow

import (
	"context"
	"encoding/json"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/custom/pipeline"
	"github.com/multica-ai/multica/server/internal/issueworkflow"
)

// writeDefaultConfigDir copies the embedded default configuration to a
// temporary directory so a test can change one field and load it as an
// external directory.
func writeDefaultConfigDir(t *testing.T) string {
	t.Helper()
	fsys, err := fs.Sub(defaultConfigRoot, "config/default")
	if err != nil {
		t.Fatalf("open embedded config: %v", err)
	}
	dir := t.TempDir()
	err = fs.WalkDir(fsys, ".", func(path string, entry fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		target := filepath.Join(dir, filepath.FromSlash(path))
		if entry.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		data, err := fs.ReadFile(fsys, path)
		if err != nil {
			return err
		}
		// Match LF text so edits in tests do not depend on the checkout's
		// line endings.
		return os.WriteFile(target, []byte(strings.ReplaceAll(string(data), "\r\n", "\n")), 0o644)
	})
	if err != nil {
		t.Fatalf("copy default config: %v", err)
	}
	return dir
}

// editConfigFile replaces one exact occurrence in a copied configuration file.
func editConfigFile(t *testing.T, dir, rel, old, new string) {
	t.Helper()
	path := filepath.Join(dir, filepath.FromSlash(rel))
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", rel, err)
	}
	if !strings.Contains(string(data), old) {
		t.Fatalf("%s does not contain %q", rel, old)
	}
	updated := strings.Replace(string(data), old, new, 1)
	if err := os.WriteFile(path, []byte(updated), 0o644); err != nil {
		t.Fatalf("write %s: %v", rel, err)
	}
}

func TestDefaultConfigLoadsLikeCurrentDeclaration(t *testing.T) {
	t.Setenv(EnvConfigDir, "")

	cfg, err := FromEnv()
	if err != nil {
		t.Fatalf("FromEnv with no config dir: %v", err)
	}
	decl := cfg.Declaration
	if err := pipeline.Validate(decl); err != nil {
		t.Fatalf("default declaration does not validate: %v", err)
	}
	if decl.WorkflowName != "线性研发流水线" || decl.InitialStatusKey != InitialStatusKey {
		t.Fatalf("workflow = %q initial %q, want the linear pipeline", decl.WorkflowName, decl.InitialStatusKey)
	}
	if !decl.ReuseNamedStatuses || !decl.RestoreArchivedStatuses || !decl.RefreshStatusDescriptions {
		t.Fatalf("workflow flags = reuse %v restore %v refresh %v, want all true",
			decl.ReuseNamedStatuses, decl.RestoreArchivedStatuses, decl.RefreshStatusDescriptions)
	}

	type wantColumn struct {
		key, name, category, color string
	}
	wantColumns := []wantColumn{
		{BacklogStatusKey, "需求池", categoryUnstarted, "#64748b"},
		{InitialStatusKey, "待办", categoryUnstarted, "#6b7280"},
		{DesignStatusKey, "方案设计", categoryStarted, "#2563eb"},
		{DesignReviewStatusKey, "方案确认", categoryStarted, "#7c3aed"},
		{DevStatusKey, "开发中", categoryStarted, "#0ea5e9"},
		{SelfReviewStatusKey, "AI 代码自审", categoryStarted, "#0d9488"},
		{TestStatusKey, "业务验证", categoryStarted, "#f59e0b"},
		{ReviewStatusKey, "人工验收", categoryStarted, "#db2777"},
		{MergeStatusKey, "待合并/批量发版", categoryStarted, "#16a34a"},
		{BlockedStatusKey, "阻塞/需介入", categoryStarted, "#dc2626"},
		{DoneStatusKey, "已完成", categoryDone, "#059669"},
		{CancelledStatusKey, "已取消", categoryClosed, "#475569"},
	}
	if len(decl.Columns) != len(wantColumns) {
		t.Fatalf("got %d columns, want %d", len(decl.Columns), len(wantColumns))
	}
	byKey := map[string]pipeline.Column{}
	for i, column := range decl.Columns {
		want := wantColumns[i]
		if column.Key != want.key || column.Name != want.name || column.Category != want.category || column.Color != want.color {
			t.Errorf("column %d = %q/%q/%q/%q, want %q/%q/%q/%q",
				i, column.Key, column.Name, column.Category, column.Color, want.key, want.name, want.category, want.color)
		}
		byKey[column.Key] = column
	}

	agentColumns := map[string]string{
		InitialStatusKey:    designAgent,
		DesignStatusKey:     designAgent,
		DevStatusKey:        devAgent,
		SelfReviewStatusKey: reviewAgent,
		TestStatusKey:       testAgent,
		MergeStatusKey:      mergeAgent,
	}
	for key, agentName := range agentColumns {
		executor := byKey[key].Executor
		if executor.Kind != pipeline.ExecutorAgent || executor.Agent.Name != agentName {
			t.Errorf("%s executor = %+v, want agent %q", key, executor, agentName)
		}
	}
	for _, key := range []string{BacklogStatusKey, DoneStatusKey, CancelledStatusKey} {
		if got := byKey[key].Executor.Kind; got != pipeline.ExecutorNone {
			t.Errorf("%s executor = %q, want none", key, got)
		}
	}
	for _, key := range []string{DesignReviewStatusKey, ReviewStatusKey, BlockedStatusKey} {
		if got := byKey[key].Executor.Kind; got != pipeline.ExecutorMember {
			t.Errorf("%s executor = %q, want member", key, got)
		}
	}

	for _, column := range decl.Columns {
		if column.Skippable {
			t.Errorf("%s skippable = true, want every stage kept (the gates carry per-stage instructions)", column.Key)
		}
	}
	if !byKey[BlockedStatusKey].MemberExit {
		t.Errorf("%s should be a member exit", BlockedStatusKey)
	}

	strict := map[string]bool{
		InitialStatusKey: true, DesignStatusKey: true, DevStatusKey: true,
		SelfReviewStatusKey: true, TestStatusKey: true, MergeStatusKey: true,
	}
	maxReturns := map[string]int{
		DevStatusKey: 3, SelfReviewStatusKey: 3, TestStatusKey: 3, MergeStatusKey: 3,
	}
	for _, column := range decl.Columns {
		if column.Strict != strict[column.Key] {
			t.Errorf("%s strict = %v, want %v", column.Key, column.Strict, strict[column.Key])
		}
		if column.MaxReturns != maxReturns[column.Key] {
			t.Errorf("%s max_returns = %d, want %d", column.Key, column.MaxReturns, maxReturns[column.Key])
		}
	}

	routes := map[string][2]string{
		BacklogStatusKey:      {InitialStatusKey, ""},
		InitialStatusKey:      {DesignReviewStatusKey, ""},
		DesignStatusKey:       {DesignReviewStatusKey, ""},
		DesignReviewStatusKey: {DevStatusKey, DesignStatusKey},
		DevStatusKey:          {SelfReviewStatusKey, DesignStatusKey},
		SelfReviewStatusKey:   {TestStatusKey, DevStatusKey},
		TestStatusKey:         {ReviewStatusKey, DevStatusKey},
		ReviewStatusKey:       {MergeStatusKey, DevStatusKey},
		MergeStatusKey:        {DoneStatusKey, DevStatusKey},
		BlockedStatusKey:      {DevStatusKey, DesignStatusKey},
	}
	for key, want := range routes {
		column := byKey[key]
		if column.NextStatusKey != want[0] || column.BackStatusKey != want[1] {
			t.Errorf("%s routes = next %q back %q, want next %q back %q",
				key, column.NextStatusKey, column.BackStatusKey, want[0], want[1])
		}
	}

	// The shared circuit breaker is appended only to agent stages that send
	// issues back and carry no breaker of their own.
	breaker := "熔断规则：同一问题在同一环节被反复打回或连续失败达到 3 次时"
	for _, key := range []string{DevStatusKey, MergeStatusKey} {
		if got := byKey[key].Instructions; !strings.Contains(got, breaker) {
			t.Errorf("%s instructions do not carry the circuit breaker", key)
		}
	}
	for _, key := range []string{InitialStatusKey, DesignStatusKey, DesignReviewStatusKey, ReviewStatusKey, SelfReviewStatusKey, TestStatusKey, BlockedStatusKey} {
		if got := byKey[key].Instructions; strings.Contains(got, breaker) {
			t.Errorf("%s instructions should not carry the shared circuit breaker: %q", key, got)
		}
	}
	// The blocked column documents the breaker count in its own instructions
	// file and in its status description.
	if got := byKey[BlockedStatusKey].Instructions; !strings.Contains(got, "达到 3 次") || !strings.Contains(byKey[BlockedStatusKey].Description, "达到 3 次") {
		t.Errorf("阻塞/需介入 instructions = %q, want the breaker count in its instructions and description", got)
	}
	for _, key := range []string{DesignReviewStatusKey, ReviewStatusKey, BlockedStatusKey} {
		if got := byKey[key].Instructions; got == byKey[key].Description {
			t.Errorf("%s instructions = its description, want a dedicated gate brief", key)
		}
	}

	wantAgents := map[string]string{
		designAgent: designRole,
		devAgent:    devRole,
		reviewAgent: reviewRole,
		testAgent:   testRole,
		mergeAgent:  mergeRole,
	}
	if len(decl.Agents) != len(wantAgents) {
		t.Fatalf("got %d declared agents, want %d", len(decl.Agents), len(wantAgents))
	}
	contract := mustDefaultFile(t, "instructions/collaboration-contract.md")
	agentsByName := map[string]pipeline.Agent{}
	for _, agent := range decl.Agents {
		agentsByName[agent.Name] = agent
		if wantRole := wantAgents[agent.Name]; agent.Role != wantRole {
			t.Errorf("agent %q role = %q, want %q", agent.Name, agent.Role, wantRole)
		}
		if strings.TrimSpace(agent.Brief) == "" {
			t.Errorf("agent %q has no brief", agent.Name)
		}
		if !strings.HasSuffix(agent.Instructions, "\n\n"+contract) {
			t.Errorf("agent %q instructions do not end with the collaboration contract", agent.Name)
		}
		if strings.Contains(agent.Instructions, "XHB") {
			t.Errorf("agent %q instructions still contain the hardcoded name XHB", agent.Name)
		}
		for _, column := range decl.Columns {
			if column.Executor.Kind == pipeline.ExecutorAgent && column.Executor.Agent.Name == agent.Name &&
				column.Executor.Agent.Instructions != agent.Instructions {
				t.Errorf("column %q carries a different prompt for agent %q", column.Key, agent.Name)
			}
		}
	}
	if len(decl.Squads) != 1 {
		t.Fatalf("got %d squads, want 1", len(decl.Squads))
	}
	squad := decl.Squads[0]
	if squad.Name != "线性研发小队" || squad.Leader != designAgent {
		t.Errorf("squad = %q leader %q, want 线性研发小队 led by %q", squad.Name, squad.Leader, designAgent)
	}
	wantMembers := []string{designAgent, devAgent, reviewAgent, testAgent, mergeAgent}
	if len(squad.Members) != len(wantMembers) {
		t.Fatalf("squad holds %d members, want %d", len(squad.Members), len(wantMembers))
	}
	for i, member := range squad.Members {
		if member.Name != wantMembers[i] {
			t.Errorf("squad member %d = %q, want %q", i, member.Name, wantMembers[i])
		}
	}

	wantLegacyKeys := []string{
		InitialStatusKey, DesignStatusKey, DesignReviewStatusKey, DevStatusKey,
		SelfReviewStatusKey, TestStatusKey, ReviewStatusKey, MergeStatusKey,
		BlockedStatusKey, DoneStatusKey, CancelledStatusKey,
	}
	if len(cfg.LegacyStageInstructions) != len(wantLegacyKeys) {
		t.Fatalf("got %d legacy stage instructions, want %d", len(cfg.LegacyStageInstructions), len(wantLegacyKeys))
	}
	for _, key := range wantLegacyKeys {
		if strings.TrimSpace(cfg.LegacyStageInstructions[key]) == "" {
			t.Errorf("legacy stage instruction %q is missing", key)
		}
	}
}

func TestExternalConfigOverridesDefault(t *testing.T) {
	dir := writeDefaultConfigDir(t)
	editConfigFile(t, dir, "pipeline.yaml", `name: "线性研发流水线"`, `name: "外部流水线"`)
	editConfigFile(t, dir, "pipeline.yaml", `human_owner: "负责人"`, `human_owner: "张三"`)
	editConfigFile(t, dir, "pipeline.yaml",
		"  - key: \"flow_design\"\n    name: \"方案设计\"\n    category: \"started\"\n    color: \"#2563eb\"",
		"  - key: \"flow_design\"\n    name: \"设计\"\n    category: \"started\"\n    color: \"#123456\"")
	editConfigFile(t, dir, "pipeline.yaml", `name: "线性研发小队"`, `name: "外部小队"`)
	editConfigFile(t, dir, "instructions/design.md", "范围边界", "改动边界")
	editConfigFile(t, dir, "agents/FlowDesigner.md", "线性研发流水线的方案设计智能体", "外部小队的方案设计智能体")
	t.Setenv(EnvConfigDir, dir)

	cfg, err := FromEnv()
	if err != nil {
		t.Fatalf("FromEnv: %v", err)
	}
	decl := cfg.Declaration
	if decl.WorkflowName != "外部流水线" {
		t.Errorf("workflow name = %q, want 外部流水线", decl.WorkflowName)
	}
	if decl.Squads[0].Name != "外部小队" {
		t.Errorf("squad name = %q, want 外部小队", decl.Squads[0].Name)
	}
	var design pipeline.Column
	for _, column := range decl.Columns {
		if column.Key == DesignStatusKey {
			design = column
		}
	}
	if design.Name != "设计" || design.Color != "#123456" {
		t.Errorf("flow_design = %q %q, want 设计 #123456", design.Name, design.Color)
	}
	if !strings.Contains(design.Instructions, "改动边界") {
		t.Errorf("flow_design instructions = %q, want the external design instructions", design.Instructions)
	}
	designer := decl.Agents[0]
	if designer.Name != designAgent || !strings.Contains(designer.Instructions, "外部小队") || !strings.Contains(designer.Instructions, "张三") {
		t.Errorf("FlowDesigner prompt was not taken from the external config: %q", designer.Instructions)
	}
	if strings.Contains(designer.Instructions, humanOwnerPlaceholder) {
		t.Errorf("FlowDesigner prompt still carries the placeholder: %q", designer.Instructions)
	}
}

func TestMaxReturnsPlaceholderFallsBackWhenNoColumnSetsIt(t *testing.T) {
	dir := writeDefaultConfigDir(t)
	for i := 0; i < 4; i++ {
		editConfigFile(t, dir, "pipeline.yaml", "    max_returns: 3\n", "    max_returns: 0\n")
	}
	t.Setenv(EnvConfigDir, dir)

	cfg, err := FromEnv()
	if err != nil {
		t.Fatalf("FromEnv: %v", err)
	}
	decl := cfg.Declaration
	for _, column := range decl.Columns {
		if strings.Contains(column.Instructions, maxReturnsPlaceholder) || strings.Contains(column.Description, maxReturnsPlaceholder) {
			t.Errorf("column %q still carries the max_returns placeholder", column.Key)
		}
		if column.Key == BlockedStatusKey && !strings.Contains(column.Description, "达到 3 次") {
			t.Errorf("blocked description = %q, want the default breaker count", column.Description)
		}
	}
	for _, agent := range decl.Agents {
		if strings.Contains(agent.Instructions, maxReturnsPlaceholder) {
			t.Errorf("agent %q still carries the max_returns placeholder", agent.Name)
		}
		if agent.Name == devAgent && !strings.Contains(agent.Instructions, "达到 3 次") {
			t.Errorf("%s prompt = %q, want the default breaker count", devAgent, agent.Instructions)
		}
	}
}

func TestEnsureUsesExternalConfig(t *testing.T) {
	dir := writeDefaultConfigDir(t)
	editConfigFile(t, dir, "pipeline.yaml", `name: "线性研发流水线"`, `name: "外部流水线"`)
	editConfigFile(t, dir, "pipeline.yaml",
		"  - key: \"flow_dev\"\n    name: \"开发中\"",
		"  - key: \"flow_dev\"\n    name: \"外部开发\"")
	editConfigFile(t, dir, "agents/FlowDeveloper.md", "开发工程师", "外部开发工程师")
	t.Setenv(EnvConfigDir, dir)

	store := &fakeStore{}
	workspaceID, ownerID := newUUID(), newUUID()
	if err := Ensure(context.Background(), store, workspaceID, ownerID); err != nil {
		t.Fatalf("Ensure: %v", err)
	}
	if len(store.workflows) != 1 || store.workflows[0].Name != "外部流水线" {
		t.Fatalf("workflows = %+v, want one named 外部流水线", store.workflows)
	}
	foundDev := false
	for _, status := range store.statuses {
		if status.Key == DevStatusKey {
			foundDev = true
			if status.Name != "外部开发" {
				t.Errorf("dev status name = %q, want 外部开发", status.Name)
			}
		}
	}
	if !foundDev {
		t.Fatalf("flow_dev status was not seeded")
	}
	developer := store.agents[0]
	for _, agent := range store.agents {
		if agent.Name == devAgent {
			developer = agent
		}
	}
	if !strings.Contains(developer.Instructions, "外部开发工程师") {
		t.Errorf("FlowDeveloper prompt = %q, want the external prompt", developer.Instructions)
	}
}

func TestFromEnvFallsBackToDefault(t *testing.T) {
	t.Setenv(EnvConfigDir, "   ")
	cfg, err := FromEnv()
	if err != nil {
		t.Fatalf("FromEnv with a blank config dir: %v", err)
	}
	if cfg.Declaration.WorkflowName != "线性研发流水线" {
		t.Errorf("workflow name = %q, want the built-in default", cfg.Declaration.WorkflowName)
	}
}

func TestConfigReadFailures(t *testing.T) {
	t.Run("directory missing", func(t *testing.T) {
		missing := filepath.Join(t.TempDir(), "does-not-exist")
		t.Setenv(EnvConfigDir, missing)
		_, err := FromEnv()
		if err == nil {
			t.Fatal("FromEnv succeeded, want an error")
		}
		for _, want := range []string{"linearflow config 外部配置目录 " + missing, "read pipeline.yaml"} {
			if !strings.Contains(err.Error(), want) {
				t.Errorf("error = %q, want it to contain %q", err, want)
			}
		}
		assertEnsureWroteNothing(t)
	})

	t.Run("pipeline.yaml missing", func(t *testing.T) {
		dir := t.TempDir()
		t.Setenv(EnvConfigDir, dir)
		_, err := FromEnv()
		if err == nil {
			t.Fatal("FromEnv succeeded, want an error")
		}
		if !strings.Contains(err.Error(), "read pipeline.yaml") || !strings.Contains(err.Error(), dir) {
			t.Errorf("error = %q, want the source directory and pipeline.yaml", err)
		}
		assertEnsureWroteNothing(t)
	})

	t.Run("yaml syntax error", func(t *testing.T) {
		dir := t.TempDir()
		writeTestFile(t, dir, "pipeline.yaml", "workflow: [oops\n")
		t.Setenv(EnvConfigDir, dir)
		_, err := FromEnv()
		if err == nil {
			t.Fatal("FromEnv succeeded, want an error")
		}
		if !strings.Contains(err.Error(), "parse pipeline.yaml") || !strings.Contains(err.Error(), dir) {
			t.Errorf("error = %q, want a parse error naming the source directory", err)
		}
	})

	t.Run("unknown field", func(t *testing.T) {
		dir := writeDefaultConfigDir(t)
		editConfigFile(t, dir, "pipeline.yaml", "  initial_status_key: todo", "  initial_status_key: todo\n  bogus_field: true")
		t.Setenv(EnvConfigDir, dir)
		_, err := FromEnv()
		if err == nil {
			t.Fatal("FromEnv succeeded, want an error")
		}
		if !strings.Contains(err.Error(), "parse pipeline.yaml") || !strings.Contains(err.Error(), "bogus_field") {
			t.Errorf("error = %q, want a parse error naming the unknown field", err)
		}
	})

	t.Run("referenced instructions file missing", func(t *testing.T) {
		dir := writeDefaultConfigDir(t)
		if err := os.Remove(filepath.Join(dir, "instructions", "design.md")); err != nil {
			t.Fatalf("remove design.md: %v", err)
		}
		t.Setenv(EnvConfigDir, dir)
		_, err := FromEnv()
		if err == nil {
			t.Fatal("FromEnv succeeded, want an error")
		}
		for _, want := range []string{`status "todo"`, `instructions_file "instructions/design.md"`, "file does not exist"} {
			if !strings.Contains(err.Error(), want) {
				t.Errorf("error = %q, want it to contain %q", err, want)
			}
		}
		assertEnsureWroteNothing(t)
	})

	t.Run("referenced agent prompt missing", func(t *testing.T) {
		dir := writeDefaultConfigDir(t)
		if err := os.Remove(filepath.Join(dir, "agents", "FlowTester.md")); err != nil {
			t.Fatalf("remove FlowTester.md: %v", err)
		}
		t.Setenv(EnvConfigDir, dir)
		_, err := FromEnv()
		if err == nil {
			t.Fatal("FromEnv succeeded, want an error")
		}
		for _, want := range []string{`agent "FlowTester"`, `prompt_file "agents/FlowTester.md"`, "file does not exist"} {
			if !strings.Contains(err.Error(), want) {
				t.Errorf("error = %q, want it to contain %q", err, want)
			}
		}
	})

	t.Run("referenced collaboration contract missing", func(t *testing.T) {
		dir := writeDefaultConfigDir(t)
		if err := os.Remove(filepath.Join(dir, "instructions", "collaboration-contract.md")); err != nil {
			t.Fatalf("remove collaboration-contract.md: %v", err)
		}
		t.Setenv(EnvConfigDir, dir)
		_, err := FromEnv()
		if err == nil {
			t.Fatal("FromEnv succeeded, want an error")
		}
		if !strings.Contains(err.Error(), "collaboration_contract_file") || !strings.Contains(err.Error(), "file does not exist") {
			t.Errorf("error = %q, want a missing collaboration contract error", err)
		}
	})

	t.Run("human_owner empty", func(t *testing.T) {
		dir := writeDefaultConfigDir(t)
		editConfigFile(t, dir, "pipeline.yaml", `human_owner: "负责人"`, `human_owner: ""`)
		t.Setenv(EnvConfigDir, dir)
		_, err := FromEnv()
		if err == nil {
			t.Fatal("FromEnv succeeded, want an error")
		}
		if !strings.Contains(err.Error(), "human_owner") {
			t.Errorf("error = %q, want it to name workflow.human_owner", err)
		}
		assertEnsureWroteNothing(t)
	})
}

func TestConfigValidationFailures(t *testing.T) {
	cases := []struct {
		name string
		edit func(t *testing.T, dir string)
		want []string
	}{
		{
			name: "workflow name missing",
			edit: func(t *testing.T, dir string) {
				editConfigFile(t, dir, "pipeline.yaml", `name: "线性研发流水线"`, `name: ""`)
			},
			want: []string{"workflow name must be 1-64 characters"},
		},
		{
			name: "status description missing",
			edit: func(t *testing.T, dir string) {
				editConfigFile(t, dir, "pipeline.yaml",
					"  - key: \"flow_design\"\n    name: \"方案设计\"\n    category: \"started\"\n    color: \"#2563eb\"\n    description: \"拆解任务、生成技术方案与接口契约（Spec）。方案被打回后在此列重做；本列只向前流转到方案确认，确需人工介入时转阻塞。\"",
					"  - key: \"flow_design\"\n    name: \"方案设计\"\n    category: \"started\"\n    color: \"#2563eb\"\n    description: \"\"")
			},
			want: []string{`status "flow_design"`, "description must not be empty"},
		},
		{
			name: "duplicate status key",
			edit: func(t *testing.T, dir string) {
				editConfigFile(t, dir, "pipeline.yaml", `  - key: "flow_dev"`+"\n", `  - key: "flow_design"`+"\n")
			},
			want: []string{`status "flow_design"`, "duplicate status key"},
		},
		{
			name: "initial status missing",
			edit: func(t *testing.T, dir string) {
				editConfigFile(t, dir, "pipeline.yaml", "initial_status_key: todo", "initial_status_key: missing")
			},
			want: []string{`initial column "missing"`},
		},
		{
			name: "next route missing",
			edit: func(t *testing.T, dir string) {
				editConfigFile(t, dir, "pipeline.yaml",
					"    strict: true\n    next_status_key: \"flow_design_review\"\n  - key: \"flow_design_review\"",
					"    strict: true\n    next_status_key: \"flow_xxx\"\n  - key: \"flow_design_review\"")
			},
			want: []string{`column "flow_design" routes to "flow_xxx"`},
		},
		{
			name: "status name too long",
			edit: func(t *testing.T, dir string) {
				editConfigFile(t, dir, "pipeline.yaml",
					"  - key: \"flow_design\"\n    name: \"方案设计\"",
					"  - key: \"flow_design\"\n    name: \""+strings.Repeat("长", 65)+"\"")
			},
			want: []string{`column "flow_design" name must be 1-64 characters`},
		},
		{
			name: "agent not declared",
			edit: func(t *testing.T, dir string) {
				editConfigFile(t, dir, "pipeline.yaml",
					"    agent: \"FlowDeveloper\"", "    agent: \"Nobody\"")
			},
			want: []string{`status "flow_dev"`, `agent "Nobody" is not declared in agents`},
		},
		{
			name: "invalid color",
			edit: func(t *testing.T, dir string) {
				editConfigFile(t, dir, "pipeline.yaml", `color: "#2563eb"`, `color: "blue"`)
			},
			want: []string{`status "flow_design"`, "color"},
		},
		{
			name: "invalid category",
			edit: func(t *testing.T, dir string) {
				editConfigFile(t, dir, "pipeline.yaml",
					"  - key: \"flow_design\"\n    name: \"方案设计\"\n    category: \"started\"",
					"  - key: \"flow_design\"\n    name: \"方案设计\"\n    category: \"weird\"")
			},
			want: []string{`status "flow_design"`, "category"},
		},
		{
			name: "duplicate agent name",
			edit: func(t *testing.T, dir string) {
				editConfigFile(t, dir, "pipeline.yaml", `  - name: "FlowDeveloper"`, `  - name: "FlowDesigner"`)
			},
			want: []string{`duplicate agent name "FlowDesigner"`},
		},
		{
			name: "squad leader not a member",
			edit: func(t *testing.T, dir string) {
				editConfigFile(t, dir, "pipeline.yaml", `leader: "FlowDesigner"`, `leader: "FlowGhost"`)
			},
			want: []string{`squad "线性研发小队"`, `leader "FlowGhost"`},
		},
		{
			name: "squad member not declared",
			edit: func(t *testing.T, dir string) {
				editConfigFile(t, dir, "pipeline.yaml", `    - "FlowMerger"`, `    - "FlowGhost"`)
			},
			want: []string{`squad "线性研发小队"`, `member "FlowGhost" is not declared in agents`},
		},
		{
			name: "executor none with agent set",
			edit: func(t *testing.T, dir string) {
				editConfigFile(t, dir, "pipeline.yaml",
					"  - key: \"cancelled\"\n    name: \"已取消\"\n    category: \"closed\"\n    color: \"#475569\"\n    description: \"终态归档。\"\n    executor: none",
					"  - key: \"cancelled\"\n    name: \"已取消\"\n    category: \"closed\"\n    color: \"#475569\"\n    description: \"终态归档。\"\n    executor: none\n    agent: \"FlowDesigner\"")
			},
			want: []string{`status "cancelled"`, "agent must be empty unless executor is agent"},
		},
		{
			name: "legacy instruction empty",
			edit: func(t *testing.T, dir string) {
				editConfigFile(t, dir, "pipeline.yaml", `"done": "终态归档。"`, `"done": ""`)
			},
			want: []string{`legacy_stage_instructions "done"`},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dir := writeDefaultConfigDir(t)
			tc.edit(t, dir)
			t.Setenv(EnvConfigDir, dir)
			_, err := FromEnv()
			if err == nil {
				t.Fatal("FromEnv succeeded, want a validation error")
			}
			if !strings.Contains(err.Error(), "linearflow config 外部配置目录 "+dir) {
				t.Errorf("error = %q, want the config source prefix", err)
			}
			for _, want := range tc.want {
				if !strings.Contains(err.Error(), want) {
					t.Errorf("error = %q, want it to contain %q", err, want)
				}
			}
			assertEnsureWroteNothing(t)
		})
	}
}

func TestLegacyInstructionsComeFromConfig(t *testing.T) {
	dir := writeDefaultConfigDir(t)
	const legacyDesign = "旧版自定义方案设计指令"
	editConfigFile(t, dir, "pipeline.yaml",
		`"flow_design": "拆解任务、生成技术方案与接口契约（Spec）。"`,
		`"flow_design": "`+legacyDesign+`"`)
	t.Setenv(EnvConfigDir, dir)

	cfg, err := FromEnv()
	if err != nil {
		t.Fatalf("FromEnv: %v", err)
	}
	if cfg.LegacyStageInstructions[DesignStatusKey] != legacyDesign {
		t.Fatalf("legacy flow_design = %q, want %q", cfg.LegacyStageInstructions[DesignStatusKey], legacyDesign)
	}

	store := &fakeStore{}
	workspaceID, ownerID := newUUID(), newUUID()
	if err := Ensure(context.Background(), store, workspaceID, ownerID); err != nil {
		t.Fatalf("Ensure: %v", err)
	}
	var raw []pipeline.StoredStep
	if err := json.Unmarshal(store.workflows[0].Steps, &raw); err != nil {
		t.Fatalf("decode steps: %v", err)
	}
	for i := range raw {
		if raw[i].StatusKey == DesignStatusKey {
			raw[i].Instructions = legacyDesign
		}
	}
	encoded, err := json.Marshal(raw)
	if err != nil {
		t.Fatalf("encode steps: %v", err)
	}
	store.workflows[0].Steps = encoded

	if err := Upgrade(context.Background(), store, workspaceID, ownerID); err != nil {
		t.Fatalf("Upgrade: %v", err)
	}
	if store.workflowUpdates != 1 {
		t.Fatalf("workflow updates = %d, want 1", store.workflowUpdates)
	}
	steps, err := issueworkflow.DecodeSteps(store.workflows[0].Steps)
	if err != nil {
		t.Fatalf("decode upgraded steps: %v", err)
	}
	var design issueworkflow.Step
	for _, step := range steps {
		if step.StatusKey == DesignStatusKey {
			design = step
		}
	}
	if !strings.Contains(design.Instructions, "范围边界") {
		t.Errorf("upgraded 方案设计 instructions = %q, want the current brief", design.Instructions)
	}
}

func TestSquadMembersDerivedFromStatuses(t *testing.T) {
	dir := writeDefaultConfigDir(t)
	editConfigFile(t, dir, "pipeline.yaml",
		"  members:\n    - \"FlowDesigner\"\n    - \"FlowDeveloper\"\n    - \"FlowReviewer\"\n    - \"FlowTester\"\n    - \"FlowMerger\"\n",
		"")
	t.Setenv(EnvConfigDir, dir)

	cfg, err := FromEnv()
	if err != nil {
		t.Fatalf("FromEnv: %v", err)
	}
	if len(cfg.Declaration.Squads) != 1 {
		t.Fatalf("got %d squads, want 1", len(cfg.Declaration.Squads))
	}
	members := cfg.Declaration.Squads[0].Members
	want := []string{designAgent, devAgent, reviewAgent, testAgent, mergeAgent}
	if len(members) != len(want) {
		t.Fatalf("derived %d members, want %d", len(members), len(want))
	}
	for i, member := range members {
		if member.Name != want[i] {
			t.Errorf("member %d = %q, want %q", i, member.Name, want[i])
		}
	}
}

func TestHumanOwnerDefaultAndOverride(t *testing.T) {
	t.Setenv(EnvConfigDir, "")
	cfg, err := LoadDefault()
	if err != nil {
		t.Fatalf("LoadDefault: %v", err)
	}
	prompts := map[string]string{}
	for _, agent := range cfg.Declaration.Agents {
		prompts[agent.Name] = agent.Instructions
	}
	for name, prompt := range prompts {
		if strings.Contains(prompt, "XHB") {
			t.Errorf("default agent %q prompt still contains XHB", name)
		}
	}
	if !strings.Contains(prompts[designAgent], "交由人类（负责人）确认") {
		t.Errorf("FlowDesigner prompt = %q, want the default human owner 负责人", prompts[designAgent])
	}
	if !strings.Contains(prompts[testAgent], "为人类（负责人）提供") {
		t.Errorf("FlowTester prompt = %q, want the default human owner 负责人", prompts[testAgent])
	}
	if !strings.Contains(prompts[mergeAgent], "已获得人类（负责人）人工验收") {
		t.Errorf("FlowMerger prompt = %q, want the default human owner 负责人", prompts[mergeAgent])
	}

	dir := writeDefaultConfigDir(t)
	editConfigFile(t, dir, "pipeline.yaml", `human_owner: "负责人"`, `human_owner: "张三"`)
	t.Setenv(EnvConfigDir, dir)
	overridden, err := FromEnv()
	if err != nil {
		t.Fatalf("FromEnv: %v", err)
	}
	for _, agent := range overridden.Declaration.Agents {
		if strings.Contains(agent.Instructions, humanOwnerPlaceholder) {
			t.Errorf("agent %q prompt still carries the placeholder", agent.Name)
		}
	}
	overriddenPrompts := map[string]string{}
	for _, agent := range overridden.Declaration.Agents {
		overriddenPrompts[agent.Name] = agent.Instructions
	}
	if !strings.Contains(overriddenPrompts[designAgent], "交由人类（张三）确认") {
		t.Errorf("FlowDesigner prompt = %q, want the overridden human owner 张三", overriddenPrompts[designAgent])
	}
	if !strings.Contains(overriddenPrompts[testAgent], "为人类（张三）提供") {
		t.Errorf("FlowTester prompt = %q, want the overridden human owner 张三", overriddenPrompts[testAgent])
	}
}

func writeTestFile(t *testing.T, dir, rel, content string) {
	t.Helper()
	path := filepath.Join(dir, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir for %s: %v", rel, err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", rel, err)
	}
}
