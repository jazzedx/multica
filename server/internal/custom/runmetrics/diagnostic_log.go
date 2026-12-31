package runmetrics

import (
	"context"
	"errors"
	"log/slog"
	"strings"

	"github.com/multica-ai/multica/server/pkg/redact"
)

// The helper's raw stdout can include serialized configuration. Keep the
// typed failure for internal diagnosis, but log only the failed operation
// and process code. Preserve the logger's pre-bound task metadata.
type preparationLog struct{ slog.Handler }

func PreparationLogger(log *slog.Logger) *slog.Logger {
	if log == nil {
		return nil
	}
	return slog.New(preparationLog{log.Handler()})
}

func (h preparationLog) Handle(ctx context.Context, r slog.Record) error {
	safeRecord := slog.NewRecord(r.Time, r.Level, redact.Text(r.Message), r.PC)
	r.Attrs(func(a slog.Attr) bool {
		switch a.Key {
		case "source", "action", "exit_code", "duration", "elapsed", "attempt", "pid":
			safeRecord.AddAttrs(a)
		}
		return true
	})
	return h.Handler.Handle(ctx, safeRecord)
}

// CheckoutMessage accepts the daemon's verified relay refusal stage. An
// unqualified HTTP status alone is never evidence of a member permission.
func CheckoutMessage(message, stage string) string {
	code := classifyError(errors.New(message), "read_repository")
	if stage == "upstream_permission" && (strings.Contains(message, "403") || strings.Contains(message, "401")) {
		code = "REPOSITORY_READ_DENIED"
	}
	switch code {
	case "CERTIFICATE_UNTRUSTED", "SEC_E_UNTRUSTED_ROOT", "REPOSITORY_READ_DENIED", "REPOSITORY_WRITE_DENIED":
		return code + " " + explanations[code]
	}
	if stage != "" {
		return "The repository request was refused."
	}
	return redact.Text(message)
}
