package main

import (
	"fmt"
	"net/url"
	"strings"
	"time"

	"github.com/spf13/cobra"

	"github.com/multica-ai/multica/server/internal/util"
)

// addFeedbackRangeFlags registers the created-date and source filters shared
// by feedback list and search.
func addFeedbackRangeFlags(cmd *cobra.Command) {
	cmd.Flags().String("created-from", "", "Created on or after this day (YYYY-MM-DD, in this machine's time zone)")
	cmd.Flags().String("created-to", "", "Created on or before this day (YYYY-MM-DD, in this machine's time zone)")
	cmd.Flags().String("source", "", "Submitted from this workspace (workspace id); the server ignores it for viewers without feedback hub access")
}

// feedbackAddRangeParams adds the created-date and source filters to params.
// Both days are inclusive. They are sent as instants, because the server
// reads a plain date as a UTC day; the web filter follows the same rule.
func feedbackAddRangeParams(cmd *cobra.Command, params url.Values, loc *time.Location) error {
	for _, f := range []struct {
		flag, param string
		addDays     int
	}{
		{"created-from", "created_from", 0},
		{"created-to", "created_to", 1},
	} {
		raw, _ := cmd.Flags().GetString(f.flag)
		if raw = strings.TrimSpace(raw); raw == "" {
			continue
		}
		day, err := time.Parse(time.DateOnly, raw)
		if err != nil {
			return fmt.Errorf("--%s must be a day written as YYYY-MM-DD", f.flag)
		}
		start := startOfLocalDay(day.AddDate(0, 0, f.addDays), loc)
		params.Set(f.param, start.UTC().Format(time.RFC3339))
	}
	if raw, _ := cmd.Flags().GetString("source"); strings.TrimSpace(raw) != "" {
		// The server drops an id it cannot parse, which would look like an
		// unfiltered result.
		id, err := util.ParseUUID(strings.TrimSpace(raw))
		if err != nil {
			return fmt.Errorf("--source must be a workspace id")
		}
		params.Set("source_workspace_id", util.UUIDToString(id))
	}
	return nil
}

// startOfLocalDay returns the first instant of day's calendar date in loc.
func startOfLocalDay(day time.Time, loc *time.Location) time.Time {
	y, m, d := day.Date()
	start := time.Date(y, m, d, 0, 0, 0, 0, loc)
	// Where clocks skip midnight, time.Date may land in the evening before;
	// the day then begins at the transition.
	if start.Day() != d {
		_, start = start.ZoneBounds()
	}
	return start
}

// feedbackShortDate shows the calendar day of a timestamp in this machine's
// time zone, the one the created-date filters use.
func feedbackShortDate(v string) string {
	if t, err := time.Parse(time.RFC3339, v); err == nil {
		return t.In(time.Local).Format(time.DateOnly)
	}
	if len(v) >= 10 {
		return v[:10]
	}
	return v
}
