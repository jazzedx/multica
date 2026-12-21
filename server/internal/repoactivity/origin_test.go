package repoactivity

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func originAt(hour, minute int) time.Time {
	return time.Date(2026, 3, 4, hour, minute, 0, 0, time.UTC)
}

func resetCompareCache(t *testing.T) {
	t.Helper()
	pushCompares.mu.Lock()
	pushCompares.entries = map[string]compareEntry{}
	pushCompares.mu.Unlock()
}

func TestOriginClassify(t *testing.T) {
	const (
		pushed  = "3"
		tip     = "2"
		outside = "4"
	)
	pushWindow := TaskWindow{Start: originAt(10, 0), End: originAt(11, 0)}
	var evidence OriginEvidence
	evidence.AddWindow("  Alice  ", TaskWindow{Start: originAt(14, 0), End: originAt(15, 0)})
	evidence.AddPush("aaaaaaa", "bbbbbbb", pushWindow)
	evidence.Pushes[0].Commits = map[string]bool{strings.Repeat(pushed, 40): true, strings.Repeat(tip, 40): true}

	commit := func(digit, author string, at time.Time, ai bool) Commit {
		return Commit{SHA: strings.Repeat(digit, 40), Author: author, CommittedAt: at, AICoAuthored: ai}
	}
	cases := []struct {
		name   string
		c      Commit
		e      OriginEvidence
		origin string
	}{
		{"in pushed range during the task", commit(pushed, "Bob", originAt(10, 30), false), evidence, OriginMultica},
		{"the echoed tip", commit(tip, "Bob", originAt(10, 30), false), evidence, OriginMultica},
		{"inside the start slack", commit(pushed, "Bob", originAt(9, 50), false), evidence, OriginMultica},
		{"inside the end slack", commit(pushed, "Bob", originAt(11, 15), false), evidence, OriginMultica},
		{"pushed before the slack", commit(pushed, "Bob", originAt(9, 49), false), evidence, OriginOther},
		{"pushed after the slack", commit(pushed, "Bob", originAt(11, 16), false), evidence, OriginOther},
		{"not in the pushed range", commit(outside, "Bob", originAt(10, 30), false), evidence, OriginOther},
		{"same-named member's task running, case and space insensitive", commit(outside, "alice", originAt(14, 30), false), evidence, OriginMulticaInferred},
		{"another author during that task", commit(outside, "Bob", originAt(14, 30), false), evidence, OriginOther},
		{"member task running, but pushed by the agent first", commit(pushed, "alice", originAt(10, 30), false), evidence, OriginMultica},
		{"AI trailer without a task", commit(outside, "Bob", originAt(12, 0), true), evidence, OriginAiOutside},
		{"AI trailer while a same-named member's task ran", commit(outside, "Alice", originAt(14, 30), true), evidence, OriginMulticaInferred},
		{"plain commit", commit(outside, "Bob", originAt(12, 0), false), evidence, OriginOther},
		{"no evidence at all", commit(pushed, "Alice", originAt(10, 30), false), OriginEvidence{}, OriginOther},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := tc.e.Classify(tc.c); got != tc.origin {
				t.Fatalf("Classify = %q, want %q", got, tc.origin)
			}
		})
	}
}

func TestOriginApply(t *testing.T) {
	pushed := strings.Repeat("3", 40)
	var evidence OriginEvidence
	evidence.AddWindow("Alice", TaskWindow{Start: originAt(14, 0), End: originAt(15, 0)})
	evidence.Pushes = []PushRange{{Old: "aaaaaaa", New: "bbbbbbb", Window: TaskWindow{Start: originAt(10, 0), End: originAt(11, 0)}}}
	evidence.Pushes[0].Commits = map[string]bool{pushed: true}
	h := History{Commits: []Commit{
		{SHA: pushed, Author: "Bob", CommittedAt: originAt(10, 30), Parents: []string{"p1", "p2"}},
		{SHA: strings.Repeat("a", 40), Author: "Alice", CommittedAt: originAt(14, 30)},
		{SHA: strings.Repeat("f", 40), Author: "Bob", CommittedAt: originAt(12, 0), AICoAuthored: true},
		{SHA: strings.Repeat("e", 40), Author: "Upstream", CommittedAt: originAt(10, 30), Upstream: true},
	}, Merges: []Merge{
		{Number: 1, SHA: pushed, Author: "bob-login", MergedAt: originAt(10, 30)},
		{Number: 2, SHA: strings.Repeat("9", 40), Author: "bob-login", MergedAt: originAt(10, 30)},
		{Number: 3, Author: "bob-login"},
	}}
	evidence.Apply(&h)
	for i, origin := range []string{OriginMultica, OriginMulticaInferred, OriginAiOutside, ""} {
		if h.Commits[i].Origin != origin {
			t.Errorf("commit %d origin = %q, want %q", i, h.Commits[i].Origin, origin)
		}
	}
	// A merge row takes its landing commit's origin; one whose landing commit
	// is not listed is classified from the hash and merge time, and an open
	// pull has neither.
	for i, origin := range []string{OriginMultica, OriginOther, OriginOther} {
		if h.Merges[i].Origin != origin {
			t.Errorf("merge %d origin = %q, want %q", i, h.Merges[i].Origin, origin)
		}
	}
	// The row carries the trailer fact the archive keeps; the origin is on
	// the row too, but it is never what the archive restores classification
	// from.
	raw, err := json.Marshal(h.Commits[2])
	if err != nil || !strings.Contains(string(raw), `"ai_co_authored":true`) || !strings.Contains(string(raw), `"origin":"ai_outside"`) {
		t.Fatalf("commit JSON = %s (%v)", raw, err)
	}
}

