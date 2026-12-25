package serverconn

import (
	"math"
	"net"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// All shell fragments are constants. Service state and sockets are read on the
// host, so discovering listeners never opens connections to those ports.
const containerList = `docker ps -a --format '{{.ID}}|{{.Names}}|{{.Image}}|{{.Status}}'`

// ContainerCommand lists containers in the same format the sample command
// reads. The server issues it to hosts reached through a relay station that
// predates container sampling.
func ContainerCommand() string { return containerList + " 2>/dev/null" }

const sampleCommand = `LC_ALL=C; export LC_ALL; printf '\n@cpu\n'; head -1 /proc/stat; sleep 0.25; head -1 /proc/stat; printf '\n@load\n'; cat /proc/loadavg; printf '\n@memory\n'; cat /proc/meminfo; printf '\n@storage\n'; df -Pk; printf '\n@docker\n'; ` + containerList + ` 2>/dev/null && printf '\n@docker-ok\n'; printf '\n@units\n'; systemctl show --all --no-pager -p Id -p ActiveState -p SubState -p Result -p MainPID -p WatchdogUSec -p WatchdogTimestampMonotonic -p ListenStream -p ListenDatagram '*.service' && printf '\n@units-ok\n'; printf '\n@ports\n'; ss -H -lntup && printf '\n@ports-ok\n'; printf '\n@uptime\n'; cat /proc/uptime; printf '\n@end\n'`

type Bytes struct {
	Total int64 `json:"total_bytes"`
	Used  int64 `json:"used_bytes"`
}
type Disk struct {
	Mount string `json:"mount"`
	Bytes
}
type Port struct {
	Protocol string `json:"protocol"`
	Port     int    `json:"port"`
	Address  string `json:"address"`
}
type Service struct {
	Name      string    `json:"name"`
	State     string    `json:"state"`
	SubState  string    `json:"sub_state,omitempty"`
	Result    string    `json:"result,omitempty"`
	Health    string    `json:"health"`
	Ports     []Port    `json:"ports"`
	SampledAt time.Time `json:"sampled_at"`
}
type Caps struct {
	System bool `json:"system"`
	Files  bool `json:"files"`
}
type LoadAverage struct {
	One     float64 `json:"one"`
	Five    float64 `json:"five"`
	Fifteen float64 `json:"fifteen"`
}
type Container struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Image  string `json:"image"`
	State  string `json:"state"`
	Status string `json:"status"`
}
type Sample struct {
	LoadAverage         *LoadAverage `json:"load_average"`
	Status              string       `json:"status"`
	SampledAt           time.Time    `json:"sampled_at"`
	LastSuccess         *time.Time   `json:"last_success_at"`
	CPU                 *float64     `json:"cpu_percent"`
	Memory              *Bytes       `json:"memory"`
	Storage             []Disk       `json:"storage"`
	Containers          []Container  `json:"containers"`
	Services            []Service    `json:"services"`
	Ports               []Port       `json:"ports"`
	Capabilities        Caps         `json:"capabilities"`
	Reason              string       `json:"reason,omitempty"`
	ContainersAvailable bool         `json:"containers_available"`
	ServicesAvailable   bool         `json:"services_available"`
	PortsAvailable      bool         `json:"ports_available"`
	// Platform records which probe produced the sample ("posix" or
	// "windows") so the next sample of the host can run it first.
	Platform string `json:"platform,omitempty"`
}

func EmptySample(t Target) Sample {
	return Sample{Status: "unavailable", SampledAt: time.Now().UTC(), Capabilities: Caps{!t.Transfer(), true}, Storage: []Disk{}, Containers: []Container{}, Services: []Service{}, Ports: []Port{}, Reason: "connection_failed"}
}
func transferSample(t Target) Sample {
	s := EmptySample(t)
	s.LastSuccess = &s.SampledAt
	s.Status = "partial"
	s.Reason = "file_transfer_only"
	return s
}
func counter(line string) (int64, int64, bool) {
	f := strings.Fields(line)
	if len(f) < 5 || f[0] != "cpu" {
		return 0, 0, false
	}
	var total, idle int64
	for i := 1; i < len(f) && i <= 8; i++ {
		v, e := strconv.ParseInt(f[i], 10, 64)
		if e != nil || v < 0 {
			return 0, 0, false
		}
		total += v
		if i == 4 || i == 5 {
			idle += v
		}
	}
	return total, idle, true
}

