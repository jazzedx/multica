package platformadmin

import (
	"reflect"
	"testing"
)

func TestParseEmails(t *testing.T) {
	cases := []struct {
		name string
		raw  string
		want []string
	}{
		{"empty", "", []string{}},
		{"blanks only", " , ,, ", []string{}},
		{"trims, lower-cases and de-duplicates", " Alice@Example.com ,bob@example.com,alice@example.COM ", []string{"alice@example.com", "bob@example.com"}},
		{"keeps input order", "c@x.test,a@x.test,b@x.test", []string{"c@x.test", "a@x.test", "b@x.test"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := ParseEmails(tc.raw); !reflect.DeepEqual(got, tc.want) {
				t.Errorf("ParseEmails(%q) = %v, want %v", tc.raw, got, tc.want)
			}
		})
	}
}

func TestRootsFromIDs(t *testing.T) {
	roots := RootsFromIDs("b", "", "a", "b")
	if !roots.Has("a") || !roots.Has("b") {
		t.Error("RootsFromIDs lost an id")
	}
	if roots.Has("") || roots.Has("c") {
		t.Error("RootsFromIDs matched an id it was not given")
	}
	if got, want := roots.IDs(), []string{"a", "b"}; !reflect.DeepEqual(got, want) {
		t.Errorf("IDs() = %v, want %v (ascending)", got, want)
	}
	// A zero Roots is usable and matches nobody.
	var zero Roots
	if zero.Has("a") || len(zero.IDs()) != 0 {
		t.Error("zero Roots must match nobody")
	}
}

func TestEscapeLike(t *testing.T) {
	cases := map[string]string{
		"plain":      "plain",
		"100%":       `100\%`,
		"a_b":        `a\_b`,
		`back\slash`: `back\\slash`,
		"%_\\":       `\%\_\\`,
	}
	for in, want := range cases {
		if got := EscapeLike(in); got != want {
			t.Errorf("EscapeLike(%q) = %q, want %q", in, got, want)
		}
	}
}
