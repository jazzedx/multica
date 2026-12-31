package dispatchcli

import (
	"context"
	"errors"
	"net/http"
	"testing"

	"github.com/spf13/cobra"
)

type fake struct {
	API
	posts  int
	header map[string]string
}

func (f *fake) PostJSONWithHeaders(_ context.Context, _ string, _ any, h map[string]string, _ any) (http.Header, error) {
	f.posts++
	f.header = h
	return nil, errors.New("response not available")
}

func TestRerunRequiresAnExplicitFreshConfirmation(t *testing.T) {
	const key = "2d6507ef-cea4-4429-b757-243096efd434"
	c := &cobra.Command{}
	Flags(c, "rerun-task")
	c.Flags().Bool("fresh", false, "")
	client := &fake{}
	post := func() {
		t.Helper()
		if err := Post(t.Context(), c, client, "/rerun", nil, nil); err == nil {
			t.Fatal("expected rejection or lost response")
		}
	}
	if err := c.Flags().Set("confirm-alternative", "approval"); err != nil {
		t.Fatal(err)
	}
	post()
	if err := c.Flags().Set("idempotency-key", key); err != nil {
		t.Fatal(err)
	}
	post()
	if client.posts != 0 {
		t.Fatal("issued write before explicit confirmation")
	}
	if err := c.Flags().Set("fresh", "true"); err != nil {
		t.Fatal(err)
	}
	post()
	if client.posts != 1 || client.header["Idempotency-Key"] != key || client.header["Confirm-Dispatch-Alternative"] != "approval" {
		t.Fatal("request retried or identity lost")
	}
}
