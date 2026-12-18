package runfast

import (
	"encoding/json"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestParseFields(t *testing.T) {
	all := []string{FieldIssue, FieldComments, FieldProject, FieldWorkflow}
	tests := []struct {
		name    string
		raw     string
		want    []string
		wantErr bool
	}{
		{name: "empty selects all", raw: "", want: all},
		{name: "single", raw: "comments", want: []string{FieldComments}},
		{name: "fixed order", raw: "workflow,issue", want: []string{FieldIssue, FieldWorkflow}},
		{name: "dedup and trim", raw: " comments , issue, comments ", want: []string{FieldIssue, FieldComments}},
		{name: "empty token", raw: "issue,,comments", wantErr: true},
		{name: "whitespace token", raw: "issue, ,comments", wantErr: true},
		{name: "only comma", raw: ",", wantErr: true},
		{name: "unknown", raw: "issue,bogus", wantErr: true},
		{name: "only whitespace", raw: "   ", wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := ParseFields(tt.raw)
			if tt.wantErr {
				if err == nil {
					t.Fatalf("ParseFields(%q) = %v, want error", tt.raw, got)
				}
				return
			}
			if err != nil {
				t.Fatalf("ParseFields(%q): %v", tt.raw, err)
			}
			if strings.Join(got, ",") != strings.Join(tt.want, ",") {
				t.Fatalf("ParseFields(%q) = %v, want %v", tt.raw, got, tt.want)
			}
		})
	}
}

func TestParseCommentLimit(t *testing.T) {
	valid := map[string]int{"": 20, "1": 1, "20": 20, "100": 100}
	for raw, want := range valid {
		got, err := ParseCommentLimit(raw)
		if err != nil || got != want {
			t.Fatalf("ParseCommentLimit(%q) = %d, %v; want %d, nil", raw, got, err, want)
		}
	}
	for _, raw := range []string{"0", "101", "-1", "abc", "20.5", " "} {
		if _, err := ParseCommentLimit(raw); err == nil {
			t.Fatalf("ParseCommentLimit(%q) succeeded, want error", raw)
		}
	}
}

func TestTruncateUTF8(t *testing.T) {
	if got, truncated := TruncateUTF8("hello", 10); got != "hello" || truncated {
		t.Fatalf("short = %q, %v", got, truncated)
	}
	if got, truncated := TruncateUTF8("hello", 5); got != "hello" || truncated {
		t.Fatalf("exact = %q, %v", got, truncated)
	}
	if got, truncated := TruncateUTF8("hello world", 8); got != "hello…" || !truncated {
		t.Fatalf("ascii truncate = %q, %v", got, truncated)
	}
	// CJK: each rune is 3 bytes. max=8 leaves a 5-byte prefix budget, so only
	// the first 3-byte rune fits before the 3-byte ellipsis.
	got, truncated := TruncateUTF8("中中中", 8)
	if !truncated || got != "中…" || len(got) > 8 || !utf8.ValidString(got) {
		t.Fatalf("cjk truncate = %q (len %d), truncated=%v", got, len(got), truncated)
	}
	// Ellipsis-only when max fits just the marker.
	if got, truncated := TruncateUTF8("abcdef", 3); got != "…" || !truncated {
		t.Fatalf("ellipsis only = %q, %v", got, truncated)
	}
	// Edge: budget too small for the marker never splits a rune.
	if got, truncated := TruncateUTF8("abcdef", 2); got != "ab" || !truncated {
		t.Fatalf("tiny budget = %q, %v", got, truncated)
	}
	if got, truncated := TruncateUTF8("中中中", 2); got != "" || !truncated {
		t.Fatalf("tiny cjk budget = %q, %v", got, truncated)
	}
}

