package platformusage

import "testing"

func TestOriginCountsAgentShare(t *testing.T) {
	empty := OriginCounts{}
	empty.Finish()
	if empty.AgentShare != nil {
		t.Errorf("no commits: AgentShare = %v, want nil", *empty.AgentShare)
	}

	counts := OriginCounts{}
	counts.Add(OriginCounts{Total: 60, Multica: 30, MulticaInferred: 10, AiOutside: 5, Other: 15})
	counts.Add(OriginCounts{Total: 40, Multica: 10, MulticaInferred: 5, AiOutside: 5, Other: 20})
	counts.Finish()
	if counts.Total != 100 || counts.Multica != 40 || counts.MulticaInferred != 15 {
		t.Fatalf("folded counts = %+v", counts)
	}
	if counts.AgentCommits() != 55 {
		t.Errorf("AgentCommits = %d, want 55", counts.AgentCommits())
	}
	if counts.AgentShare == nil || *counts.AgentShare != 0.55 {
		t.Errorf("AgentShare = %v, want 0.55", counts.AgentShare)
	}
}

func TestOriginCountsAddClass(t *testing.T) {
	counts := OriginCounts{}
	counts.AddClass("multica", 3)
	counts.AddClass("multica_inferred", 2)
	counts.AddClass("ai_outside", 1)
	counts.AddClass("other", 4)
	counts.Finish()
	if counts.Total != 10 || counts.Multica != 3 || counts.MulticaInferred != 2 || counts.AiOutside != 1 || counts.Other != 4 {
		t.Fatalf("counts = %+v", counts)
	}
	if counts.AgentShare == nil || *counts.AgentShare != 0.5 {
		t.Errorf("AgentShare = %v, want 0.5", counts.AgentShare)
	}
}
