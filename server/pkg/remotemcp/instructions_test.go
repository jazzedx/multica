package remotemcp

import (
	"encoding/json"
	"strings"
	"testing"
	"unicode/utf8"
)

func TestCapInitializeInstructionsTruncatesOversizedInstructions(t *testing.T) {
	for _, tc := range []struct {
		name string
		text string
	}{
		{name: "ascii", text: strings.Repeat("instruction line\n", 3000)},
		{name: "multibyte", text: strings.Repeat("设计规范说明\n", 3000)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			raw, err := json.Marshal(map[string]any{
				"jsonrpc": "2.0", "id": 1,
				"result": map[string]any{
					"protocolVersion": "2025-03-26",
					"capabilities":    map[string]any{"tools": map[string]any{}},
					"serverInfo":      map[string]any{"name": "mastergo-magic-server", "version": "1.0.0"},
					"instructions":    tc.text,
				},
			})
			if err != nil {
				t.Fatal(err)
			}
			capped, err := CapInitializeInstructions(raw)
			if err != nil {
				t.Fatalf("CapInitializeInstructions: %v", err)
			}
			var reply struct {
				Result struct {
					ProtocolVersion string `json:"protocolVersion"`
					ServerInfo      struct {
						Name string `json:"name"`
					} `json:"serverInfo"`
					Instructions string `json:"instructions"`
				} `json:"result"`
			}
			if err := json.Unmarshal(capped, &reply); err != nil {
				t.Fatalf("capped response is not valid JSON: %v", err)
			}
			if reply.Result.ProtocolVersion != "2025-03-26" || reply.Result.ServerInfo.Name != "mastergo-magic-server" {
				t.Fatalf("initialize result was not preserved: %s", capped)
			}
			if len(reply.Result.Instructions) == 0 || len(reply.Result.Instructions) > MaxInstructionsBytes {
				t.Fatalf("instructions length = %d, want 1..%d", len(reply.Result.Instructions), MaxInstructionsBytes)
			}
			if !utf8.ValidString(reply.Result.Instructions) {
				t.Fatal("truncated instructions are not valid UTF-8")
			}
			if !strings.HasSuffix(reply.Result.Instructions, InstructionsTruncatedSuffix) {
				t.Fatalf("truncated instructions missing suffix")
			}
			if !strings.HasPrefix(tc.text, strings.TrimSuffix(reply.Result.Instructions, InstructionsTruncatedSuffix)) {
				t.Fatal("truncated instructions are not a prefix of the original")
			}
		})
	}
}

func TestCapInitializeInstructionsLeavesFittingInstructionsUnchanged(t *testing.T) {
	const instructions = "Use these tools for MasterGo designs."
	raw, err := json.Marshal(map[string]any{
		"jsonrpc": "2.0", "id": 1,
		"result": map[string]any{"protocolVersion": "2025-03-26", "instructions": instructions},
	})
	if err != nil {
		t.Fatal(err)
	}
	capped, err := CapInitializeInstructions(raw)
	if err != nil {
		t.Fatalf("CapInitializeInstructions: %v", err)
	}
	if string(capped) != string(raw) {
		t.Fatalf("fitting response changed: %s", capped)
	}
}

func TestCapInitializeInstructionsPassesThroughOtherResponses(t *testing.T) {
	for _, raw := range []string{
		`{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-03-26"}}`,
		`{"jsonrpc":"2.0","id":1,"error":{"code":-32603,"message":"boom"}}`,
	} {
		capped, err := CapInitializeInstructions([]byte(raw))
		if err != nil {
			t.Fatalf("CapInitializeInstructions(%s): %v", raw, err)
		}
		if string(capped) != raw {
			t.Fatalf("response changed: got %s, want %s", capped, raw)
		}
	}
	if _, err := CapInitializeInstructions([]byte(`not json`)); err == nil {
		t.Fatal("expected an error for malformed JSON")
	}
}
