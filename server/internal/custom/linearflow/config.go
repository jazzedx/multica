package linearflow

import (
	"bytes"
	"embed"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"regexp"
	"strconv"
	"strings"

	"gopkg.in/yaml.v3"

	"github.com/multica-ai/multica/server/internal/custom/pipeline"
)

// EnvConfigDir names an optional external configuration directory. When it is
// unset or empty the built-in default configuration is used; when set, the
// directory replaces the default as a whole.
const EnvConfigDir = "MULTICA_LINEARFLOW_CONFIG_DIR"

// defaultConfigSource is the source label carried by errors from the built-in
// configuration.
const defaultConfigSource = "内置默认配置"

// humanOwnerPlaceholder is replaced by workflow.human_owner in the config's
// text fields and referenced instruction files.
const humanOwnerPlaceholder = "{{human_owner}}"

// maxReturnsPlaceholder is replaced by a column's own max_returns in its
// instructions and the appended circuit breaker rule, and by the largest
// configured max_returns of the workflow everywhere else (agent prompts, the
// collaboration contract, status descriptions).
const maxReturnsPlaceholder = "{{max_returns}}"

// defaultMaxReturns is what {{max_returns}} renders to when no column declares
// a limit, so the breaker wording still names a concrete count.
const defaultMaxReturns = 3

//go:embed config/default
var defaultConfigRoot embed.FS

var colorPattern = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)

// agentKey normalizes an agent name for lookups, matching the pipeline
// package's case-insensitive roster matching.
func agentKey(name string) string {
	return strings.ToLower(strings.TrimSpace(name))
}

// Config is the linearflow declaration loaded from a configuration directory,
// alongside the legacy stage instructions Upgrade uses to recognize an earlier
// seed.
type Config struct {
	Declaration             pipeline.Declaration
	LegacyStageInstructions map[string]string
}

type yamlConfig struct {
	Workflow                yamlWorkflow      `yaml:"workflow"`
	Statuses                []yamlStatus      `yaml:"statuses"`
	Agents                  []yamlAgent       `yaml:"agents"`
	Squad                   yamlSquad         `yaml:"squad"`
	LegacyStageInstructions map[string]string `yaml:"legacy_stage_instructions"`
}

type yamlWorkflow struct {
	Name                      string `yaml:"name"`
	Description               string `yaml:"description"`
	InitialStatusKey          string `yaml:"initial_status_key"`
	ReuseNamedStatuses        bool   `yaml:"reuse_named_statuses"`
	RestoreArchivedStatuses   bool   `yaml:"restore_archived_statuses"`
	RefreshStatusDescriptions bool   `yaml:"refresh_status_descriptions"`
	HumanOwner                string `yaml:"human_owner"`
	CircuitBreakerRule        string `yaml:"circuit_breaker_rule"`
	CollaborationContractFile string `yaml:"collaboration_contract_file"`
}

type yamlStatus struct {
	Key                  string `yaml:"key"`
	Name                 string `yaml:"name"`
	Category             string `yaml:"category"`
	Color                string `yaml:"color"`
	Description          string `yaml:"description"`
	InstructionsFile     string `yaml:"instructions_file"`
	Executor             string `yaml:"executor"`
	Agent                string `yaml:"agent"`
	ConfirmBeforeAdvance bool   `yaml:"confirm_before_advance"`
	Skippable            bool   `yaml:"skippable"`
	MemberExit           bool   `yaml:"member_exit"`
	OwnBreaker           bool   `yaml:"own_breaker"`
	Strict               bool   `yaml:"strict"`
	MaxReturns           int    `yaml:"max_returns"`
	NextStatusKey        string `yaml:"next_status_key"`
	BackStatusKey        string `yaml:"back_status_key"`
}

type yamlAgent struct {
	Name       string `yaml:"name"`
	Brief      string `yaml:"brief"`
	Role       string `yaml:"role"`
	PromptFile string `yaml:"prompt_file"`
}

type yamlSquad struct {
	Name        string   `yaml:"name"`
	Description string   `yaml:"description"`
	Leader      string   `yaml:"leader"`
	Members     []string `yaml:"members"`
}

// configLoader reads one configuration source and labels its errors with the
// source.
type configLoader struct {
	fsys   fs.FS
	source string
}

func (l configLoader) wrap(err error) error {
	return fmt.Errorf("linearflow config %s: %w", l.source, err)
}

