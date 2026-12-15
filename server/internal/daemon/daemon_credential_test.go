package daemon

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/multica-ai/multica/server/internal/cli"
)

func TestAdoptDaemonCredential(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv(cli.TaskConfigRootEnv, "")

	var issued atomic.Int32
	issuing := true
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/daemon/credential" || !issuing {
			http.NotFound(w, r)
			return
		}
		var body map[string]string
		json.NewDecoder(r.Body).Decode(&body)
		if body["daemon_id"] != "daemon-1" || body["profile"] != "" {
			t.Errorf("body = %v", body)
		}
		n := issued.Add(1)
		json.NewEncoder(w).Encode(map[string]string{
			"token": "mdc_issued_for_" + r.Header.Get("Authorization")[len("Bearer "):] + "_" + string(rune('0'+n)),
		})
	}))
	t.Cleanup(srv.Close)

	start := func(login string) *Daemon {
		var buf bytes.Buffer
		d := &Daemon{
			cfg:       Config{ServerBaseURL: srv.URL, DaemonID: "daemon-1"},
			client:    NewClient(srv.URL),
			logger:    captureLogger(&buf),
			userLogin: login,
		}
		d.client.SetToken(login)
		d.adoptDaemonCredential(context.Background())
		return d
	}

	d := start("mul_first")
	if got := d.client.Token(); got != "mdc_issued_for_mul_first_1" {
		t.Fatalf("first start token = %q", got)
	}

	d = start("mul_first")
	if got := d.client.Token(); got != "mdc_issued_for_mul_first_1" || issued.Load() != 1 {
		t.Fatalf("restart token = %q after %d issues, want the stored credential", got, issued.Load())
	}

	d = start("mul_second")
	if got := d.client.Token(); got != "mdc_issued_for_mul_second_2" {
		t.Fatalf("token after login switch = %q", got)
	}

	if !d.recoverRejectedDaemonCredential(context.Background(), &requestError{StatusCode: http.StatusUnauthorized}) {
		t.Fatal("a rejected credential was not recovered")
	}
	if got := d.client.Token(); got != "mdc_issued_for_mul_second_3" {
		t.Fatalf("token after recovery = %q", got)
	}

	if err := cli.ClearDaemonCredential(""); err != nil {
		t.Fatal(err)
	}
	issuing = false
	d = start("mul_second")
	if got := d.client.Token(); got != "mul_second" {
		t.Fatalf("token on a server without credentials = %q, want the user login", got)
	}
	if d.recoverRejectedDaemonCredential(context.Background(), &requestError{StatusCode: http.StatusUnauthorized}) {
		t.Fatal("recovery claimed to change a user login")
	}
}
