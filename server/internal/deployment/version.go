// Package deployment owns the build-deployment version scheme.
//
// A version is vx.y.z:
//   - x = calendar year - 2026 (0 for 2026, 1 for 2027, ...)
//   - y = month of year, 1-12, never zero-padded
//   - z = ordinal of the build within that month, starting at 1
//
// Every build, including a failed one, consumes a number; numbers are never
// reused. The database enforces uniqueness on (workspace, x, y, z).
package deployment

import (
	"errors"
	"fmt"
	"regexp"
	"strconv"
)

// FirstVersionYear is the year that maps to year offset 0.
const FirstVersionYear = 2026

// Version is a parsed build-deployment version number.
type Version struct {
	YearOffset int
	Month      int
	Seq        int
}

var versionRe = regexp.MustCompile(`^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`)

// ErrInvalidVersion is returned by ParseVersion for any malformed version.
var ErrInvalidVersion = errors.New("invalid version")

// ParseVersion parses a vx.y.z version. Leading zeros, missing components,
// negative values, month 0 or 13+, and seq 0 are rejected.
func ParseVersion(s string) (Version, error) {
	m := versionRe.FindStringSubmatch(s)
	if m == nil {
		return Version{}, fmt.Errorf("%w: %q must be vx.y.z", ErrInvalidVersion, s)
	}
	x, err := strconv.Atoi(m[1])
	if err != nil {
		return Version{}, fmt.Errorf("%w: %q", ErrInvalidVersion, s)
	}
	y, err := strconv.Atoi(m[2])
	if err != nil {
		return Version{}, fmt.Errorf("%w: %q", ErrInvalidVersion, s)
	}
	z, err := strconv.Atoi(m[3])
	if err != nil {
		return Version{}, fmt.Errorf("%w: %q", ErrInvalidVersion, s)
	}
	if y < 1 || y > 12 {
		return Version{}, fmt.Errorf("%w: %q month must be 1-12", ErrInvalidVersion, s)
	}
	if z < 1 {
		return Version{}, fmt.Errorf("%w: %q sequence must be >= 1", ErrInvalidVersion, s)
	}
	return Version{YearOffset: x, Month: y, Seq: z}, nil
}

// String formats the version as vx.y.z.
func (v Version) String() string {
	return FormatVersion(v.YearOffset, v.Month, v.Seq)
}

// Next returns the following sequence number in the same month.
func (v Version) Next() Version {
	v.Seq++
	return v
}

// FormatVersion formats the raw components as vx.y.z.
func FormatVersion(yearOffset, month, seq int) string {
	return fmt.Sprintf("v%d.%d.%d", yearOffset, month, seq)
}

// VersionFor formats a calendar year, month and sequence number as vx.y.z.
func VersionFor(year, month, seq int) string {
	return FormatVersion(year-FirstVersionYear, month, seq)
}

// NextVersion returns the version that follows v in the same month.
func NextVersion(v Version) Version {
	return v.Next()
}

// CurrentVersion returns the version for seq builds in the month containing t.
func CurrentVersion(year, month, seq int) Version {
	return Version{YearOffset: year - FirstVersionYear, Month: month, Seq: seq}
}
