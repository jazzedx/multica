//go:build linux || windows

package main

import (
	"bytes"
	"crypto/rand"
	"strings"
	"testing"
)

func TestRelayCommandsAndPipedEnrollmentCode(t *testing.T) {
	for _, name := range []string{"register", "run"} {
		cmd, rest, err := rootCmd.Find([]string{"relay", name})
		if err != nil || len(rest) != 0 || cmd.Name() != name {
			t.Fatal("missing relay command", name)
		}
	}
	code := rand.Text()
	var output bytes.Buffer
	got, err := readRelayCode(strings.NewReader(code+"\r\n"), &output)
	if err != nil || got != code || output.Len() != 0 {
		t.Fatal("piped code should be read silently")
	}
	for _, bad := range []string{"", strings.Repeat("x", 9000)} {
		if _, err := readRelayCode(strings.NewReader(bad), &output); err == nil {
			t.Fatal("expected invalid input to fail")
		}
	}
}
