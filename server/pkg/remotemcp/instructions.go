package remotemcp

import (
	"encoding/json"
	"unicode/utf8"
)

// MaxInstructionsBytes bounds the MCP server instructions Multica forwards to
// a runtime. The MCP protocol sets no size for the initialize instructions,
// but runtimes cap how much server guidance they accept and can fail the
// connection when a server sends more (MasterGo's server returns about
// 47 KiB). Trim the field instead of passing an unloadable handshake on.
const MaxInstructionsBytes = 32 << 10

// InstructionsTruncatedSuffix marks instructions cut by
// CapInitializeInstructions.
const InstructionsTruncatedSuffix = "\n… [truncated]"

// CapInitializeInstructions trims result.instructions in a JSON-RPC
// initialize response to MaxInstructionsBytes on a UTF-8 boundary. Every
// other part of the response, and instructions that already fit, are left
// unchanged.
func CapInitializeInstructions(raw []byte) ([]byte, error) {
	var response map[string]json.RawMessage
	if err := json.Unmarshal(raw, &response); err != nil {
		return nil, err
	}
	resultRaw, ok := response["result"]
	if !ok {
		return raw, nil
	}
	var result map[string]json.RawMessage
	if err := json.Unmarshal(resultRaw, &result); err != nil {
		return nil, err
	}
	instructionsRaw, ok := result["instructions"]
	if !ok {
		return raw, nil
	}
	var instructions string
	if err := json.Unmarshal(instructionsRaw, &instructions); err != nil {
		return nil, err
	}
	if len(instructions) <= MaxInstructionsBytes {
		return raw, nil
	}
	encoded, err := json.Marshal(capInstructions(instructions))
	if err != nil {
		return nil, err
	}
	result["instructions"] = encoded
	if response["result"], err = json.Marshal(result); err != nil {
		return nil, err
	}
	return json.Marshal(response)
}

// capInstructions cuts value to leave room for the truncation suffix without
// splitting a UTF-8 sequence.
func capInstructions(value string) string {
	budget := MaxInstructionsBytes - len(InstructionsTruncatedSuffix)
	if budget <= 0 {
		return ""
	}
	cut := budget
	for cut > 0 && !utf8.RuneStart(value[cut]) {
		cut--
	}
	return value[:cut] + InstructionsTruncatedSuffix
}
