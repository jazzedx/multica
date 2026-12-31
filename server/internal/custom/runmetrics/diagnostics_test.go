package runmetrics

import (
	"bytes"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/pkg/runoutcome"
)

func TestDiagnosticPrivacyAndCode(t *testing.T) {
	for _, tc := range []struct{ input, code, op string }{
		{"stat C:\\Users\\hidden\\multica.exe: The system cannot find the file specified.", "EXECUTABLE_NOT_FOUND", "resolve_executable"},
		{"[WinError 5] Access is denied", "WINERROR_5", "prepare_environment"},
		{"[WinError 50] operation is not supported", "UNKNOWN", "prepare_environment"},
		{"git fetch SEC_E_UNTRUSTED_ROOT: hidden", "SEC_E_UNTRUSTED_ROOT", "verify_certificate"},
		{"x509: certificate signed by unknown authority", "CERTIFICATE_UNTRUSTED", "verify_certificate"},
		{"GitLab git fetch error 403", "REPOSITORY_READ_DENIED", "read_repository"},
		{"repository write access denied", "REPOSITORY_WRITE_DENIED", "write_repository"},
		{"HTTP status 403", "UNKNOWN", "prepare_environment"},
	} {
		d := NewDiagnostics(errors.New(tc.input+" authorization=hidden"), "environment", "prepare_environment", "", "")
		if d.Operation != tc.op || d.SystemErrorCode != tc.code || d.ProcessIdentity != "daemon" || d.ObservedAt == "" {
			t.Fatalf("%s -> %+v", tc.input, d)
		}
		b, _ := json.Marshal(d)
		if strings.Contains(string(b), "hidden") {
			t.Fatalf("raw error in %s", b)
		}
		public := CleanDiagnostics(d, false)
		if public.Path != "" || public.Operation != "" || public.SystemError != "" || public.ProcessIdentity != "" || public.ExitCode != nil || public.SystemErrorCode != tc.code {
			t.Fatalf("unexpected public fields %+v", public)
		}
	}
	path := &os.PathError{Op: "mkdir", Path: "/home/hidden/work", Err: os.ErrPermission}
	d := NewDiagnostics(path, "environment", "prepare_environment", "", "")
	if d.Path != "[file]" || d.Operation != "create_directory" || d.EvidenceSource != "os" || d.SystemErrorCode != "ACCESS_DENIED" {
		t.Fatalf("path facts %+v", d)
	}
	if Startup(errors.New("ordinary failure"), "", false, false) != nil {
		t.Fatal("misclassified ordinary failure")
	}
	if runtime.GOOS != "windows" {
		err := exec.Command("sh", "-c", "exit 7").Run()
		d = NewDiagnostics(err, "environment", "prepare_environment", "", "")
		if d.ExitCode == nil || *d.ExitCode != 7 || d.ProcessState != "exited" {
			t.Fatalf("exit code %+v", d)
		}
	}
}

func TestPreflightUsesResolvedPathWithoutLaunching(t *testing.T) {
	dir := t.TempDir()
	executable := filepath.Join(dir, "runner")
	marker := filepath.Join(dir, "ran")
	if err := os.WriteFile(executable, []byte("#!/bin/sh\ntouch "+marker+"\n"), 0700); err != nil {
		t.Fatal(err)
	}
	op, err := Resolve("fixture", func(command string) (string, error) {
		if command != "fixture" {
			t.Fatal(command)
		}
		return executable, nil
	})
	if err != nil || op != "stat_executable" {
		t.Fatalf("resolve %s %v", op, err)
	}
	if _, err := os.Stat(marker); !os.IsNotExist(err) {
		t.Fatal("preflight ran the custom command")
	}
	if CheckDirectory(dir) != nil || CheckDirectory(executable) == nil || CheckDirectory(marker) == nil {
		t.Fatal("directory preflight")
	}
	if _, err := Resolve(dir, exec.LookPath); err == nil {
		t.Fatal("directory accepted as executable")
	}
	if _, err := Resolve(marker, exec.LookPath); err == nil {
		t.Fatal("missing executable accepted")
	}
	d := NewDiagnostics(errors.New("no such file"), "preflight", "resolve_executable", executable, "")
	if Versioned(*d, "1.2.3").Diagnostics.Version != "1.2.3" || Versioned(*d, "1.2 secret").Diagnostics.Version != "" {
		t.Fatal("version disclosure")
	}
}

