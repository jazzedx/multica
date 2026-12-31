package runmetrics

import (
	"encoding/json"

	"github.com/multica-ai/multica/server/pkg/runoutcome"
)

// CleanRuns also protects newer clients printing reports saved before the
// server started filtering session handles and diagnostic text.
func CleanRuns(rows []map[string]any) {
	for _, row := range rows {
		outcome, ok := row["outcome"].(map[string]any)
		if ok {
			cleanProjection(outcome)
			if d, ok := outcome["diagnostics"].(*runoutcome.Diagnostics); ok {
				if _, hasError := row["error"].(string); hasError {
					row["error"] = DiagnosticSummary(d, "")
				}
			}
		}
		if result, ok := row["result"].(map[string]any); ok {
			delete(result, "requested_session_id")
			delete(result, "actual_session_id")
			delete(result, "session_id")
			delete(result, "retired_session_id")
			if _, ok := result["outcome"]; ok {
				result["outcome"] = outcome
			}
		}
		for _, m := range []map[string]any{row, outcome} {
			delete(m, "requested_session_id")
			delete(m, "actual_session_id")
			if s, ok := m["stop_reason"].(string); ok && safe(s, codePattern) == "" {
				m["stop_reason"] = "unknown"
			}
			if s, ok := m["stop_reason_class"].(string); ok && oneOf(s, "completed", "output_limit", "cancelled", "interrupted", "error", "unreported", "unknown") == "" {
				m["stop_reason_class"] = "unknown"
			}
		}
	}
}

func cleanProjection(m map[string]any) {
	if value, ok := m["diagnostics"]; ok {
		var d runoutcome.Diagnostics
		encoded, _ := json.Marshal(value)
		if json.Unmarshal(encoded, &d) == nil {
			m["diagnostics"] = CleanDiagnostics(&d, d.SystemErrorCode != "" && d.Operation != "")
		} else {
			delete(m, "diagnostics")
		}
	}
	for _, k := range []string{"model", "reported_model", "turn_id", "resume_reason", "limit_source"} {
		if value, ok := m[k].(string); ok {
			m[k] = safe(value, namePattern)
		}
	}
}
