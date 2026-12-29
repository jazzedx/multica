package welink

import (
	"strings"
	"testing"
)

func TestNotificationMessageFormat(t *testing.T) {
	blocked := BlockedTaskMessage("测试工作区", "VTX-414", "平台看板数据缺失", "https://vertex-harness.poissonsoft.com/")
	if blocked.Title != "【Multica通知】您有一条阻塞任务" {
		t.Errorf("blocked title = %q", blocked.Title)
	}
	if blocked.Content != "测试工作区 · 任务 VTX-414 · 平台看板数据缺失\n详细请访问: https://vertex-harness.poissonsoft.com" {
		t.Errorf("blocked content = %q", blocked.Content)
	}

	// Task number omitted when absent.
	noNumber := BlockedTaskMessage("测试工作区", "", "仅标题", "")
	if noNumber.Content != "测试工作区 · 仅标题" {
		t.Errorf("no-number content = %q", noNumber.Content)
	}

	// Unknown events fall back to the generic 通知 label.
	if got := EventLabel("other"); got != "通知" {
		t.Errorf("unknown event label = %q, want 通知", got)
	}
	if !strings.Contains(BaseURLFromLink("https://vertex-harness.poissonsoft.com/ws/boards?view=ops"), "vertex-harness") {
		t.Errorf("BaseURLFromLink failed: %q", BaseURLFromLink("https://vertex-harness.poissonsoft.com/ws/boards?view=ops"))
	}
	if got := BaseURLFromLink("/relative/path"); got != "" {
		t.Errorf("relative link base = %q, want empty", got)
	}
}
