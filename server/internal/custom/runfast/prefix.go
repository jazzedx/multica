package runfast

import (
	"crypto/sha256"
	"encoding/hex"
)

// StablePrefixDomain separates the stable-prefix digest from every other
// fingerprint taken over the managed runtime brief.
const StablePrefixDomain = "runfast.stable_prefix.v1\x00"

// StablePrefixDigest fingerprints the managed runtime brief the daemon hands
// the runtime. It depends only on the brief text: task prompts, sources,
// timestamps and workdir paths must never enter the input.
func StablePrefixDigest(brief string) string {
	sum := sha256.Sum256([]byte(StablePrefixDomain + brief))
	return hex.EncodeToString(sum[:])[:12]
}

// StablePrefixBytes is the byte length of the managed runtime brief.
func StablePrefixBytes(brief string) int {
	return len(brief)
}
