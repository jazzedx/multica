package repoactivity

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"sort"
	"strings"
	"time"
)

// SSHReport contains only the commit metadata published by an administrator.
// A workspace URL must never select an SSH destination, key or filesystem path.
type SSHReport struct {
	RepositoryID string    `json:"repository_id"`
	GeneratedAt  time.Time `json:"generated_at"`
	Commits      []Commit  `json:"commits"`
	revision     string
}

// LoadSSHReport accepts a complete report for one workspace-scoped repository.
// Missing, expired and invalid reports all mean no access, including on cache hits.
func LoadSSHReport(dir, id string, now time.Time) *SSHReport {
	if dir == "" || len(id) != 32 || strings.Trim(id, "0123456789abcdef") != "" {
		return nil
	}
	root, err := os.OpenRoot(dir)
	if err != nil {
		return nil
	}
	defer root.Close()
	name := id + ".json"
	const limit = 8 << 20
	info, err := root.Lstat(name)
	if err != nil || !info.Mode().IsRegular() || info.Size() > limit || info.Mode().Perm()&0022 != 0 {
		return nil
	}
	f, err := root.Open(name)
	if err != nil {
		return nil
	}
	defer f.Close()
	if opened, err := f.Stat(); err != nil || !os.SameFile(info, opened) {
		return nil
	}
	raw, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil || len(raw) > limit {
		return nil
	}
	var report SSHReport
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if dec.Decode(&report) != nil || dec.Decode(new(any)) != io.EOF || report.RepositoryID != id ||
		report.GeneratedAt.After(now.Add(time.Minute)) || now.Sub(report.GeneratedAt) > 15*time.Minute ||
		report.Commits == nil || len(report.Commits) > 20000 {
		return nil
	}
	seen := make(map[string]bool, len(report.Commits))
	for _, c := range report.Commits {
		if !SHA.MatchString(c.SHA) || seen[c.SHA] || c.CommittedAt.IsZero() || !c.statsKnown() ||
			*c.Additions < 0 || *c.Deletions < 0 || *c.Additions > 1<<31-1 || *c.Deletions > 1<<31-1 ||
			c.AgentID != "" || c.AgentName != "" || c.Upstream || (c.Attribution != "unattributed" && c.Attribution != "unknown_agent") {
			return nil
		}
		seen[c.SHA] = true
		for _, p := range c.Parents {
			if !SHA.MatchString(p) {
				return nil
			}
		}
	}
	sort.SliceStable(report.Commits, func(i, j int) bool {
		return report.Commits[i].CommittedAt.After(report.Commits[j].CommittedAt)
	})
	report.revision = Key(string(raw))
	return &report
}

// CacheID changes on report replacement without changing the public repository
// ID used for permissions and upstream classification.
func (c Client) CacheID(id string) string {
	if c.SSH != nil {
		return id + ":" + c.SSH.revision
	}
	return id
}