func TestOriginExpandPushes(t *testing.T) {
	resetCompareCache(t)
	pushed, tip := strings.Repeat("3", 40), strings.Repeat("b", 40)
	window := TaskWindow{Start: originAt(10, 0), End: originAt(11, 0)}
	var calls atomic.Int32
	s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		switch r.URL.Path {
		case "/compare/aaaaaaa...bbbbbbb":
			fmt.Fprintf(w, `{"commits":[{"sha":%q},{"sha":%q}]}`, pushed, tip)
		case "/compare/7777777...ccccccc":
			// A rewritten branch: the host no longer knows the old tip.
			http.NotFound(w, r)
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer s.Close()
	pushes := func() []PushRange {
		return []PushRange{
			{Old: "aaaaaaa", New: "bbbbbbb", Window: window},
			{Old: "7777777", New: "ccccccc", Window: window},
			{Old: "0000000", New: "ddddddd", Window: TaskWindow{Start: originAt(20, 0), End: originAt(21, 0)}},
			{Old: "aaaaaaa", New: "bbbbbbb", Window: window},
		}
	}
	c := Client{Provider: "gitea", Base: s.URL}
	relevant := func(w TaskWindow) bool { return w == window }
	assert := func(ranges []PushRange, stage string) {
		t.Helper()
		if !ranges[0].Commits[pushed] || !ranges[3].Commits[pushed] {
			t.Errorf("%s: the expanded range does not contain the pushed commit", stage)
		}
		// A duplicate range in the same window shares the one expansion.
		for _, i := range []int{1, 2} {
			if len(ranges[i].Commits) != 1 || !ranges[i].Commits[ranges[i].New] {
				t.Errorf("%s: range %d must keep its tip only, got %v", stage, i, ranges[i].Commits)
			}
		}
	}
	first := pushes()
	c.ExpandPushes(context.Background(), "repo-1", first, relevant)
	if calls.Load() != 2 {
		t.Fatalf("host calls = %d, want 2 (the irrelevant range is not asked)", calls.Load())
	}
	assert(first, "first")
	// The same ranges in the same repository are served from the cache, and
	// so is the host's refusal.
	second := pushes()
	c.ExpandPushes(context.Background(), "repo-1", second, relevant)
	if calls.Load() != 2 {
		t.Fatalf("host calls after a cached expand = %d, want 2", calls.Load())
	}
	assert(second, "second")
	// Another repository asks again: ranges are per repository.
	c.ExpandPushes(context.Background(), "repo-2", pushes(), relevant)
	if calls.Load() != 4 {
		t.Fatalf("host calls for another repository = %d, want 4", calls.Load())
	}
	// A client that cannot read the host, or a cancelled window, keeps tips.
	calls.Store(0)
	(Client{Provider: "ssh"}).ExpandPushes(context.Background(), "repo-3", pushes(), relevant)
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	c.ExpandPushes(cancelled, "repo-4", pushes(), relevant)
	if calls.Load() != 0 {
		t.Fatalf("host calls = %d, want 0", calls.Load())
	}
	// A tip-only range still confirms its tip: `git push` echoes an
	// abbreviated hash, so the tip is matched by its prefix.
	var evidence OriginEvidence
	evidence.AddPush("aaaaaaa", "bbbbbbb", window)
	(Client{Provider: "ssh"}).ExpandPushes(context.Background(), "repo-3", evidence.Pushes, nil)
	if got := evidence.Classify(Commit{SHA: tip, Author: "Bob", CommittedAt: originAt(10, 30)}); got != OriginMultica {
		t.Fatalf("tip-only range origin = %q, want %q", got, OriginMultica)
	}
}

func TestOriginComparePathsPerProvider(t *testing.T) {
	resetCompareCache(t)
	sha := strings.Repeat("5", 40)
	window := TaskWindow{Start: originAt(10, 0), End: originAt(11, 0)}
	for _, tc := range []struct{ provider, path, query, body string }{
		{"gitlab", "/repository/compare", "from=aaaaaaa&to=bbbbbbb", fmt.Sprintf(`{"commits":[{"id":%q,"short_id":"5555555"}]}`, sha)},
		{"github", "/compare/aaaaaaa...bbbbbbb", "", fmt.Sprintf(`{"commits":[{"sha":%q}]}`, sha)},
		{"forgejo", "/compare/aaaaaaa...bbbbbbb", "", fmt.Sprintf(`{"commits":[{"sha":%q}]}`, sha)},
	} {
		t.Run(tc.provider, func(t *testing.T) {
			s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path != tc.path || r.URL.RawQuery != tc.query {
					t.Errorf("request %s?%s, want %s?%s", r.URL.Path, r.URL.RawQuery, tc.path, tc.query)
				}
				fmt.Fprint(w, tc.body)
			}))
			defer s.Close()
			var evidence OriginEvidence
			evidence.AddPush("aaaaaaa", "bbbbbbb", window)
			(Client{Provider: tc.provider, Base: s.URL}).ExpandPushes(context.Background(), "repo-"+tc.provider, evidence.Pushes, nil)
			if got := evidence.Classify(Commit{SHA: sha, Author: "Bob", CommittedAt: originAt(10, 30)}); got != OriginMultica {
				t.Fatalf("origin = %q, want %q", got, OriginMultica)
			}
		})
	}
}