func (l configLoader) readReferencedFile(field, path string) (string, error) {
	data, err := fs.ReadFile(l.fsys, path)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return "", fmt.Errorf("%s %q: file does not exist", field, path)
		}
		return "", fmt.Errorf("%s %q: %w", field, path, err)
	}
	if strings.TrimSpace(string(data)) == "" {
		return "", fmt.Errorf("%s %q: file is empty", field, path)
	}
	// A Markdown file ends with a newline; trim it so the assembled text
	// matches the declaration the package previously held in Go source.
	return strings.TrimRight(string(data), "\r\n"), nil
}

// FromEnv loads the configuration named by MULTICA_LINEARFLOW_CONFIG_DIR, or
// the built-in default when the variable is unset or empty.
func FromEnv() (Config, error) {
	dir := strings.TrimSpace(os.Getenv(EnvConfigDir))
	if dir == "" {
		return LoadDefault()
	}
	return LoadDir(dir)
}

// LoadDefault loads the configuration embedded in the binary.
func LoadDefault() (Config, error) {
	fsys, err := fs.Sub(defaultConfigRoot, "config/default")
	if err != nil {
		return Config{}, fmt.Errorf("linearflow config %s: open embedded config: %w", defaultConfigSource, err)
	}
	return LoadFS(fsys, defaultConfigSource)
}

// LoadDir loads an external configuration directory, replacing the built-in
// default as a whole.
func LoadDir(dir string) (Config, error) {
	return LoadFS(os.DirFS(dir), fmt.Sprintf("外部配置目录 %s", dir))
}

// LoadFS parses pipeline.yaml from fsys, reads its referenced files, applies
// the {{human_owner}} placeholder, builds a pipeline.Declaration and validates
// it before returning. source names the configuration source in errors.
func LoadFS(fsys fs.FS, source string) (Config, error) {
	loader := configLoader{fsys: fsys, source: source}

	data, err := fs.ReadFile(fsys, "pipeline.yaml")
	if err != nil {
		return Config{}, loader.wrap(fmt.Errorf("read pipeline.yaml: %w", err))
	}
	var raw yamlConfig
	decoder := yaml.NewDecoder(bytes.NewReader(data))
	decoder.KnownFields(true)
	if err := decoder.Decode(&raw); err != nil {
		return Config{}, loader.wrap(fmt.Errorf("parse pipeline.yaml: %w", err))
	}

	cfg, err := loader.build(&raw)
	if err != nil {
		return Config{}, err
	}
	if err := pipeline.Validate(cfg.Declaration); err != nil {
		return Config{}, loader.wrap(err)
	}
	return cfg, nil
}

