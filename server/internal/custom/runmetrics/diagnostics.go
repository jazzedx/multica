package runmetrics

import (
	"crypto/x509"
	"errors"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/multica-ai/multica/server/pkg/runoutcome"
)

func oneOf(s string, allowed ...string) string {
	if slices.Contains(allowed, s) {
		return s
	}
	return ""
}

var versionPattern = regexp.MustCompile(`^v?[0-9]{1,6}(\.[0-9]{1,6}){1,3}$`)

var explanations = map[string]string{
	"SEC_E_UNTRUSTED_ROOT":    "The certificate root is not trusted. Ask IT to verify the certificate chain.",
	"CERTIFICATE_UNTRUSTED":   "Certificate verification failed. Ask IT to verify the certificate chain.",
	"REPOSITORY_READ_DENIED":  "Repository read access was denied. Check your personal access with the repository administrator.",
	"REPOSITORY_WRITE_DENIED": "Repository write access was denied. Check the required write permission with the repository administrator.",
	"ACCESS_DENIED":           "Access denied. Check the affected operation with the runtime administrator.",
	"WINERROR_5":              "Access denied by Windows. Check the affected operation with the runtime administrator.",
	"EXECUTABLE_NOT_FOUND":    "Executable unavailable. Check the installation with the runtime administrator.",
	"DIRECTORY_UNAVAILABLE":   "Working directory unavailable. Check the configured directory and its permissions.",
	"UNKNOWN":                 "The operation failed. Ask the runtime administrator to check the configuration.",
}

// Only the code survives. Never copy a provider error, a local path, a
// command line, environment variables or certificate contents into the log.
func classifyError(err error, op string) string {
	text := strings.ToLower(err.Error())
	var cert x509.UnknownAuthorityError
	var errno syscall.Errno
	switch {
	case strings.Contains(text, "sec_e_untrusted_root"):
		return "SEC_E_UNTRUSTED_ROOT"
	case errors.As(err, &cert), strings.Contains(text, "certificate_untrusted"), strings.Contains(text, "certificate signed by unknown authority"), strings.Contains(text, "certificate verify failed"), strings.Contains(text, "ssl certificate problem"), strings.Contains(text, "unable to get local issuer certificate"):
		return "CERTIFICATE_UNTRUSTED"
	case strings.Contains(text, "not allowed to push"), strings.Contains(text, "write access to repository not granted"), strings.Contains(text, "repository_write_denied"), strings.Contains(text, "repository write access denied"):
		return "REPOSITORY_WRITE_DENIED"
	case strings.Contains(text, "repository_read_denied"), strings.Contains(text, "repository read access denied"), strings.Contains(text, "not allowed to download code"), strings.Contains(text, "could not read from remote repository") && strings.Contains(text, "permission denied"), strings.Contains(text, "gitlab") && (strings.Contains(text, "read_repository") || strings.Contains(text, "git fetch") || strings.Contains(text, "git clone")) && (strings.Contains(text, "403") || strings.Contains(text, "access denied")):
		return "REPOSITORY_READ_DENIED"
	case strings.Contains(text, "winerror 5]"), strings.Contains(text, "winerror 5:"), strings.HasSuffix(text, "winerror 5"), runtime.GOOS == "windows" && errors.As(err, &errno) && errno == 5:
		return "WINERROR_5"
	case errors.Is(err, os.ErrPermission), strings.Contains(text, "permission denied"), strings.Contains(text, "access is denied"):
		return "ACCESS_DENIED"
	case op == "check_workdir":
		return "DIRECTORY_UNAVAILABLE"
	case op == "resolve_executable" || op == "stat_executable" || errors.Is(err, exec.ErrNotFound):
		return "EXECUTABLE_NOT_FOUND"
	case strings.Contains(text, "multica.exe") && (strings.Contains(text, "cannot find") || strings.Contains(text, "not found") || strings.Contains(text, "no such file") || strings.Contains(text, "winerror 2]")):
		return "EXECUTABLE_NOT_FOUND"
	}
	return "UNKNOWN"
}

