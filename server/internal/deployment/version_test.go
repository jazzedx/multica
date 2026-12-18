package deployment

import (
	"errors"
	"testing"
)

func TestParseVersionValid(t *testing.T) {
	cases := []struct {
		in   string
		want Version
	}{
		{"v0.12.1", Version{YearOffset: 0, Month: 12, Seq: 1}},
		{"v1.1.20", Version{YearOffset: 1, Month: 1, Seq: 20}},
		{"v0.1.1", Version{YearOffset: 0, Month: 1, Seq: 1}},
		{"v2.10.100", Version{YearOffset: 2, Month: 10, Seq: 100}},
	}
	for _, tc := range cases {
		got, err := ParseVersion(tc.in)
		if err != nil {
			t.Errorf("ParseVersion(%q) error = %v", tc.in, err)
			continue
		}
		if got != tc.want {
			t.Errorf("ParseVersion(%q) = %+v, want %+v", tc.in, got, tc.want)
		}
	}
}

func TestParseVersionInvalid(t *testing.T) {
	cases := []string{
		"",
		"v1.20",
		"v0.13.1",
		"v-1.1.1",
		"v1.1.0",
		"v0.012.1",
		"v0.12.01",
		"v01.2.1",
		"v0.12",
		"v0.12.1.1",
		"1.2.3",
		"v0.12.1-beta",
		" v0.12.1",
		"v0.12.1 ",
		"v0.0.1",
	}
	for _, in := range cases {
		if got, err := ParseVersion(in); err == nil {
			t.Errorf("ParseVersion(%q) = %+v, want error", in, got)
		} else if !errors.Is(err, ErrInvalidVersion) {
			t.Errorf("ParseVersion(%q) error = %v, want ErrInvalidVersion", in, err)
		}
	}
}

func TestFormatVersionAndRoundTrip(t *testing.T) {
	cases := []struct {
		yearOffset, month, seq int
		want                   string
	}{
		{0, 12, 1, "v0.12.1"},
		{1, 1, 20, "v1.1.20"},
		{0, 9, 7, "v0.9.7"},
		{3, 11, 123, "v3.11.123"},
	}
	for _, tc := range cases {
		got := FormatVersion(tc.yearOffset, tc.month, tc.seq)
		if got != tc.want {
			t.Errorf("FormatVersion(%d,%d,%d) = %q, want %q", tc.yearOffset, tc.month, tc.seq, got, tc.want)
		}
		parsed, err := ParseVersion(got)
		if err != nil {
			t.Errorf("ParseVersion(%q) error = %v", got, err)
			continue
		}
		if parsed.YearOffset != tc.yearOffset || parsed.Month != tc.month || parsed.Seq != tc.seq {
			t.Errorf("round trip of %q = %+v, want %d/%d/%d", got, parsed, tc.yearOffset, tc.month, tc.seq)
		}
		if parsed.String() != got {
			t.Errorf("Version.String() = %q, want %q", parsed.String(), got)
		}
	}
}
