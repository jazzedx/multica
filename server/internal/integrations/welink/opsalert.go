package welink

import (
	"fmt"
	"strings"

	"github.com/multica-ai/multica/server/internal/serverconn"
)

// This file evaluates the operations board's alert rules server-side so a
// sampled server can write ops_alert notifications to the WeLink queue even
// when nobody has the board open. The thresholds and the business-service
// keyword list mirror packages/views/boards/ops-board/ops-board-model.ts; if
// the board's rules change the two must stay in step (or the board should own
// the rule and this file only translate it).

// OpsAlertMessage builds the notification-center card for one ops alert from
// the event's catalog template: the scene line names the ops board, the alert
// title/content follow, and the card ends with the app home link. VTX-410 B
// strong-reminder decision: while the Xiaowei strong reminder permission is not
// granted (StrongReminder false), a critical alert falls back to the
// notification center with an explanatory line. StrongReminder flips that note
// off once the Xiaowei channel is approved.
func OpsAlertMessage(cfg Config, workspaceName, serverName string, alert OpsAlert, urlPath string) Message {
	def, _ := LookupEvent(EventOpsAlert)
	detail := alert.Content
	if alert.Level == LevelCritical && !cfg.StrongReminder {
		detail = detail + "\n" + criticalFallbackNote
	}
	msg := RenderTemplate(def, map[string]string{
		"工作区": workspaceName,
		"场景":  OpsBoardScene,
		"对象":  serverName,
		"告警项": alert.Title,
		"明细":  detail,
		"站点":  BaseURLFromLink(urlPath),
	})
	msg.URLPath = urlPath
	return msg
}

// OpsAlert is one alert produced from a server sample.
type OpsAlert struct {
	Key     string // stable identity within the server, used for dedupe
	Level   string // critical / warning
	Title   string // short card title
	Content string // detail line
}

var opsBusinessKeywords = []string{
	"docker", "containerd", "nginx", "postgresql", "redis",
	"multica", "vgk", "node", "pm2", "gitea", "gitlab",
}

var opsThresholds = struct {
	warn float64
	bad  float64
}{warn: 80, bad: 90}

func isPseudoMount(mount string) bool {
	return strings.HasPrefix(mount, "/dev") ||
		strings.HasPrefix(mount, "/run") ||
		strings.HasPrefix(mount, "/sys") ||
		strings.HasPrefix(mount, "/proc") ||
		strings.HasPrefix(mount, "/snap") ||
		strings.Contains(mount, "/docker/") ||
		strings.Contains(mount, "/containerd/") ||
		strings.Contains(mount, "/overlay")
}

func isBusinessService(name string) bool {
	lower := strings.ToLower(name)
	for _, keyword := range opsBusinessKeywords {
		if strings.Contains(lower, keyword) {
			return true
		}
	}
	return false
}

func usagePercent(used, total int64) (float64, bool) {
	if total <= 0 {
		return 0, false
	}
	return float64(used) * 100 / float64(total), true
}

// opsResourceLevel maps a resource utilisation to a policy level.
func opsResourceLevel(pct float64) string {
	if pct > opsThresholds.bad {
		return LevelCritical
	}
	if pct > opsThresholds.warn {
		return LevelWarning
	}
	return ""
}

// EvaluateSample turns one server sample into the alerts the operations board
// would show. Server-side alerts carry the same meanings: an unusable sample is
// critical, a stale one (lost) is critical, a failed business service is
// critical, resource pressure is critical above 90% and warning above 80%.
func EvaluateSample(serverName string, sample serverconn.Sample) []OpsAlert {
	if serverName == "" {
		serverName = "server"
	}
	usable := sample.Status == "available" || sample.Status == "partial"
	stale := sample.Status == "stale"

	var alerts []OpsAlert
	if !usable && !stale {
		reason := sample.Reason
		if reason == "" {
			reason = "connection_failed"
		}
		alerts = append(alerts, OpsAlert{
			Key:     "sample_failed",
			Level:   LevelCritical,
			Title:   fmt.Sprintf("%s 无法采样", serverName),
			Content: fmt.Sprintf("采集失败：%s", reason),
		})
	}
	if stale {
		reason := sample.Reason
		if reason == "" {
			reason = "unknown"
		}
		alerts = append(alerts, OpsAlert{
			Key:     "stale",
			Level:   LevelCritical,
			Title:   fmt.Sprintf("%s 数据已过期", serverName),
			Content: fmt.Sprintf("最近一次采样失败：%s", reason),
		})
	}
	for _, svc := range sample.Services {
		if svc.State == "failed" && isBusinessService(svc.Name) {
			alerts = append(alerts, OpsAlert{
				Key:     "biz_failed:" + svc.Name,
				Level:   LevelCritical,
				Title:   fmt.Sprintf("%s 业务服务异常", serverName),
				Content: fmt.Sprintf("服务 %s 状态 failed", svc.Name),
			})
		}
	}
	if sample.CPU != nil {
		if level := opsResourceLevel(*sample.CPU); level != "" {
			alerts = append(alerts, OpsAlert{
				Key:     "cpu",
				Level:   level,
				Title:   fmt.Sprintf("%s CPU 使用率过高", serverName),
				Content: fmt.Sprintf("CPU %.0f%%", *sample.CPU),
			})
		}
	}
	if sample.Memory != nil {
		if pct, ok := usagePercent(sample.Memory.Used, sample.Memory.Total); ok {
			if level := opsResourceLevel(pct); level != "" {
				alerts = append(alerts, OpsAlert{
					Key:     "memory",
					Level:   level,
					Title:   fmt.Sprintf("%s 内存使用率过高", serverName),
					Content: fmt.Sprintf("内存 %.0f%%", pct),
				})
			}
		}
	}
	for _, disk := range sample.Storage {
		if isPseudoMount(disk.Mount) {
			continue
		}
		pct, ok := usagePercent(disk.Used, disk.Total)
		if !ok {
			continue
		}
		if level := opsResourceLevel(pct); level != "" {
			alerts = append(alerts, OpsAlert{
				Key:     "disk:" + disk.Mount,
				Level:   level,
				Title:   fmt.Sprintf("%s 磁盘使用率过高", serverName),
				Content: fmt.Sprintf("挂载点 %s 已用 %.0f%%", disk.Mount, pct),
			})
		}
	}
	return alerts
}