func NewDiagnostics(err error, step, operation, path, state string) *runoutcome.Diagnostics {
	if err == nil {
		return nil
	}
	now := time.Now().UTC().Format(time.RFC3339)
	d := &runoutcome.Diagnostics{Step: step, Operation: operation, ProcessState: state, At: now, ObservedAt: now, EvidenceSource: "daemon"}
	if step == "preflight" || step == "environment" {
		d.ProcessIdentity = "daemon"
	}
	var pe *os.PathError
	var exit *exec.ExitError
	if errors.As(err, &pe) {
		path = pe.Path
		d.EvidenceSource = "os"
		if operation == "prepare_environment" || operation == "execute" {
			switch pe.Op {
			case "mkdir", "mkdirat":
				d.Operation = "create_directory"
			case "read":
				d.Operation = "read_file"
			case "write", "create":
				d.Operation = "write_file"
			case "exec", "fork/exec", "CreateProcess":
				d.Operation = "execute"
			}
		}
	}
	if errors.As(err, &exit) && exit.ProcessState != nil {
		code := exit.ExitCode()
		if code >= 0 {
			d.ExitCode = &code
		}
		d.ProcessState = "exited"
		d.EvidenceSource = "os"
	}
	d.SystemErrorCode = classifyError(err, d.Operation)
	switch d.SystemErrorCode {
	case "CERTIFICATE_UNTRUSTED", "SEC_E_UNTRUSTED_ROOT":
		d.Operation = "verify_certificate"
	case "REPOSITORY_READ_DENIED":
		d.Operation = "read_repository"
	case "REPOSITORY_WRITE_DENIED":
		d.Operation = "write_repository"
	case "EXECUTABLE_NOT_FOUND":
		if d.Operation != "stat_executable" {
			d.Operation = "resolve_executable"
		}
	}
	switch d.Operation {
	case "resolve_executable", "stat_executable", "execute":
		if path != "" {
			d.Path = "[executable]"
		}
		d.Component = "agent"
		if strings.Contains(strings.ToLower(path+" "+err.Error()), "multica.exe") {
			d.Component = "multica"
		}
	case "check_workdir":
		d.Component = "workdir"
		if path != "" {
			d.Path = "[workdir]"
		}
	case "read_repository", "write_repository":
		d.Component = "git"
	case "verify_certificate":
		if strings.Contains(strings.ToLower(err.Error()), "git") {
			d.Component = "git"
		}
	default:
		if path != "" {
			d.Path = "[file]"
		}
	}
	return CleanDiagnostics(d, true)
}

// Recognize explicit failures even when they came through the runtime's
// terminal error channel. Ordinary model output is never inspected here.
func RuntimeDiagnostics(message string) *runoutcome.Diagnostics {
	if message == "" {
		return nil
	}
	d := NewDiagnostics(errors.New(message), "launch", "execute", "", "")
	switch d.SystemErrorCode {
	case "SEC_E_UNTRUSTED_ROOT", "CERTIFICATE_UNTRUSTED", "REPOSITORY_READ_DENIED", "REPOSITORY_WRITE_DENIED", "WINERROR_5", "EXECUTABLE_NOT_FOUND":
		d.EvidenceSource = "runtime"
		return d
	}
	return nil
}