var pidPattern = regexp.MustCompile(`pid=([0-9]+)`)

// containerState derives a stable state from the human status text, which
// every Docker version reports; the {{.State}} placeholder needs a newer CLI.
func containerState(status string) string {
	s := strings.ToLower(strings.TrimSpace(status))
	for _, state := range []string{"up", "exited", "created", "restarting", "paused", "dead", "removing"} {
		if s == state || strings.HasPrefix(s, state+" ") {
			if state == "up" {
				return "running"
			}
			return state
		}
	}
	return "unknown"
}

// ParseContainerLines reads the pipe-separated listing the sample command asks
// Docker for. It always returns a list, so an available host without containers
// is distinguishable from one whose containers could not be read.
func ParseContainerLines(raw string) []Container {
	containers := []Container{}
	for _, l := range strings.Split(strings.ReplaceAll(raw, "\r", ""), "\n") {
		if len(containers) >= maxEntries {
			break
		}
		f := strings.Split(l, "|")
		if len(f) != 4 {
			continue
		}
		name := strings.TrimSpace(f[1])
		if name == "" {
			continue
		}
		status := strings.TrimSpace(f[3])
		containers = append(containers, Container{
			ID:     strings.TrimSpace(f[0]),
			Name:   name,
			Image:  strings.TrimSpace(f[2]),
			State:  containerState(status),
			Status: status,
		})
	}
	return containers
}

func portFromUnitListen(kind, value string) (Port, bool) {
	protocol := "tcp"
	if kind == "ListenDatagram" {
		protocol = "udp"
	}
	value = strings.TrimSpace(value)
	if value == "" || value == "-" {
		return Port{}, false
	}
	host := "*"
	portStr := value
	if strings.HasPrefix(value, "[") {
		host, portStr, _ = net.SplitHostPort(value)
	} else if strings.Count(value, ":") == 1 {
		host, portStr, _ = net.SplitHostPort(value)
	}
	if host == "" {
		host = "*"
	}
	n, e := strconv.Atoi(portStr)
	if e != nil || n < 1 || n > 65535 {
		return Port{}, false
	}
	return Port{protocol, n, host}, true
}

func appendUnitPort(ports []Port, p Port) []Port {
	for _, existing := range ports {
		if existing.Protocol == p.Protocol && existing.Port == p.Port && existing.Address == p.Address {
			return ports
		}
	}
	return append(ports, p)
}

