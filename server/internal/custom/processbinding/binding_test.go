package processbinding

import "testing"

func TestPoolRebindsOnlyCurrentClaim(t *testing.T) {
	key := "synthetic-pool"
	Turn(key, map[string]string{"MULTICA_TASK_ID": "one", "MULTICA_RECOVERY_CLAIM": "first", "MULTICA_TOKEN": "private"})
	defer Forget(key)
	var current Claim
	Watch(key, func(c Claim) { current = c })
	if current.TaskID != "one" || current.DispatchedAt != "first" {
		t.Fatal("initial claim missing")
	}
	Turn(key, nil)
	if current != (Claim{}) {
		t.Fatal("idle pool retained an old claim")
	}
	Turn(key, map[string]string{"MULTICA_TASK_ID": "two", "MULTICA_RECOVERY_CLAIM": "second"})
	if current.TaskID != "two" || current.DispatchedAt != "second" {
		t.Fatal("second claim did not replace first")
	}
}
