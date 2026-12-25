package repoactivity

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestSSHReportValidation(t *testing.T) {
	dir := t.TempDir()
	id := strings.Repeat("b", 32)
	path := filepath.Join(dir, id+".json")
	now := time.Now().UTC()
	row := Commit{
		SHA: strings.Repeat("c", 40), Author: "First", CommittedAt: now,
		Additions: new(5), Deletions: new(0), Attribution: "unattributed",
	}
	publish := func(rows ...Commit) {
		t.Helper()
		raw, err := json.Marshal(SSHReport{RepositoryID: id, GeneratedAt: now, Commits: rows})
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, raw, 0600); err != nil {
			t.Fatal(err)
		}
	}
	publish(row)
	if LoadSSHReport(dir, id, now) == nil || LoadSSHReport(dir, id, now.Add(-time.Hour)) != nil || LoadSSHReport(dir, "../"+id, now) != nil {
		t.Fatal("invalid freshness or identity check")
	}
	if err := os.Rename(path, path+".old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(path+".old", path); err != nil {
		t.Fatal(err)
	}
	if LoadSSHReport(dir, id, now) != nil {
		t.Fatal("accepted a symlink")
	}
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	publish(row, row)
	if LoadSSHReport(dir, id, now) != nil {
		t.Fatal("accepted duplicate commits")
	}
	for _, corrupt := range []func(*Commit){
		func(c *Commit) { c.Upstream = true },
		func(c *Commit) { c.AgentID = "spoofed" },
		func(c *Commit) { c.SHA = "abbreviated" },
		func(c *Commit) { c.Additions = nil },
		func(c *Commit) { c.Deletions = new(-1) },
		func(c *Commit) { c.Parents = []string{"bad"} },
	} {
		bad := row
		corrupt(&bad)
		publish(bad)
		if LoadSSHReport(dir, id, now) != nil {
			t.Errorf("accepted invalid commit: %+v", bad)
		}
	}
}
