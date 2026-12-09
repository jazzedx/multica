//go:build linux || windows

package main

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/spf13/cobra"
	"golang.org/x/term"

	"github.com/multica-ai/multica/server/internal/cli"
	"github.com/multica-ai/multica/server/internal/relayclient"
)

func init() {
	relay := &cobra.Command{Use: "relay", Short: "Manage this machine's workspace relay", GroupID: groupRuntime}
	relay.AddCommand(&cobra.Command{Use: "register", Short: "Register this relay with an HTTPS server", Long: "Read the single-use enrollment code from the terminal or standard input. Use --server-url to select the HTTPS server, or use the configured profile server.", Args: exactArgs(0), RunE: runRelayRegister}, &cobra.Command{Use: "run", Short: "Connect to this profile's registered relay server", Args: exactArgs(0), RunE: runRelay})
	rootCmd.AddCommand(relay)
}

func relayForProfile(cmd *cobra.Command) (*relayclient.Client, error) {
	if err := requireHumanLocalCommand("relay"); err != nil {
		return nil, err
	}
	profile := resolveProfile(cmd)
	if profile != "" && (!filepath.IsLocal(profile) || profile == "." || strings.ContainsAny(profile, `/\`)) {
		return nil, errors.New("invalid relay profile name")
	}
	dir, err := cli.ProfileDir(profile)
	if err != nil {
		return nil, err
	}
	return relayclient.New(dir), nil
}

func runRelayRegister(cmd *cobra.Command, args []string) error {
	c, err := relayForProfile(cmd)
	if err != nil {
		return err
	}
	server := cli.FlagOrEnv(cmd, "server-url", "MULTICA_SERVER_URL", "")
	if server == "" {
		cfg, err := cli.LoadCLIConfigForProfile(resolveProfile(cmd))
		if err != nil {
			return err
		}
		server = cfg.ServerURL
	}
	if server == "" {
		return errors.New("supply --server-url with the HTTPS URL of the issuing Multica server")
	}
	code, err := readRelayCode(cmd.InOrStdin(), cmd.ErrOrStderr())
	if err != nil {
		return err
	}
	if err := c.Enroll(cmd.Context(), server, code); err != nil {
		return err
	}
	fmt.Fprintln(cmd.OutOrStdout(), "Relay registered.")
	return nil
}

func readRelayCode(input io.Reader, prompt io.Writer) (string, error) {
	if f, ok := input.(*os.File); ok && term.IsTerminal(int(f.Fd())) {
		fmt.Fprint(prompt, "Enrollment code: ")
		b, err := term.ReadPassword(int(f.Fd()))
		fmt.Fprintln(prompt)
		if err != nil {
			return "", errors.New("could not read enrollment code")
		}
		return strings.TrimSpace(string(b)), nil
	}
	s := bufio.NewScanner(input)
	s.Buffer(make([]byte, 256), 8194)
	if !s.Scan() {
		return "", errors.New("could not read enrollment code from standard input")
	}
	return strings.TrimSpace(s.Text()), nil
}

func runRelay(cmd *cobra.Command, args []string) error {
	if cmd.Flags().Changed("server-url") {
		return errors.New("relay run uses the HTTPS server saved by relay register")
	}
	c, err := relayForProfile(cmd)
	if err != nil {
		return err
	}
	ctx, cancel := notifyShutdownContext(cmd.Context())
	defer cancel()
	c.Version = version
	err = c.Run(ctx)
	if errors.Is(err, context.Canceled) {
		return nil
	}
	var upgraded *relayclient.UpgradeInstalled
	if errors.As(err, &upgraded) {
		fmt.Fprintln(cmd.ErrOrStderr(), "relay upgraded remotely; restarting")
		cancel()
		if err := restartRelay(upgraded.Path); err != nil {
			return fmt.Errorf("restart upgraded relay: %w", err)
		}
		return nil
	}
	return err
}
