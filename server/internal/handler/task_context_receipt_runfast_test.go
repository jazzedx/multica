package handler

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/custom/runfast"
)

func TestContextReceiptValidRunfastMatrix(t *testing.T) {
	valid := func(mutate func(*contextReceipt)) bool {
		r := contextReceipt{SchemaVersion: 1, Runtime: "claude"}
		mutate(&r)
		return r.valid()
	}
	if !valid(func(*contextReceipt) {}) {
		t.Fatal("legacy receipt without runfast fields must stay valid")
	}
	if !valid(func(r *contextReceipt) { r.StablePrefixSHA256 = strings.Repeat("a", 32) }) {
		t.Fatal("32-char stable_prefix_sha256 must be valid")
	}
	if valid(func(r *contextReceipt) { r.StablePrefixSHA256 = strings.Repeat("a", 33) }) {
		t.Fatal("33-char stable_prefix_sha256 must be invalid")
	}
	if !valid(func(r *contextReceipt) { r.StablePrefixBytes = 0 }) {
		t.Fatal("zero stable_prefix_bytes must be valid")
	}
	if valid(func(r *contextReceipt) { r.StablePrefixBytes = -1 }) {
		t.Fatal("negative stable_prefix_bytes must be invalid")
	}
	for _, value := range []string{
		runfast.WarmReuseFallbackFresh,
		runfast.WarmReuseReusedSessionWorkdir,
		runfast.WarmReuseReusedWorkdir,
		runfast.WarmReuseReusedSession,
		runfast.WarmReuseCold,
	} {
		if !valid(func(r *contextReceipt) { r.WarmReuse = value }) {
			t.Fatalf("warm_reuse %q must be valid", value)
		}
	}
	if valid(func(r *contextReceipt) { r.WarmReuse = "bogus" }) {
		t.Fatal("unknown warm_reuse must be invalid")
	}
}

func runfastReceiptFixture() map[string]any {
	receipt := sampleContextReceipt()
	receipt["stable_prefix_sha256"] = "abcdef012345"
	receipt["stable_prefix_bytes"] = 19022
	receipt["warm_reuse"] = runfast.WarmReuseReusedSession
	return receipt
}

func TestTaskContextReceipt_RunfastReportThenRead(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	issueID, taskID := contextReceiptFixture(t, "runfast read")

	reportContextReceipt(t, taskID, runfastReceiptFixture()).Want(http.StatusNoContent)

	var got contextReceiptResponse
	getContextReceipt(t, taskID, testUserID).Want(http.StatusOK).JSON(&got)
	if got.Receipt == nil {
		t.Fatal("receipt is nil")
	}
	if got.Receipt.StablePrefixSHA256 != "abcdef012345" ||
		got.Receipt.StablePrefixBytes != 19022 ||
		got.Receipt.WarmReuse != runfast.WarmReuseReusedSession {
		t.Fatalf("runfast fields = %+v", got.Receipt)
	}

	var stored string
	if err := testPool.QueryRow(context.Background(),
		`SELECT receipt::text FROM task_context_receipt WHERE task_id = $1 AND issue_id = $2`, taskID, issueID,
	).Scan(&stored); err != nil {
		t.Fatalf("load stored receipt: %v", err)
	}
	var storedMap map[string]json.RawMessage
	if err := json.Unmarshal([]byte(stored), &storedMap); err != nil {
		t.Fatalf("decode stored receipt: %v", err)
	}
	if string(storedMap["stable_prefix_sha256"]) != `"abcdef012345"` ||
		string(storedMap["stable_prefix_bytes"]) != `19022` ||
		string(storedMap["warm_reuse"]) != `"reused_session"` {
		t.Fatalf("stored runfast fields = %s / %s / %s",
			storedMap["stable_prefix_sha256"], storedMap["stable_prefix_bytes"], storedMap["warm_reuse"])
	}

	// A receipt from an older daemon omits all three fields and must still be
	// accepted and readable.
	reportContextReceipt(t, taskID, sampleContextReceipt()).Want(http.StatusNoContent)
	var legacy contextReceiptResponse
	getContextReceipt(t, taskID, testUserID).Want(http.StatusOK).JSON(&legacy)
	if legacy.Receipt == nil || legacy.Receipt.StablePrefixSHA256 != "" ||
		legacy.Receipt.StablePrefixBytes != 0 || legacy.Receipt.WarmReuse != "" {
		t.Fatalf("legacy receipt read back = %+v", legacy.Receipt)
	}
}

func TestTaskContextReceipt_RunfastRejectsInvalid(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	_, taskID := contextReceiptFixture(t, "runfast invalid")

	cases := []struct {
		name   string
		mutate func(map[string]any)
	}{
		{name: "unknown warm_reuse", mutate: func(m map[string]any) { m["warm_reuse"] = "bogus" }},
		{name: "sha too long", mutate: func(m map[string]any) { m["stable_prefix_sha256"] = strings.Repeat("a", 33) }},
		{name: "negative bytes", mutate: func(m map[string]any) { m["stable_prefix_bytes"] = -1 }},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			receipt := runfastReceiptFixture()
			tc.mutate(receipt)
			reportContextReceipt(t, taskID, receipt).Want(http.StatusBadRequest)
		})
	}
	if n := dbfx.Count(t, `SELECT count(*) FROM task_context_receipt WHERE task_id = $1`, taskID); n != 0 {
		t.Fatalf("rejected receipts stored %d rows", n)
	}
}

func TestTaskContextReceipt_RunfastAcceptsBoundary(t *testing.T) {
	if testHandler == nil {
		t.Skip("database not available")
	}
	_, taskID := contextReceiptFixture(t, "runfast boundary")
	receipt := runfastReceiptFixture()
	receipt["stable_prefix_sha256"] = strings.Repeat("a", 32)
	reportContextReceipt(t, taskID, receipt).Want(http.StatusNoContent)
	var got contextReceiptResponse
	getContextReceipt(t, taskID, testUserID).Want(http.StatusOK).JSON(&got)
	if got.Receipt == nil || got.Receipt.StablePrefixSHA256 != strings.Repeat("a", 32) {
		t.Fatalf("boundary receipt = %+v", got.Receipt)
	}
}
