package agent

import (
	"encoding/json"
	"log/slog"
	"strings"
	"testing"
)

func TestCodexDraftOnlyRejectsToolsAndUsesReadOnlyThread(t *testing.T) {
	c, fs, _ := newTestCodexClient(t)
	c.cfg.CodexDraftOnly = true
	wait := drainRPCScript(t, c, fs, []rpcResponse{{
		method: "thread/start", result: json.RawMessage(`{"thread":{"id":"draft"}}`), assertFn: func(t *testing.T, p map[string]any) {
			if p["sandbox"] != "read-only" || p["approvalPolicy"] != "never" || p["includeApplyPatchTool"] != false {
				t.Errorf("draft thread permissions: %#v", p)
			}
		},
	}})
	_, _, err := c.startOrResumeThread(t.Context(), ExecOptions{}, slog.Default())
	wait()
	if err != nil {
		t.Fatal(err)
	}
	c.handleLine(`{"jsonrpc":"2.0","id":7,"method":"item/commandExecution/requestApproval","params":{}}`)
	lines := fs.Lines()
	if len(lines) != 2 || !strings.Contains(lines[1], `"error"`) || strings.Contains(lines[1], "accept") {
		t.Fatalf("unexpected approval response %v", lines)
	}
}