// CleanDiagnostics is used before upload, on receipt, and on historical
// reads. Even an administrator receives only enumerated diagnostic facts.
func CleanDiagnostics(in *runoutcome.Diagnostics, details bool) *runoutcome.Diagnostics {
	if in == nil {
		return nil
	}
	d := &runoutcome.Diagnostics{
		Step:            oneOf(in.Step, "preflight", "environment", "launch", "recovery"),
		Component:       oneOf(in.Component, "multica", "agent", "git", "workdir", "daemon"),
		ProcessState:    oneOf(in.ProcessState, "running", "exited", "unknown"),
		EvidenceSource:  oneOf(in.EvidenceSource, "os", "runtime", "daemon", "process_group"),
		SystemErrorCode: in.SystemErrorCode,
	}
	if _, ok := explanations[d.SystemErrorCode]; !ok {
		d.SystemErrorCode = "UNKNOWN"
		if in.SystemError != "" {
			d.SystemErrorCode = classifyError(errors.New(in.SystemError), in.Operation)
		}
	}
	if !details {
		return d
	}
	d.SystemError = explanations[d.SystemErrorCode]
	d.Operation = oneOf(in.Operation, "resolve_executable", "stat_executable", "check_workdir", "validate_task_identity", "prepare_environment", "read_file", "write_file", "create_directory", "execute", "read_repository", "write_repository", "verify_certificate", "check_process", "observe_process")
	d.Path = oneOf(in.Path, "[executable]", "[workdir]", "[file]")
	d.ProcessIdentity = oneOf(in.ProcessIdentity, "daemon", "service", "user", "unknown")
	if versionPattern.MatchString(in.Version) {
		d.Version = in.Version
	}
	if in.ExitCode != nil && *in.ExitCode >= 0 && uint64(*in.ExitCode) <= 0xffffffff {
		d.ExitCode = in.ExitCode
	}
	d.At, d.ObservedAt = timestamp(in.At), timestamp(in.ObservedAt)
	return d
}

func timestamp(s string) string {
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t.UTC().Format(time.RFC3339)
	}
	return ""
}

func DiagnosticSummary(d *runoutcome.Diagnostics, fallback string) string {
	if d == nil {
		return fallback
	}
	if text, ok := explanations[d.SystemErrorCode]; ok {
		return text
	}
	return explanations["UNKNOWN"]
}

// Resolve performs no command execution. Custom profiles are checked using
// the daemon's existing PATH policy, exactly like the built-in launch.
func Resolve(path string, lookup func(string) (string, error)) (string, error) {
	if strings.TrimSpace(path) == "" {
		return "resolve_executable", errors.New("empty executable path")
	}
	resolved, err := lookup(path)
	if err != nil {
		return "resolve_executable", err
	}
	info, err := os.Stat(resolved)
	if err == nil && !info.Mode().IsRegular() {
		err = errors.New("not a regular executable")
	}
	return "stat_executable", err
}

func CheckDirectory(dir string) error {
	info, err := os.Stat(dir)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return errors.New("not a working directory")
	}
	// Open the directory itself, never a file or a named pipe at this path.
	f, err := os.Open(dir + string(os.PathSeparator) + ".")
	if err != nil {
		return err
	}
	return f.Close()
}

func Startup(err error, version string, environment, identity bool) *runoutcome.Outcome {
	if err == nil {
		return nil
	}
	var d *runoutcome.Diagnostics
	var path *os.PathError
	var executable *exec.Error
	switch {
	case identity:
		d = NewDiagnostics(err, "preflight", "validate_task_identity", "", "")
	case environment:
		d = NewDiagnostics(err, "environment", "prepare_environment", "", "")
	case errors.As(err, &path) && oneOf(path.Op, "fork/exec", "exec", "CreateProcess") != "", errors.As(err, &executable):
		d = NewDiagnostics(err, "launch", "execute", "", "")
	default:
		d = RuntimeDiagnostics(err.Error())
	}
	if d == nil {
		return nil
	}
	if d.Component == "agent" && versionPattern.MatchString(version) {
		d.Version = version
	}
	return &runoutcome.Outcome{Diagnostics: d}
}

func Versioned(d runoutcome.Diagnostics, version string) *runoutcome.Outcome {
	if d.Component == "agent" && versionPattern.MatchString(version) {
		d.Version = version
	}
	return &runoutcome.Outcome{Diagnostics: CleanDiagnostics(&d, true)}
}

func Attach(o *runoutcome.Outcome, status, message, version string) {
	if status != "failed" || Capped(o) {
		return
	}
	d := RuntimeDiagnostics(message)
	if d != nil {
		o.Diagnostics = Versioned(*d, version).Diagnostics
	}
}
