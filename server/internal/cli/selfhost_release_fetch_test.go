package cli

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestFetchServerCLIMetadataMarksServerWithoutCLI(t *testing.T) {
	srv := httptest.NewServer(http.NotFoundHandler())
	t.Cleanup(srv.Close)

	_, err := FetchServerCLIMetadata(context.Background(), srv.URL, "mul_test")
	if !errors.Is(err, ErrServerPublishesNoCLI) {
		t.Fatalf("error = %v, want ErrServerPublishesNoCLI", err)
	}
	// Daemons classify the same error by its HTTP status.
	var httpErr *HTTPError
	if !errors.As(err, &httpErr) || httpErr.StatusCode != http.StatusNotFound {
		t.Fatalf("error = %v, want it to keep the 404 HTTPError", err)
	}
}

func TestFetchServerCLIMetadataKeepsOtherFailures(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "down", http.StatusServiceUnavailable)
	}))
	t.Cleanup(srv.Close)

	_, err := FetchServerCLIMetadata(context.Background(), srv.URL, "mul_test")
	if err == nil || errors.Is(err, ErrServerPublishesNoCLI) {
		t.Fatalf("error = %v, want a failure that is not ErrServerPublishesNoCLI", err)
	}
}
