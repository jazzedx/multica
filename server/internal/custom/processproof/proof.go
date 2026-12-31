// Package processproof observes previously recorded process instances. It
// never sends a signal, copies an environment or treats a PID as identity.
package processproof

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/multica-ai/multica/server/internal/util"
	"github.com/multica-ai/multica/server/pkg/agent"
)

const (
	Running = "running"
	Exited  = "exited"
	Unknown = "unknown"
	Version = "process-observation-v1"
)

type Observation struct {
	TaskID     string    `json:"task_id"`
	Generation time.Time `json:"dispatched_at"`
	Instance   string    `json:"instance_ref"`
	State      string    `json:"state"`
	ObservedAt time.Time `json:"observed_at"`
}
type Report struct {
	Version      string        `json:"version"`
	Observations []Observation `json:"observations"`
	Recheck      bool          `json:"recheck,omitempty"`
}

type Probe func(agent.ProcessGroup) (bool, error)

func classify(g agent.ProcessGroup, boot string, probe Probe) string {
	if g.Leader.PID <= 1 || g.Leader.Start == 0 || g.Owner.PID <= 0 || g.Owner.Start == 0 {
		return Unknown
	}
	if boot != g.Boot {
		if boot != "" && g.Boot != "" {
			return Exited
		}
		return Unknown
	}
	running, err := probe(g)
	if err != nil {
		return Unknown
	}
	if running {
		return Running
	}
	if g.Scope == "" {
		return Unknown
	}
	return Exited
}

type observationSet struct {
	row  Observation
	refs []string
}

func collect(dir, runtime, boot string, probe Probe) (Report, bool) {
	report := Report{Version: Version, Observations: []Observation{}}
	if dir == "" {
		return report, false
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return report, !errors.Is(err, os.ErrNotExist)
	}
	records := map[string]*observationSet{}
	incomplete := false
	for _, e := range entries {
		if !strings.HasSuffix(e.Name(), ".json") {
			continue
		}
		info, err := e.Info()
		if err != nil || !info.Mode().IsRegular() || info.Size() > 1<<20 {
			incomplete = true
			continue
		}
		raw, err := os.ReadFile(filepath.Join(dir, e.Name()))
		var group agent.ProcessGroup
		if err != nil || json.Unmarshal(raw, &group) != nil || e.Name() != fmt.Sprintf("%d-%d.json", group.Leader.PID, group.Leader.Start) {
			incomplete = true
			continue
		}
		if group.RuntimeID == "" {
			incomplete = true
			continue
		}
		if group.RuntimeID != runtime {
			continue
		}
		if _, err := util.ParseUUID(group.TaskID); err != nil {
			incomplete = true
			continue
		}
		generation, err := time.Parse(time.RFC3339Nano, group.DispatchedAt)
		if err != nil {
			incomplete = true
			continue
		}
		key := group.TaskID + "/" + group.DispatchedAt
		set := records[key]
		if set == nil {
			set = &observationSet{row: Observation{TaskID: group.TaskID, Generation: generation, State: Exited}}
			records[key] = set
		}
		ref := sha256.Sum256(raw)
		set.refs = append(set.refs, hex.EncodeToString(ref[:]))
		state := classify(group, boot, probe)
		if state == Running || (set.row.State != Running && state == Unknown) {
			set.row.State = state
		}
	}
	for _, set := range records {
		if incomplete && set.row.State == Exited {
			set.row.State = Unknown
		}
		slices.Sort(set.refs)
		ref := sha256.Sum256([]byte(strings.Join(set.refs, "/")))
		set.row.Instance = hex.EncodeToString(ref[:])
		set.row.ObservedAt = time.Now().UTC()
		report.Observations = append(report.Observations, set.row)
	}
	return report, incomplete || len(records) > 0
}

// Send negotiates before reporting any surviving group: a legacy server
// interprets a startup POST as permission to fail and retry every active run.
func Send(ctx context.Context, dir, runtime string, get func(context.Context, string, any) error, post func(context.Context, string, any, any) error) error {
	path := "/api/daemon/runtimes/" + runtime + "/recover-orphans"
	observe := func() (Report, bool) { return collect(dir, runtime, agent.ProcessBootID(), agent.ObserveRecordedGroup) }
	report, needsCheck := observe()
	if needsCheck {
		var capability struct {
			Version string `json:"version"`
		}
		if err := get(ctx, path, &capability); err != nil {
			return err
		}
		if capability.Version != Version {
			return errors.New("runtime recovery requires process evidence support")
		}
	}
	if err := post(ctx, path, report, nil); err != nil {
		return err
	}
	if len(report.Observations) > 0 {
		go func() {
			for _, delay := range []time.Duration{15 * time.Second, time.Minute} {
				select {
				case <-ctx.Done():
					return
				case <-time.After(delay):
				}
				next, _ := observe()
				next.Observations = slices.DeleteFunc(next.Observations, func(o Observation) bool {
					return !slices.ContainsFunc(report.Observations, func(first Observation) bool {
						return o.TaskID == first.TaskID && o.Generation.Equal(first.Generation) && o.Instance == first.Instance && first.State != Exited
					})
				})
				if len(next.Observations) == 0 {
					return
				}
				next.Recheck = true
				if post(ctx, path, next, nil) != nil {
					return
				}
			}
		}()
	}
	return nil
}

func Parse(w http.ResponseWriter, r *http.Request) (Report, error) {
	var report Report
	if r.ContentLength != 0 && r.Body != nil {
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&report); err != nil {
			return Report{}, err
		}
	}
	if report.Version == "" && len(report.Observations) == 0 && !report.Recheck {
		return report, nil
	}
	if report.Version != Version || len(report.Observations) > 512 {
		return Report{}, errors.New("unsupported process observations")
	}
	seen := map[string]bool{}
	now := time.Now()
	for _, o := range report.Observations {
		task, err := util.ParseUUID(o.TaskID)
		if err != nil || !task.Valid || seen[util.UUIDToString(task)] || o.Generation.IsZero() || o.Generation.Nanosecond()%1000 != 0 || o.ObservedAt.Before(o.Generation) || now.Sub(o.ObservedAt) > 90*time.Second || o.ObservedAt.After(now.Add(30*time.Second)) {
			return Report{}, errors.New("invalid process observation")
		}
		if _, err = hex.DecodeString(o.Instance); err != nil || len(o.Instance) != 64 || (o.State != Running && o.State != Unknown && o.State != Exited) {
			return Report{}, errors.New("invalid process evidence")
		}
		seen[util.UUIDToString(task)] = true
	}
	return report, nil
}

type reportKey struct{}

func WithReport(ctx context.Context, r Report) context.Context {
	return context.WithValue(ctx, reportKey{}, r)
}
func From(ctx context.Context) (Report, bool) { r, ok := ctx.Value(reportKey{}).(Report); return r, ok }
