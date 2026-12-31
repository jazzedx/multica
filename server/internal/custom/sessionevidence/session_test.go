package sessionevidence

import (
	"testing"

	"github.com/multica-ai/multica/server/pkg/agent"
	"github.com/multica-ai/multica/server/pkg/runoutcome"
)

func TestSessionEvidenceAndFallback(t *testing.T) {
	var o runoutcome.Outcome
	Set(&o, agent.Result{SessionID: "same"}, "same", "", false)
	if o.ResumeStatus != runoutcome.ResumeUnknown || o.Resumed != nil || o.ResumeRejected != nil {
		t.Fatal("echoed session was treated as evidence")
	}
	Set(&o, agent.Result{SessionID: "new", ResumeRejected: true}, "prior", "", true)
	if o.ResumeStatus != runoutcome.ResumeNewSession || !*o.ResumeRejected || *o.Resumed || o.ResumeReason != "fresh_session_fallback" {
		t.Fatalf("lost rejection: %+v", o)
	}
	Set(&o, agent.Result{SessionID: "new"}, "", "permission_changed", false)
	if o.ResumeStatus != runoutcome.ResumeNewSession || !*o.ResumeRejected || !*o.ResumeRequested || o.ResumeReason != "permission_changed" {
		t.Fatal("server-side refusal lost")
	}
	if FreshSafe(agent.Result{Status: "failed"}) || !FreshSafe(agent.Result{NoToolCallsStarted: true}) {
		t.Fatal("missing turn evidence trusted")
	}
}
