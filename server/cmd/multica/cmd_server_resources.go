package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strings"
	"time"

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
		serverExecCmd,
	)
	serverExecCmd.Flags().Int("timeout", 30, "seconds the command may run (max 75)")
}

var serverExecCmd = &cobra.Command{
	Use:   "exec <connection-id> -- <command>",
	Short: "Run a shell command on an SSH server connection",
	Long: `Run one non-interactive shell command on an SSH server connection and print
its exit code, stdout and stderr as JSON. Several words after -- are joined
with spaces and run by the remote login shell. Output is capped (256 KiB
stdout, 64 KiB stderr) and the command is stopped after --timeout seconds;
start longer jobs in the background (nohup ... &) and poll them.`,
	Args: cobra.MinimumNArgs(2),
	RunE: runServerExec,
}

func runServerExec(cmd *cobra.Command, args []string) error {
	workspaceID, err := requireWorkspaceID(cmd)
	if err != nil {
		return err
	}
	id, err := uuid.Parse(args[0])
	if err != nil {
		return fmt.Errorf("invalid connection ID: %w", err)
	}
	command := strings.Join(args[1:], " ")
	seconds, _ := cmd.Flags().GetInt("timeout")
	if seconds < 1 || seconds > 75 {
		return fmt.Errorf("--timeout must be between 1 and 75 seconds")
	}
	client, err := newAPIClient(cmd)
	if err != nil {
		return err
	}
	budget := time.Duration(seconds)*time.Second + 30*time.Second
	if client.HTTPClient.Timeout < budget {
		client.HTTPClient.Timeout = budget
	}
	ctx, cancel := context.WithTimeout(cmd.Context(), budget+5*time.Second)
	defer cancel()
	var response json.RawMessage
	endpoint := "/api/workspaces/" + url.PathEscape(workspaceID) + "/servers/" + id.String() + "/operations"
	if err := client.PostJSON(ctx, endpoint, map[string]any{"operation": "exec", "command": command, "timeout_seconds": seconds}, &response); err != nil {
		return err
	}
	return cli.PrintJSON(cmd.OutOrStdout(), response)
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
