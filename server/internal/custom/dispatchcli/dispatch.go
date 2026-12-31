// Package dispatchcli passes stable, caller-owned dispatch IDs to the normal
// CLI transport. An ambiguous network failure never triggers another write.
package dispatchcli

import (
	"context"
	"encoding/hex"
	"errors"
	"net/http"
	"net/url"
	"strings"

	"github.com/google/uuid"
	"github.com/spf13/cobra"
)

type API interface {
	GetJSON(context.Context, string, any) error
	PostJSONWithHeaders(context.Context, string, any, map[string]string, any) (http.Header, error)
}

func Flags(c *cobra.Command, action string) {
	switch action {
	case "create":
		c.Flags().String("dispatch-intent", "", "One UUID shared by a running agent's one-shot callback and fallback timer for the same step")
	case "rerun-task", "trigger", "rerun":
		c.Flags().String("idempotency-key", "", "UUID chosen before sending this request. After an uncertain response, check issue dispatch-receipt first")
		if action == "rerun-task" {
			c.Flags().String("confirm-alternative", "", "Original requester's confirmation of an operator-reviewed replacement ID (requires --fresh and --idempotency-key)")
		}
	}
}

func Receipt(run func(*cobra.Command, []string, string) error) *cobra.Command {
	c := &cobra.Command{Use: "dispatch-receipt <issue-id> <request-id>", Short: "Read a dispatch receipt without starting a run", Args: cobra.ExactArgs(2),
		RunE: func(c *cobra.Command, args []string) error { return run(c, args, "receipt") }}
	c.Flags().Bool("run", false, "Use a full run UUID instead of a request ID and list associated receipts")
	return c
}

func Read(ctx context.Context, c *cobra.Command, client API, issue, key string, out any) error {
	base := "/api/issues/" + url.PathEscape(issue)
	if byRun, _ := c.Flags().GetBool("run"); byRun {
		u, err := uuid.Parse(key)
		if err != nil {
			return errors.New("--run requires a full run UUID")
		}
		return client.GetJSON(ctx, base+"/task-runs/"+u.String()+"/dispatch-receipts", out)
	}
	if ref, ok := strings.CutPrefix(key, "key."); ok {
		if _, err := hex.DecodeString(ref); err != nil || len(ref) != 64 {
			return errors.New("invalid receipt handle")
		}
	} else if _, err := uuid.Parse(strings.TrimPrefix(key, "run.")); err != nil {
		return errors.New("expected a dispatch UUID or receipt handle")
	}
	return client.GetJSON(ctx, base+"/dispatch-receipts/"+url.PathEscape(key), out)
}

func Post(ctx context.Context, c *cobra.Command, client API, path string, body, out any) error {
	headers := map[string]string{}
	for option, header := range map[string]string{"dispatch-intent": "Dispatch-Intent", "idempotency-key": "Idempotency-Key"} {
		raw, _ := c.Flags().GetString(option)
		if raw == "" {
			continue
		}
		u, err := uuid.Parse(raw)
		if err != nil || u == uuid.Nil {
			return errors.New("--" + option + " requires a non-empty UUID")
		}
		headers[header] = u.String()
	}
	if approval, _ := c.Flags().GetString("confirm-alternative"); approval != "" {
		if fresh, _ := c.Flags().GetBool("fresh"); !fresh || headers["Idempotency-Key"] == "" {
			return errors.New("--confirm-alternative requires --fresh and --idempotency-key")
		}
		headers["Confirm-Dispatch-Alternative"] = approval
	}
	_, err := client.PostJSONWithHeaders(ctx, path, body, headers, out)
	return err
}
