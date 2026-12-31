package processproof

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/multica-ai/multica/server/pkg/agent"
)

func groupFixture() agent.ProcessGroup {
	return agent.ProcessGroup{Leader: agent.ProcessIdentity{PID: 9, Start: 5}, Owner: agent.ProcessIdentity{PID: 10, Start: 4}, Scope: "private-test-marker", Boot: "boot-1",
		TaskID: "66df0268-8974-44a7-ad0b-36dbbd6b333b", RuntimeID: "runtime", DispatchedAt: time.Now().UTC().Add(-time.Minute).Truncate(time.Microsecond).Format(time.RFC3339Nano)}
}
func TestEvidenceHasNoPIDOrTokenAndRequiresInstance(t *testing.T) {
	g := groupFixture()
	for _, test := range []struct {
		name   string
		change func(*agent.ProcessGroup)
		live   bool
		err    error
		want   string
	}{
		{"running", nil, true, nil, Running},
		{"gone", nil, false, nil, Exited},
		{"permission denied", nil, false, errors.New("denied"), Unknown},
		{"no birth time", func(g *agent.ProcessGroup) { g.Leader.Start = 0 }, true, nil, Unknown},
		{"no scope", func(g *agent.ProcessGroup) { g.Scope = "" }, false, nil, Unknown},
		{"reboot", func(g *agent.ProcessGroup) { g.Boot = "boot-0" }, true, nil, Exited},
	} {
		t.Run(test.name, func(t *testing.T) {
			current := g
			if test.change != nil {
				test.change(&current)
			}
			got := classify(current, "boot-1", func(agent.ProcessGroup) (bool, error) { return test.live, test.err })
			if got != test.want {
				t.Fatalf("%s want %s", got, test.want)
			}
		})
	}
	dir := t.TempDir()
	body, _ := json.Marshal(g)
	if err := os.WriteFile(filepath.Join(dir, "9-5.json"), body, 0600); err != nil {
		t.Fatal(err)
	}
	report, checked := collect(dir, "runtime", g.Boot, func(agent.ProcessGroup) (bool, error) { return true, nil })
	data, _ := json.Marshal(report)
	if !checked || len(report.Observations) != 1 || strings.Contains(string(data), "private-test-marker") || strings.Contains(string(data), "pid") {
		t.Fatalf("unsafe report: %s", data)
	}
	if other, _ := collect(dir, "another", g.Boot, nil); len(other.Observations) != 0 {
		t.Fatal("cross-runtime report")
	}
	posted := false
	err := Send(t.Context(), dir, "runtime", func(context.Context, string, any) error { return errors.New("old server") }, func(context.Context, string, any, any) error { posted = true; return nil })
	if err == nil || posted {
		t.Fatal("legacy server was allowed to recover a live group")
	}
}
func TestRejectInvalidRecoveryEvidence(t *testing.T) {
	g := groupFixture()
	request := func(sample Report) error {
		raw, _ := json.Marshal(sample)
		_, err := Parse(httptest.NewRecorder(), httptest.NewRequest(http.MethodPost, "/", strings.NewReader(string(raw))))
		return err
	}
	generation, _ := time.Parse(time.RFC3339Nano, g.DispatchedAt)
	o := Observation{TaskID: g.TaskID, Generation: generation, Instance: strings.Repeat("a", 64), State: Running, ObservedAt: time.Now().UTC()}
	report := Report{Version: Version, Observations: []Observation{o}}
	if err := request(report); err != nil {
		t.Fatal(err)
	}
	report.Observations = append(report.Observations, o)
	if request(report) == nil {
		t.Fatal("ambiguous observation accepted")
	}
	report.Observations = report.Observations[:1]
	report.Observations[0].ObservedAt = generation.Add(-time.Hour)
	if request(report) == nil {
		t.Fatal("stale observation accepted")
	}
	report.Observations[0] = o
	report.Observations[0].Instance = "pid=9"
	if request(report) == nil {
		t.Fatal("PID only accepted")
	}
}
