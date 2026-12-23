package runfast

import (
	"crypto/sha256"
	"encoding/hex"
	"testing"
)

func TestStablePrefixDigestDefinition(t *testing.T) {
	brief := "# Multica Agent Runtime\n## Skills\n- pr-review\n"
	sum := sha256.Sum256([]byte("runfast.stable_prefix.v1\x00" + brief))
	want := hex.EncodeToString(sum[:])[:12]

	got := StablePrefixDigest(brief)
	if got != want {
		t.Fatalf("StablePrefixDigest() = %q, want %q", got, want)
	}
	if len(got) != 12 {
		t.Fatalf("digest length = %d, want 12", len(got))
	}
}

func TestStablePrefixDigestChangesWithBrief(t *testing.T) {
	base := "# Brief\nline\n"
	digest := StablePrefixDigest(base)
	for i := 0; i < len(base); i++ {
		mutated := base[:i] + "X" + base[i+1:]
		if StablePrefixDigest(mutated) == digest {
			t.Fatalf("digest unchanged after mutating byte %d", i)
		}
	}
}

func TestStablePrefixDigestEmptyBrief(t *testing.T) {
	sum := sha256.Sum256([]byte("runfast.stable_prefix.v1\x00"))
	want := hex.EncodeToString(sum[:])[:12]
	if got := StablePrefixDigest(""); got != want {
		t.Fatalf("StablePrefixDigest(\"\") = %q, want %q", got, want)
	}
}

func TestStablePrefixBytes(t *testing.T) {
	cases := map[string]int{
		"":          0,
		"abc":       3,
		"中文":        6,
		"a中b\n":     6,
		stringsN(7): 7,
	}
	for input, want := range cases {
		if got := StablePrefixBytes(input); got != want {
			t.Fatalf("StablePrefixBytes(%q) = %d, want %d", input, got, want)
		}
	}
}

func stringsN(n int) string {
	b := make([]byte, n)
	for i := range b {
		b[i] = 'a'
	}
	return string(b)
}