func (l configLoader) build(raw *yamlConfig) (Config, error) {
	workflow := &raw.Workflow
	if strings.TrimSpace(workflow.HumanOwner) == "" {
		return Config{}, l.wrap(errors.New("workflow.human_owner must not be empty"))
	}
	if strings.Contains(workflow.HumanOwner, humanOwnerPlaceholder) {
		return Config{}, l.wrap(errors.New("workflow.human_owner must not contain the {{human_owner}} placeholder"))
	}
	if strings.TrimSpace(workflow.CircuitBreakerRule) == "" {
		return Config{}, l.wrap(errors.New("workflow.circuit_breaker_rule must not be empty"))
	}
	if strings.TrimSpace(workflow.CollaborationContractFile) == "" {
		return Config{}, l.wrap(errors.New("workflow.collaboration_contract_file must not be empty"))
	}
	contract, err := l.readReferencedFile("collaboration_contract_file", workflow.CollaborationContractFile)
	if err != nil {
		return Config{}, l.wrap(fmt.Errorf("workflow: %w", err))
	}

	// Columns without their own return limit (agent prompts, the contract,
	// status descriptions) quote the workflow's largest configured max_returns,
	// keeping the breaker wording true for the pipeline as a whole.
	workflowMaxReturns := 0
	for _, item := range raw.Statuses {
		if item.MaxReturns > workflowMaxReturns {
			workflowMaxReturns = item.MaxReturns
		}
	}
	if workflowMaxReturns <= 0 {
		workflowMaxReturns = defaultMaxReturns
	}
	substitute := func(text string, maxReturns int) string {
		if maxReturns <= 0 {
			maxReturns = workflowMaxReturns
		}
		text = strings.ReplaceAll(text, humanOwnerPlaceholder, workflow.HumanOwner)
		return strings.ReplaceAll(text, maxReturnsPlaceholder, strconv.Itoa(maxReturns))
	}
	replace := func(text string) string { return substitute(text, 0) }

	agents := make([]pipeline.Agent, 0, len(raw.Agents))
	agentByName := make(map[string]pipeline.Agent, len(raw.Agents))
	for index, item := range raw.Agents {
		name := strings.TrimSpace(item.Name)
		if name == "" {
			return Config{}, l.wrap(fmt.Errorf("agents[%d]: name must not be empty", index))
		}
		key := agentKey(name)
		if _, exists := agentByName[key]; exists {
			return Config{}, l.wrap(fmt.Errorf("agents: duplicate agent name %q", name))
		}
		if strings.TrimSpace(item.PromptFile) == "" {
			return Config{}, l.wrap(fmt.Errorf("agent %q: prompt_file must not be empty", name))
		}
		prompt, err := l.readReferencedFile("prompt_file", item.PromptFile)
		if err != nil {
			return Config{}, l.wrap(fmt.Errorf("agent %q: %w", name, err))
		}
		agent := pipeline.Agent{
			Name:         name,
			Brief:        replace(item.Brief),
			Instructions: replace(prompt) + "\n\n" + replace(contract),
			Role:         item.Role,
		}
		agents = append(agents, agent)
		agentByName[key] = agent
	}

	if len(raw.Statuses) == 0 {
		return Config{}, l.wrap(errors.New("statuses: at least one status is required"))
	}
	columns := make([]pipeline.Column, 0, len(raw.Statuses))
	seenKeys := make(map[string]bool, len(raw.Statuses))
	for index, item := range raw.Statuses {
		key := strings.TrimSpace(item.Key)
		if key == "" {
			return Config{}, l.wrap(fmt.Errorf("statuses[%d]: key must not be empty", index))
		}
		if seenKeys[key] {
			return Config{}, l.wrap(fmt.Errorf("status %q: duplicate status key", key))
		}
		seenKeys[key] = true
		if err := l.validateStatus(item, agentByName); err != nil {
			return Config{}, l.wrap(err)
		}
		instructions := item.Description
		if strings.TrimSpace(item.InstructionsFile) != "" {
			content, err := l.readReferencedFile("instructions_file", item.InstructionsFile)
			if err != nil {
				return Config{}, l.wrap(fmt.Errorf("status %q: %w", key, err))
			}
			instructions = content
		}
		// Column instructions and the appended breaker rule quote this column's
		// own return limit; a column with max_returns 0 falls back to the
		// workflow's largest configured one.
		instructions = substitute(instructions, item.MaxReturns)
		if item.MaxReturns > 0 && !item.OwnBreaker {
			instructions += "\n\n" + substitute(workflow.CircuitBreakerRule, item.MaxReturns)
		}

		executor := pipeline.Executor{}
		switch item.Executor {
		case pipeline.ExecutorAgent:
			executor = pipeline.Executor{Kind: pipeline.ExecutorAgent, Agent: agentByName[agentKey(item.Agent)]}
		case pipeline.ExecutorMember:
			executor = pipeline.Executor{Kind: pipeline.ExecutorMember}
		case pipeline.ExecutorNone:
			executor = pipeline.Executor{Kind: pipeline.ExecutorNone}
		}
		columns = append(columns, pipeline.Column{
			Key:                  key,
			Name:                 replace(item.Name),
			Category:             item.Category,
			Color:                item.Color,
			Description:          replace(item.Description),
			Instructions:         instructions,
			Executor:             executor,
			ConfirmBeforeAdvance: item.ConfirmBeforeAdvance,
			Skippable:            item.Skippable,
			MemberExit:           item.MemberExit,
			NextStatusKey:        item.NextStatusKey,
			BackStatusKey:        item.BackStatusKey,
			Strict:               item.Strict,
			MaxReturns:           item.MaxReturns,
		})
	}

	squad, err := l.buildSquad(raw, agents, agentByName, replace)
	if err != nil {
		return Config{}, l.wrap(err)
	}

	legacy := make(map[string]string, len(raw.LegacyStageInstructions))
	for key, value := range raw.LegacyStageInstructions {
		if strings.TrimSpace(key) == "" {
			return Config{}, l.wrap(errors.New("legacy_stage_instructions: key must not be empty"))
		}
		if strings.TrimSpace(value) == "" {
			return Config{}, l.wrap(fmt.Errorf("legacy_stage_instructions %q: instruction must not be empty", key))
		}
		legacy[key] = replace(value)
	}

	return Config{
		Declaration: pipeline.Declaration{
			WorkflowName:              replace(workflow.Name),
			WorkflowDescription:       replace(workflow.Description),
			InitialStatusKey:          workflow.InitialStatusKey,
			ReuseNamedStatuses:        workflow.ReuseNamedStatuses,
			RestoreArchivedStatuses:   workflow.RestoreArchivedStatuses,
			RefreshStatusDescriptions: workflow.RefreshStatusDescriptions,
			Columns:                   columns,
			Agents:                    agents,
			Squads:                    []pipeline.Squad{squad},
		},
		LegacyStageInstructions: legacy,
	}, nil
}