func TestOriginCompareCacheExpiry(t *testing.T) {
	resetCompareCache(t)
	key := "repo|aaaaaaa|bbbbbbb"
	pushCompares.put(key, nil, compareRetryAfter, originAt(10, 0))
	if _, ok := pushCompares.get(key, originAt(10, 0).Add(compareRetryAfter-time.Second)); !ok {
		t.Fatal("a kept entry vanished early")
	}
	if _, ok := pushCompares.get(key, originAt(10, 0).Add(compareRetryAfter)); ok {
		t.Fatal("an expired entry was served")
	}
	// A kept result is not replaced by a later failure of the same range.
	pushCompares.put(key, []string{"a"}, compareCacheTTL, originAt(10, 0))
	pushCompares.put(key, nil, compareRetryAfter, originAt(10, 1))
	if shas, _ := pushCompares.get(key, originAt(10, 2)); len(shas) != 1 {
		t.Fatalf("a kept result was overwritten: %v", shas)
	}
	for i := 0; i < compareCacheSize+10; i++ {
		pushCompares.put(fmt.Sprintf("%s|%d", key, i), nil, compareCacheTTL, originAt(10, 0))
	}
	pushCompares.mu.Lock()
	size := len(pushCompares.entries)
	pushCompares.mu.Unlock()
	if size > compareCacheSize {
		t.Fatalf("cache size = %d, want at most %d", size, compareCacheSize)
	}
}

func TestWireCommitAICoAuthor(t *testing.T) {
	const stamp = "2026-03-04T10:00:00Z"
	sha, parent := strings.Repeat("a", 40), strings.Repeat("b", 40)
	cases := []struct {
		name        string
		message     string
		ai          bool
		attribution string
	}{
		{"claude", "fix\n\nCo-authored-by: Claude Opus 5.5 <noreply@anthropic.com>\n", true, "unattributed"},
		{"codex, mixed case and CRLF", "fix\r\n\r\nCo-Authored-By: Codex <noreply@openai.com>\r\n", true, "unattributed"},
		{"gemini", "fix\n\nCo-authored-by: Gemini <gemini-cli@google.com>\n", true, "unattributed"},
		{"gpt", "fix\n\nco-authored-by: ChatGPT <noreply@openai.com>\n", true, "unattributed"},
		{"cursor", "fix\n\nCo-authored-by: Cursor <noreply@cursor.com>\n", true, "unattributed"},
		{"legacy agent trailer", "fix\n\nCo-authored-by: vertex-agent <dev@vertex-ai>\n", true, "unknown_agent"},
		{"human co-author", "fix\n\nCo-authored-by: Alice <a@b.c>\n", false, "unattributed"},
		{"human co-author, AI named in the subject", "Install aider\n\nCo-authored-by: Alice <a@b.c>\n", false, "unattributed"},
		{"AI named outside a trailer line", "fix\n\nGenerated with Claude Code\n\nCo-authored-by: Alice <a@b.c>\n", false, "unattributed"},
		{"AI named in a sign-off only", "fix\n\nSigned-off-by: Claude <c@d.e>\n", false, "unattributed"},
		{"no trailers", "fix", false, "unattributed"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			github := fmt.Sprintf(`{"sha":%q,"parents":[{"sha":%q}],"commit":{"author":{"name":"A"},"committer":{"date":%q},"message":%q}}`, sha, parent, stamp, tc.message)
			gitlab := fmt.Sprintf(`{"id":%q,"parent_ids":[%q],"author_name":"A","committed_date":%q,"message":%q}`, sha, parent, stamp, tc.message)
			for provider, row := range map[string]string{"github": github, "gitlab": gitlab} {
				var wire wireCommit
				if err := json.Unmarshal([]byte(row), &wire); err != nil {
					t.Fatal(err)
				}
				v, err := wire.commit(provider)
				if err != nil || v.AICoAuthored != tc.ai || v.Attribution != tc.attribution {
					t.Errorf("%s: AICoAuthored = %v, attribution = %q (err=%v); want %v, %q", provider, v.AICoAuthored, v.Attribution, err, tc.ai, tc.attribution)
				}
			}
		})
	}
}
