package serverconn

import (
	"encoding/base64"
	"errors"
	"math"
	"net"
	"strconv"
	"strings"
	"unicode/utf16"
)

// Windows OpenSSH defaults to cmd.exe, which runs none of the POSIX commands
// in sampleCommand. The sampler asks powershell.exe directly for the same
// system metrics; the encoded command survives either default shell (cmd.exe
// or PowerShell) without quoting rules getting in the way.
const windowsSampleScript = `$ErrorActionPreference='SilentlyContinue';[Console]::OutputEncoding=[System.Text.Encoding]::UTF8;` +
	`Write-Output '@cpu';$p=Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'" | Select-Object -First 1;if($p){Write-Output $p.PercentProcessorTime};` +
	`Write-Output '@memory';$o=Get-CimInstance Win32_OperatingSystem | Select-Object -First 1;if($o){Write-Output ('{0}|{1}' -f ([int64]$o.TotalVisibleMemorySize*1024),([int64]$o.FreePhysicalMemory*1024))};` +
	`Write-Output '@disk';Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | ForEach-Object {Write-Output ('{0}|{1}|{2}' -f $_.DeviceID,[int64]$_.Size,[int64]$_.FreeSpace)};` +
	`Write-Output '@services';Get-CimInstance Win32_Service | ForEach-Object {Write-Output ('{0}|{1}|{2}' -f $_.Name,$_.State,$_.StartMode)};Write-Output '@services-ok';` +
	`Write-Output '@ports';if(Get-Command Get-NetTCPConnection -ErrorAction SilentlyContinue){Get-NetTCPConnection -State Listen | ForEach-Object {Write-Output ('tcp|{0}|{1}' -f $_.LocalPort,$_.LocalAddress)};Get-NetUDPEndpoint | ForEach-Object {Write-Output ('udp|{0}|{1}' -f $_.LocalPort,$_.LocalAddress)};Write-Output '@ports-ok'};` +
	`Write-Output '@docker';& docker ps -a --format '{{.ID}}|{{.Names}}|{{.Image}}|{{.Status}}';if($LASTEXITCODE -eq 0){Write-Output '@docker-ok'};` +
	`Write-Output '@end'`

// windowsSampleCommand is the exact command sent over SSH to a host whose
// POSIX sample returned no system data.
func windowsSampleCommand() string {
	units := utf16.Encode([]rune(windowsSampleScript))
	raw := make([]byte, 0, len(units)*2)
	for _, u := range units {
		raw = append(raw, byte(u), byte(u>>8))
	}
	return "powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand " + base64.StdEncoding.EncodeToString(raw)
}