func (l configLoader) validateStatus(item yamlStatus, agentByName map[string]pipeline.Agent) error {
	key := strings.TrimSpace(item.Key)
	switch item.Category {
	case categoryUnstarted, categoryStarted, categoryDone, categoryClosed:
	default:
		return fmt.Errorf("status %q: category %q must be one of unstarted, started, done, closed", key, item.Category)
	}
	if !colorPattern.MatchString(item.Color) {
		return fmt.Errorf("status %q: color %q must be #RRGGBB", key, item.Color)
	}
	if strings.TrimSpace(item.Description) == "" {
		return fmt.Errorf("status %q: description must not be empty", key)
	}
	switch item.Executor {
	case pipeline.ExecutorAgent:
		if strings.TrimSpace(item.Agent) == "" {
			return fmt.Errorf("status %q: executor agent requires agent", key)
		}
		if _, ok := agentByName[agentKey(item.Agent)]; !ok {
			return fmt.Errorf("status %q: agent %q is not declared in agents", key, item.Agent)
		}
	case pipeline.ExecutorMember, pipeline.ExecutorNone:
		if strings.TrimSpace(item.Agent) != "" {
			return fmt.Errorf("status %q: agent must be empty unless executor is agent", key)
		}
	default:
		return fmt.Errorf("status %q: executor %q must be one of agent, member, none", key, item.Executor)
	}
	return nil
}

func (l configLoader) buildSquad(
	raw *yamlConfig,
	agents []pipeline.Agent,
	agentByName map[string]pipeline.Agent,
	replace func(string) string,
) (pipeline.Squad, error) {
	squad := raw.Squad
	if strings.TrimSpace(squad.Name) == "" {
		return pipeline.Squad{}, errors.New("squad: name must not be empty")
	}
	if strings.TrimSpace(squad.Leader) == "" {
		return pipeline.Squad{}, fmt.Errorf("squad %q: leader must not be empty", squad.Name)
	}

	memberNames := squad.Members
	if len(memberNames) == 0 {
		seen := make(map[string]bool, len(agents))
		for _, item := range raw.Statuses {
			if item.Executor != pipeline.ExecutorAgent {
				continue
			}
			key := agentKey(item.Agent)
			if seen[key] {
				continue
			}
			seen[key] = true
			memberNames = append(memberNames, agentByName[key].Name)
		}
	}
	if len(memberNames) == 0 {
		return pipeline.Squad{}, fmt.Errorf("squad %q has no members", squad.Name)
	}

	members := make([]pipeline.Agent, 0, len(memberNames))
	seen := make(map[string]bool, len(memberNames))
	for _, name := range memberNames {
		if strings.TrimSpace(name) == "" {
			return pipeline.Squad{}, fmt.Errorf("squad %q: member name must not be empty", squad.Name)
		}
		key := agentKey(name)
		if seen[key] {
			return pipeline.Squad{}, fmt.Errorf("squad %q: duplicate member %q", squad.Name, name)
		}
		seen[key] = true
		agent, ok := agentByName[key]
		if !ok {
			return pipeline.Squad{}, fmt.Errorf("squad %q: member %q is not declared in agents", squad.Name, name)
		}
		members = append(members, agent)
	}
	leaderKey := agentKey(squad.Leader)
	if !seen[leaderKey] {
		return pipeline.Squad{}, fmt.Errorf("squad %q: leader %q is not one of its members", squad.Name, squad.Leader)
	}
	leader, ok := agentByName[leaderKey]
	if !ok {
		return pipeline.Squad{}, fmt.Errorf("squad %q: leader %q is not declared in agents", squad.Name, squad.Leader)
	}

	return pipeline.Squad{
		Name:        replace(squad.Name),
		Description: replace(squad.Description),
		Leader:      leader.Name,
		Members:     members,
	}, nil
}