func TestPreparationLogsAndCheckoutHints(t *testing.T) {
	var b bytes.Buffer
	logger := PreparationLogger(slog.New(slog.NewTextHandler(&b, nil)))
	logger.Error("preparation failed", "action", "prepare", "helper", "/private/runner", "exit_code", 3, "stdout", "private", "stderr", "private", "thinking", "private")
	if log := b.String(); strings.Contains(log, "private") || !strings.Contains(log, "exit_code=3") {
		t.Fatal(log)
	}
	for _, tc := range []struct{ raw, stage, want string }{
		{"fatal: SEC_E_UNTRUSTED_ROOT private", "", "SEC_E_UNTRUSTED_ROOT"},
		{"fatal: 403 private", "upstream_permission", "REPOSITORY_READ_DENIED"},
		{"fatal: 403 private", "task_identity", "refused"},
	} {
		msg := CheckoutMessage(tc.raw, tc.stage)
		if !strings.Contains(msg, tc.want) || strings.Contains(msg, "private") || strings.Contains(msg, "write_repository") {
			t.Fatalf("unexpected hint %s", msg)
		}
	}
}

func TestControlCharactersAndUntrustedFields(t *testing.T) {
	bad := int64(-1)
	d := runoutcome.Diagnostics{At: "hidden", Operation: "hidden", Path: "hidden", Version: "hidden", ProcessIdentity: "hidden", SystemError: "hidden", SystemErrorCode: "hidden", EvidenceSource: "hidden"}
	in := &runoutcome.Outcome{StopReason: "hidden\x00", StopReasonClass: "hidden", ResumeReason: "hidden", ResumeStatus: "hidden", RuntimeID: "hidden", ParentRunID: "hidden", LimitSource: "hidden", RequestedSessionID: "hidden", ActualSessionID: "hidden", Model: "https://hidden@example.test", Diagnostics: &d, RunOutputTokens: &bad, Measurements: runoutcome.Measurements{TurnID: "hidden", ReportedModel: "sk-hidden"}}
	o := Normalize(in, "completed", "", "", true)
	b, _ := json.Marshal(o)
	if strings.Contains(string(b), "hidden") || o.StopReasonClass != "unknown" || o.RunOutputTokens != nil || o.RetryAllowed != nil || o.WorkDirMatches != nil {
		t.Fatal(string(b))
	}
}

func TestCredentialWarningDoesNotBlockAuthorizedRead(t *testing.T) {
	msg := CodeHostWarning([]string{"https://hidden:private@example.test/path?token=private"})
	if !strings.Contains(msg, "continue with authorized sources") || !strings.Contains(msg, "Do not commit, push") || strings.Contains(msg, "private") || strings.Contains(msg, "hidden") {
		t.Fatalf("unsafe directive: %s", msg)
	}
}

func TestClaudeConfigurationIsNotAnEffectiveLimit(t *testing.T) {
	key := "CLAUDE_CODE_MAX_OUTPUT_TOKENS"
	e := ClaudeLimits(Evidence{}, map[string]string{key: "8"}, []string{key + "=5"})
	if e.RequestedMaxOutputTokens == nil || *e.RequestedMaxOutputTokens != 8 || e.SentMaxOutputTokens == nil || *e.SentMaxOutputTokens != 5 || e.EffectiveMaxOutputTokens != nil {
		t.Fatal("configured and sent limits were conflated")
	}
}
