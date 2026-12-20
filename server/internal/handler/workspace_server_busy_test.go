package handler

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/multica-ai/multica/server/internal/serverconn"
	"github.com/multica-ai/multica/server/internal/util/secretbox"
)

// With every connection slot taken, a sample request answers with the stored
// sample, marked stale, instead of a "connections busy" error.
func TestServeSampleFallsBackToStoredSampleWhenBusy(t *testing.T) {
	box, err := secretbox.New(bytes.Repeat([]byte{9}, 32))
	if err != nil {
		t.Fatal(err)
	}
	h := &Handler{VCSSecretBox: box}
	target := serverconn.Target{Name: "busy", Protocol: "ftp", Host: "203.0.113.10", Port: 21, Username: "viewer", AuthType: "password"}
	old := time.Now().Add(-time.Hour)
	stored := &serverconn.Sample{Status: "available", SampledAt: old, LastSuccess: &old}
	s := savedServer{serverSummary: serverSummary{Workspace: uuid.NewString(), ID: uuid.NewString(), Target: target}, sample: stored}
	if s.cipher, err = box.SealWithAAD([]byte("fixture"), s.aad()); err != nil {
		t.Fatal(err)
	}

	for range cap(serverSlots) {
		serverSlots <- struct{}{}
	}
	t.Cleanup(func() {
		for range cap(serverSlots) {
			<-serverSlots
		}
	})

	w := httptest.NewRecorder()
	h.serveSample(w, httptest.NewRequest("GET", "/sample", nil), s)
	var got serverconn.Sample
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &got) != nil || got.Status != "stale" || !got.SampledAt.Equal(old) {
		t.Fatalf("busy sample returned %d %s", w.Code, w.Body.String())
	}

	s.sample = nil
	w = httptest.NewRecorder()
	h.serveSample(w, httptest.NewRequest("GET", "/sample", nil), s)
	if w.Code != 429 {
		t.Fatalf("busy sample without a stored one returned %d %s", w.Code, w.Body.String())
	}
}
