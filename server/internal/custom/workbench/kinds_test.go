package workbench

import (
	"testing"

	"github.com/jackc/pgx/v5/pgtype"
)

func TestRequestAssistantKinds(t *testing.T) {
	issue := pgtype.UUID{Valid: true}
	cases := []struct {
		name    string
		request Request
		want    []string
	}{
		{
			name:    "issue question",
			request: Request{Intent: IntentQuestion, issue: issue},
			want:    []string{KindResearchQuestion},
		},
		{
			name:    "analysis stage question",
			request: Request{Intent: IntentQuestion, issue: issue, StageID: analysisStageID},
			want:    []string{KindRequirementAnalysis},
		},
		{
			name:    "gap questions",
			request: Request{Intent: IntentGapQuestions},
			want:    []string{KindGapScan},
		},
		{
			name:    "extract drafts",
			request: Request{Intent: IntentExtractDrafts},
			want:    []string{KindKnowledgeDrafts},
		},
		{
			name:    "docs workshop stage",
			request: Request{Intent: IntentQuestion, StageID: WorkshopStageID},
			want:    []string{KindWorkshopAssistant},
		},
		{
			name:    "architecture stage",
			request: Request{Intent: IntentQuestion, StageID: ArchitectureStageID},
			want:    []string{KindArchitectureAssistant},
		},
		{
			name:    "research report stage",
			request: Request{Intent: IntentQuestion, StageID: ResearchReportStageID},
			want:    []string{KindResearchReport},
		},
		{
			name:    "auto multi capability",
			request: Request{Intent: IntentAuto, Message: "整理草稿并扫描缺口"},
			want:    []string{KindKnowledgeDrafts, KindGapScan},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := requestAssistantKinds(tc.request)
			if len(got) != len(tc.want) {
				t.Fatalf("kinds = %v, want %v", got, tc.want)
			}
			for i := range got {
				if got[i] != tc.want[i] {
					t.Fatalf("kinds = %v, want %v", got, tc.want)
				}
			}
		})
	}
}

func TestConfiguredAgentForKindHonorsPerKindAndLegacyBindings(t *testing.T) {
	settings := []byte(`{
		"workbench_assistant_agent_id": "legacy-agent",
		"workbench_assistant_bindings": {
			"requirement_analysis": "analysis-agent",
			"gap_scan": ""
		}
	}`)
	if got := configuredAgentForKind(settings, KindRequirementAnalysis); got != "analysis-agent" {
		t.Fatalf("analysis binding = %q, want analysis-agent", got)
	}
	if got := configuredAgentForKind(settings, KindGapScan); got != "" {
		t.Fatalf("cleared binding = %q, want empty override over legacy", got)
	}
	if got := configuredAgentForKind(settings, KindResearchQuestion); got != "legacy-agent" {
		t.Fatalf("fallback binding = %q, want legacy-agent", got)
	}
	if got := configuredAgentForKind([]byte(`{}`), KindResearchQuestion); got != "" {
		t.Fatalf("unconfigured binding = %q, want empty", got)
	}
}

func TestAssistantKindsRegistryCoversEveryMappedKind(t *testing.T) {
	for _, kind := range []string{
		KindResearchQuestion,
		KindKnowledgeDrafts,
		KindGapScan,
		KindRequirementAnalysis,
		KindWorkshopAssistant,
		KindArchitectureAssistant,
		KindResearchReport,
		KindResearchMeeting,
	} {
		if _, ok := assistantKindByID(kind); !ok {
			t.Fatalf("kind %q missing from registry", kind)
		}
	}
}