func TestExcerpt(t *testing.T) {
	if got, truncated := Excerpt("  a\n\n b\t c  ", 400); got != "a b c" || truncated {
		t.Fatalf("collapse = %q, %v", got, truncated)
	}
	if got, truncated := Excerpt("  \n\t ", 400); got != "" || truncated {
		t.Fatalf("blank = %q, %v", got, truncated)
	}
	exact := strings.Repeat("a", 400)
	if got, truncated := Excerpt(exact, 400); got != exact || truncated {
		t.Fatalf("exact length truncated: len=%d truncated=%v", len(got), truncated)
	}
	long := strings.Repeat("a", 500)
	got, truncated := Excerpt(long, 400)
	if !truncated || len(got) != 400 || !strings.HasSuffix(got, "…") {
		t.Fatalf("long excerpt len=%d truncated=%v suffix=%q", len(got), truncated, got[len(got)-3:])
	}
	// CJK content must truncate on a rune boundary and count the ellipsis.
	cjk := strings.Repeat("中", 200)
	got, truncated = Excerpt(cjk, 400)
	if !truncated || !utf8.ValidString(got) || len(got) > 400 || !strings.HasSuffix(got, "…") {
		t.Fatalf("cjk excerpt valid=%v len=%d truncated=%v", utf8.ValidString(got), len(got), truncated)
	}
	if strings.ContainsRune(got[:len(got)-3], utf8.RuneError) {
		t.Fatalf("cjk excerpt contains replacement rune")
	}
}

func TestApplyRootBudget(t *testing.T) {
	roots := []ContextCommentRoot{
		{ID: "a", Excerpt: strings.Repeat("a", 10)},
		{ID: "b", Excerpt: strings.Repeat("b", 10)},
		{ID: "c", Excerpt: strings.Repeat("c", 10)},
	}
	if truncated := ApplyRootBudget(roots, 30); truncated {
		t.Fatal("exact budget reported truncation")
	}
	if roots[0].Excerpt == "" || roots[0].ExcerptTruncated {
		t.Fatalf("exact budget mutated root a: %+v", roots[0])
	}

	roots = []ContextCommentRoot{
		{ID: "a", Excerpt: strings.Repeat("a", 10)},
		{ID: "b", Excerpt: strings.Repeat("b", 10)},
		{ID: "c", Excerpt: strings.Repeat("c", 10)},
	}
	if truncated := ApplyRootBudget(roots, 25); !truncated {
		t.Fatal("over budget did not report truncation")
	}
	if roots[0].Excerpt != "" || !roots[0].ExcerptTruncated {
		t.Fatalf("oldest root not cleared: %+v", roots[0])
	}
	if roots[1].Excerpt != strings.Repeat("b", 10) || roots[1].ExcerptTruncated {
		t.Fatalf("second root unexpectedly cleared: %+v", roots[1])
	}
	if roots[2].Excerpt != strings.Repeat("c", 10) || roots[2].ExcerptTruncated {
		t.Fatalf("newest root unexpectedly cleared: %+v", roots[2])
	}

	roots = []ContextCommentRoot{
		{ID: "a", Excerpt: strings.Repeat("a", 10)},
		{ID: "b", Excerpt: strings.Repeat("b", 10)},
		{ID: "c", Excerpt: strings.Repeat("c", 10)},
	}
	if truncated := ApplyRootBudget(roots, 10); !truncated {
		t.Fatal("tight budget did not report truncation")
	}
	if roots[0].Excerpt != "" || roots[1].Excerpt != "" || roots[2].Excerpt != strings.Repeat("c", 10) {
		t.Fatalf("tight budget roots = %+v", roots)
	}
	if !roots[0].ExcerptTruncated || !roots[1].ExcerptTruncated || roots[2].ExcerptTruncated {
		t.Fatalf("tight budget truncated flags = %+v", roots)
	}
}

func TestContextWorkflowJSONKeepsEmptyStrings(t *testing.T) {
	raw, err := json.Marshal(ContextWorkflow{
		StatusKey:     "todo",
		Instructions:  "do it",
		NextStatusKey: "",
		BackStatusKey: "",
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{`"next_status_key":""`, `"back_status_key":""`, `"instructions":""`} {
		if key == `"instructions":""` {
			continue
		}
		if !strings.Contains(string(raw), key) {
			t.Fatalf("workflow JSON %s missing %s", raw, key)
		}
	}
	if strings.Contains(string(raw), `"instructions":""`) {
		t.Fatalf("workflow JSON %s should keep provided instructions", raw)
	}
}