func parseWindowsSample(t Target, raw string) Sample {
	s := EmptySample(t)
	sec, hasWindowsHeader := splitSampleSections(raw)
	if !hasWindowsHeader {
		s.Reason = "system_data_unavailable"
		return s
	}
	if lines := nonEmptyLines(sec["@cpu"]); len(lines) > 0 {
		if pct, err := strconv.ParseFloat(strings.TrimSpace(lines[0]), 64); err == nil && !math.IsNaN(pct) && !math.IsInf(pct, 0) && pct >= 0 && pct <= 100 {
			s.CPU = &pct
		}
	}
	for _, l := range nonEmptyLines(sec["@memory"]) {
		f := strings.Split(l, "|")
		if len(f) != 2 {
			continue
		}
		total, e1 := strconv.ParseInt(strings.TrimSpace(f[0]), 10, 64)
		free, e2 := strconv.ParseInt(strings.TrimSpace(f[1]), 10, 64)
		if e1 == nil && e2 == nil && total > 0 && free >= 0 && free <= total {
			s.Memory = &Bytes{Total: total, Used: total - free}
		}
		break
	}
	for _, l := range nonEmptyLines(sec["@disk"]) {
		if len(s.Storage) >= maxEntries {
			break
		}
		f := strings.Split(l, "|")
		if len(f) != 3 {
			continue
		}
		mount := strings.TrimSpace(f[0])
		total, e1 := strconv.ParseInt(strings.TrimSpace(f[1]), 10, 64)
		free, e2 := strconv.ParseInt(strings.TrimSpace(f[2]), 10, 64)
		if mount != "" && e1 == nil && e2 == nil && total > 0 && free >= 0 && free <= total {
			s.Storage = append(s.Storage, Disk{Mount: mount, Bytes: Bytes{Total: total, Used: total - free}})
		}
	}
	_, s.ServicesAvailable = sec["@services-ok"]
	for _, l := range nonEmptyLines(sec["@services"]) {
		if len(s.Services) >= maxEntries {
			break
		}
		f := strings.Split(l, "|")
		if len(f) < 2 {
			continue
		}
		name := strings.TrimSpace(f[0])
		if name == "" {
			continue
		}
		state, health := windowsServiceState(strings.TrimSpace(f[1]), strings.TrimSpace(thirdField(f)))
		s.Services = append(s.Services, Service{Name: name, State: state, Health: health, Ports: []Port{}, SampledAt: s.SampledAt})
	}
	_, s.PortsAvailable = sec["@ports-ok"]
	for _, l := range nonEmptyLines(sec["@ports"]) {
		if len(s.Ports) >= maxEntries {
			break
		}
		f := strings.Split(l, "|")
		if len(f) != 3 {
			continue
		}
		protocol := strings.TrimSpace(f[0])
		port, err := strconv.Atoi(strings.TrimSpace(f[1]))
		address := strings.TrimSpace(f[2])
		if err != nil || port < 1 || port > 65535 || protocol == "" {
			continue
		}
		if address == "" {
			address = "*"
		} else if ip := net.ParseIP(address); ip != nil {
			address = ip.String()
		}
		p := Port{Protocol: protocol, Port: port, Address: address}
		seen := false
		for _, existing := range s.Ports {
			if existing == p {
				seen = true
				break
			}
		}
		if !seen {
			s.Ports = append(s.Ports, p)
		}
	}
	if _, ok := sec["@docker"]; ok {
		s.Containers = ParseContainerLines(strings.Join(sec["@docker"], "\n"))
	}
	_, s.ContainersAvailable = sec["@docker-ok"]

	s.Reason = "system_data_unavailable"
	if s.CPU != nil || s.Memory != nil || len(s.Storage) > 0 || s.ServicesAvailable || s.PortsAvailable {
		s.Status = "partial"
		s.Reason = "incomplete_system_data"
		s.LastSuccess = &s.SampledAt
	}
	// Windows has no load average; a complete Windows sample needs every
	// metric the platform reports for it.
	if s.CPU != nil && s.Memory != nil && len(s.Storage) > 0 && s.ServicesAvailable && s.PortsAvailable {
		s.Status = "available"
		s.Reason = ""
	}
	return s
}

// windowsServiceState maps a Windows service to the board's state vocabulary.
// A stopped automatic service is treated as failed, while a stopped manual or
// disabled service is simply inactive.
func windowsServiceState(state, startMode string) (string, string) {
	switch strings.ToLower(state) {
	case "running":
		return "active", "unknown"
	case "stopped":
		if strings.EqualFold(startMode, "auto") {
			return "failed", "unhealthy"
		}
		return "inactive", "unknown"
	default:
		if state == "" {
			return "unknown", "unknown"
		}
		return strings.ToLower(state), "unknown"
	}
}

func thirdField(f []string) string {
	if len(f) > 2 {
		return f[2]
	}
	return ""
}

func nonEmptyLines(lines []string) []string {
	out := make([]string, 0, len(lines))
	for _, l := range lines {
		trimmed := strings.TrimSpace(l)
		if trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

// splitSampleSections groups a sample response by its "@name" headers, the
// same layout both the POSIX and Windows commands produce.
func splitSampleSections(raw string) (map[string][]string, bool) {
	sec := map[string][]string{}
	key := ""
	header := false
	for _, l := range strings.Split(strings.ReplaceAll(raw, "\r", ""), "\n") {
		if strings.HasPrefix(l, "@") {
			key = l
			header = true
			sec[key] = nil
			continue
		}
		if key != "" {
			sec[key] = append(sec[key], l)
		}
	}
	return sec, header
}

// windowsSample asks a Windows OpenSSH host for its system metrics through
// PowerShell. It reports false when the host answered nothing usable, so the
// caller keeps the POSIX sample result (system_data_unavailable).
func windowsSample(t Target, run func(string) ([]byte, error)) (Sample, bool) {
	b, e := run(windowsSampleCommand())
	if e != nil && !errors.Is(e, errCommandExit) {
		return Sample{}, false
	}
	s := parseWindowsSample(t, string(b))
	if s.Status == "unavailable" {
		return Sample{}, false
	}
	s.Platform = "windows"
	return s, true
}
