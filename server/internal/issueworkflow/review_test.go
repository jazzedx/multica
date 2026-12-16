package issueworkflow

import "testing"

func TestReviewFollowsNamedSteps(t *testing.T) {
	d := Definition{Steps: []Step{{StatusKey: "draft"}, {StatusKey: "in_progress"}, {StatusKey: "in_review"}, {StatusKey: "wont_fix"}, {StatusKey: "blocked"}, {StatusKey: "done"}}}
	resolve := func(k string) string {
		if k == "wont_fix" {
			return "cancelled"
		}
		return k
	}
	if next, back := d.ReviewTargets(resolve); next != "done" || back != "" {
		t.Fatalf("invented a return step or picked a closed step: %s/%s", next, back)
	}
	d.Steps[2].BackStatusKey = "draft"
	d.Steps[2].NextStatusKey = "in_progress"
	if next, back := d.ReviewTargets(resolve); next != "in_progress" || back != "draft" {
		t.Fatalf("ignored routing: %s/%s", next, back)
	}
	d.Steps = d.Steps[:2]
	if next, back := d.ReviewTargets(resolve); next != "" || back != "" {
		t.Fatal("no review step")
	}
}
