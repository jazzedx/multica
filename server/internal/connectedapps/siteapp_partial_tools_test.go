package connectedapps

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"
)

// A list some tools are missing from is asked for again soon; a complete one
// is reused for the full time. Only the adapter's flag or a failed secondary
// adapter makes it partial, never what the tools are called.
func TestPartialSiteToolListIsCachedBriefly(t *testing.T) {
	list := func(result string) string { return `{"jsonrpc":"2.0","id":1,"result":` + result + `}` }
	full := list(`{"tools":[{"name":"search"}]}`)
	for _, tc := range []struct {
		name, slug    string
		primary       string
		secondary     string
		secondaryErr  error
		cachedForLong bool
	}{
		{"complete", SiteAppOnes, full, full, nil, true},
		{"secondary unreachable", SiteAppOnes, full, "", errors.New("exit status 1"), false},
		{"secondary refused", SiteAppOnes, full, `{"jsonrpc":"2.0","id":1,"error":{"code":-32603,"message":"no"}}`, nil, false},
		{"adapter flag", SiteAppConfluence, list(`{"tools":[{"name":"search"}],"_meta":{"multica/partial":true}}`), "", nil, false},
		{"status tool without the flag", SiteAppConfluence, list(`{"tools":[{"name":"confluence_full_status","description":"unavailable"}]}`), "", nil, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			spec, _ := siteAppBySlug(tc.slug)
			now, lists := time.Unix(1_000_000, 0), 0
			s := &Service{now: func() time.Time { return now }, site: &siteAppSupport{tools: map[string]siteToolCache{},
				run: func(_ context.Context, adapter, _, _, _, _ string, _ json.RawMessage) (json.RawMessage, string, error) {
					if adapter == spec.Adapters[0] {
						lists++
						return json.RawMessage(tc.primary), "", nil
					}
					return json.RawMessage(tc.secondary), "", tc.secondaryErr
				}}}
			conn := siteAppConnection{ID: pgtype.UUID{Bytes: [16]byte{1}, Valid: true}, Username: "u", Password: "p"}
			after := func(d time.Duration, want int) {
				t.Helper()
				now = now.Add(d)
				if entries, err := s.siteToolEntries(t.Context(), conn, spec); err != nil || len(entries) == 0 {
					t.Fatalf("entries = %v, %v", entries, err)
				}
				if lists != want {
					t.Errorf("after %s the app was listed %d times, want %d", d, lists, want)
				}
			}
			after(0, 1)
			after(10*time.Second, 1)
			if tc.cachedForLong {
				after(5*time.Minute, 1)
				after(5*time.Minute, 2)
			} else {
				after(25*time.Second, 2)
			}
		})
	}
}