func parseSample(t Target, raw string) Sample {
	s := EmptySample(t)
	sec := map[string][]string{}
	key := ""
	for _, l := range strings.Split(strings.ReplaceAll(raw, "\r", ""), "\n") {
		if strings.HasPrefix(l, "@") {
			key = l
			sec[key] = nil
		} else {
			sec[key] = append(sec[key], l)
		}
	}
	var times, idles []int64
	for _, l := range sec["@cpu"] {
		a, b, ok := counter(l)
		if ok {
			times = append(times, a)
			idles = append(idles, b)
		}
	}
	if len(times) == 2 {
		d, idle := times[1]-times[0], idles[1]-idles[0]
		if d > 0 && idle >= 0 && idle <= d {
			pct := 100 * float64(d-idle) / float64(d)
			s.CPU = &pct
		}
	}
	if fields := strings.Fields(strings.Join(sec["@load"], " ")); len(fields) >= 3 {
		var values [3]float64
		for i := range values {
			n, err := strconv.ParseFloat(fields[i], 64)
			if err != nil || n < 0 || math.IsNaN(n) || math.IsInf(n, 0) {
				break
			}
			values[i] = n
			if i == 2 {
				s.LoadAverage = &LoadAverage{values[0], values[1], values[2]}
			}
		}
	}
	mem := map[string]int64{}
	for _, l := range sec["@memory"] {
		f := strings.Fields(l)
		if len(f) != 3 || f[2] != "kB" {
			continue
		}
		n, e := strconv.ParseInt(f[1], 10, 64)
		if e == nil && n >= 0 {
			mem[f[0]] = n * 1024
		}
	}
	total := mem["MemTotal:"]
	if avail, ok := mem["MemAvailable:"]; ok && total > 0 && avail <= total {
		s.Memory = &Bytes{total, total - avail}
	}
	for _, l := range sec["@storage"] {
		f := strings.Fields(l)
		if len(f) < 6 || len(s.Storage) >= maxEntries {
			continue
		}
		n, e := strconv.ParseInt(f[1], 10, 64)
		u, e2 := strconv.ParseInt(f[2], 10, 64)
		if e == nil && e2 == nil && n > 0 && u >= 0 && u <= n {
			s.Storage = append(s.Storage, Disk{strings.Join(f[5:], " "), Bytes{n * 1024, u * 1024}})
		}
	}
	_, s.ServicesAvailable = sec["@units-ok"]
	_, s.PortsAvailable = sec["@ports-ok"]
	_, s.ContainersAvailable = sec["@docker-ok"]
	s.Containers = ParseContainerLines(strings.Join(sec["@docker"], "\n"))
	uptime := float64(0)
	if f := strings.Fields(strings.Join(sec["@uptime"], " ")); len(f) > 0 {
		uptime, _ = strconv.ParseFloat(f[0], 64)
	}
	owners := map[string]int{}
	for _, block := range strings.Split(strings.Join(sec["@units"], "\n"), "\n\n") {
		p := map[string]string{}
		var listenRows []string
		for _, row := range strings.Split(block, "\n") {
			k, v, ok := strings.Cut(row, "=")
			if !ok {
				continue
			}
			if k == "ListenStream" || k == "ListenDatagram" {
				listenRows = append(listenRows, k+"="+v)
				continue
			}
			p[k] = v
		}
		if !strings.HasSuffix(p["Id"], ".service") || len(s.Services) >= maxEntries {
			continue
		}
		health := "unknown"
		if p["ActiveState"] == "failed" {
			health = "unhealthy"
		} else if p["ActiveState"] == "active" {
			if interval, e := time.ParseDuration(p["WatchdogUSec"]); e == nil && interval > 0 {
				if last, e := strconv.ParseFloat(p["WatchdogTimestampMonotonic"], 64); e == nil && last > 0 && uptime >= last/1e6 {
					health = "healthy"
					if uptime-last/1e6 > interval.Seconds() {
						health = "unhealthy"
					}
				}
			}
		}
		if pid := p["MainPID"]; pid != "" && pid != "0" {
			owners[pid] = len(s.Services)
		}
		unitPorts := []Port{}
		for _, row := range listenRows {
			k, v, ok := strings.Cut(row, "=")
			if !ok {
				continue
			}
			if port, ok := portFromUnitListen(k, v); ok {
				unitPorts = appendUnitPort(unitPorts, port)
			}
		}
		s.Services = append(s.Services, Service{
			Name:      p["Id"],
			State:     p["ActiveState"],
			SubState:  p["SubState"],
			Result:    p["Result"],
			Health:    health,
			Ports:     unitPorts,
			SampledAt: s.SampledAt,
		})
	}
	for _, l := range sec["@ports"] {
		f := strings.Fields(l)
		if len(f) < 6 || len(s.Ports) >= maxEntries {
			continue
		}
		host, port, e := net.SplitHostPort(f[4])
		if e != nil {
			continue
		}
		n, e := strconv.Atoi(port)
		if e != nil || n < 1 || n > 65535 {
			continue
		}
		p := Port{f[0], n, host}
		s.Ports = append(s.Ports, p)
		seen := map[int]bool{}
		for _, m := range pidPattern.FindAllStringSubmatch(l, -1) {
			if idx, ok := owners[m[1]]; ok && !seen[idx] {
				s.Services[idx].Ports = appendUnitPort(s.Services[idx].Ports, p)
				seen[idx] = true
			}
		}
	}
	s.Reason = "system_data_unavailable"
	if s.LoadAverage != nil || s.CPU != nil || s.Memory != nil || len(s.Storage) > 0 || s.ServicesAvailable || s.PortsAvailable {
		s.Status = "partial"
		s.Reason = "incomplete_system_data"
		s.LastSuccess = &s.SampledAt
	}
	if s.LoadAverage != nil && s.CPU != nil && s.Memory != nil && len(s.Storage) > 0 && s.ServicesAvailable && s.PortsAvailable {
		s.Status = "available"
		s.Reason = ""
	}
	return s
}
