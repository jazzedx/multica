package main

import (
	"encoding/json"
	"fmt"
	"net/url"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/cli"
	"github.com/spf13/cobra"
)

var serverResourcesCmd = &cobra.Command{
	Use: "server", Short: "Access workspace server connections",
	Long: "Use a server connection configured by a workspace administrator. The current task or user token authorizes access.",
}

func init() {
	serverResourcesCmd.AddCommand(
		&cobra.Command{Use: "list", Short: "List available server connections", Args: cobra.NoArgs, RunE: runServerResources},
		&cobra.Command{Use: "files <connection-id> [path]", Short: "List files under the configured root", Args: cobra.RangeArgs(1, 2), RunE: runServerResources},
		&cobra.Command{Use: "read <connection-id> <path>", Short: "Read a file as base64 JSON", Args: cobra.ExactArgs(2), RunE: runServerResources},
		&cobra.Command{Use: "sample <connection-id>", Short: "Show system resources and services", Args: cobra.ExactArgs(1), RunE: runServerResources},
	)
}

func runServerResources(cmd *cobra.Command, args []string) error {
	workspaceID, err := requireWorkspaceID(cmd)
	if err != nil {
		return err
	}
	client, err := newAPIClient(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := cli.APIContext(cmd.Context())
	defer cancel()
	endpoint := "/api/workspaces/" + url.PathEscape(workspaceID) + "/servers"
	var response json.RawMessage
	if cmd.Name() == "list" {
		const pageSize = 256
		servers := make([]json.RawMessage, 0)
		for {
			var page []json.RawMessage
			path := fmt.Sprintf("%s?limit=%d&offset=%d", endpoint, pageSize, len(servers))
			if err := client.GetJSON(ctx, path, &page); err != nil {
				return err
			}
			servers = append(servers, page...)
			if len(page) < pageSize {
				return cli.PrintJSON(cmd.OutOrStdout(), servers)
			}
		}
	} else {
		id, parseErr := uuid.Parse(args[0])
		if parseErr != nil {
			return fmt.Errorf("invalid connection ID: %w", parseErr)
		}
		op := cmd.Name()
		if op == "files" {
			op = "list"
		}
		payload := map[string]string{"operation": op}
		if len(args) > 1 {
			payload["path"] = args[1]
		}
		err = client.PostJSON(ctx, endpoint+"/"+id.String()+"/operations", payload, &response)
	}
	if err != nil {
		return err
	}
	return cli.PrintJSON(cmd.OutOrStdout(), response)
}
