package welink

import (
	"strings"
	"testing"
)

func TestNotificationMessageFormat(t *testing.T) {
	blocked := BlockedTaskMessage("VTX-414", "平台看板数据缺失", "https://vertex-harness.poissonsoft.com/")
	if blocked.Title != "【Multica通知】您有一条阻塞任务" {
		t.Errorf("blocked title = %q", blocked.Title)
	}
	if blocked.Content != "任务 VTX-414 · 平台看板数据缺失\n详细请访问: https://vertex-harness.poissonsoft.com" {
		t.Errorf("blocked content = %q", blocked.Content)
	}

	// Task number omitted when absent.
	noNumber := BlockedTaskMessage("", "仅标题", "")
	if noNumber.Content != "仅标题" {
		t.Errorf("no-number content = %q", noNumber.Content)
	}

	// Unknown events fall back to the generic 通知 label.
	generic := NotificationMessage("other", nil, "https://app.example.test")
	if generic.Title != "【Multica通知】您有一条通知" {
		t.Errorf("generic title = %q", generic.Title)
	}
	if generic.Content != "详细请访问: https://app.example.test" {
		t.Errorf("generic content = %q", generic.Content)
	}
	if !strings.Contains(BaseURLFromLink("https://vertex-harness.poissonsoft.com/ws/boards?view=ops"), "vertex-harness") {
		t.Errorf("BaseURLFromLink failed: %q", BaseURLFromLink("https://vertex-harness.poissonsoft.com/ws/boards?view=ops"))
	}
	if got := BaseURLFromLink("/relative/path"); got != "" {
		t.Errorf("relative link base = %q, want empty", got)
	}
}
