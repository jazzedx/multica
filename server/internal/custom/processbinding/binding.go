// Package processbinding follows a pooled process as its active turn changes.
// Only claim identifiers are retained; the task environment is never copied.
package processbinding

import (
	"sync"
	"time"
)

type Claim struct {
	TaskID       string `json:"task_id,omitempty"`
	RuntimeID    string `json:"runtime_id,omitempty"`
	DispatchedAt string `json:"dispatched_at,omitempty"`
}
type slot struct {
	claim   Claim
	publish func(Claim)
	at      time.Time
}

var registry = struct {
	sync.Mutex
	slots map[string]slot
}{slots: make(map[string]slot)}

func From(env map[string]string) Claim {
	return Claim{TaskID: env["MULTICA_TASK_ID"], RuntimeID: env["MULTICA_RECOVERY_RUNTIME"], DispatchedAt: env["MULTICA_RECOVERY_CLAIM"]}
}

// Turn follows the successful atomic replacement of a private overlay. An
// inactive pool entry has no current generation. Bound writers publish
// synchronously so a crash cannot leave a later task attached to an old turn.
func Turn(path string, env map[string]string) {
	registry.Lock()
	defer registry.Unlock()
	s := registry.slots[path]
	s.claim = From(env)
	s.at = time.Now()
	if s.publish != nil {
		s.publish(s.claim)
	} else if s.claim.TaskID == "" {
		delete(registry.slots, path)
		return
	}
	registry.slots[path] = s
	if len(registry.slots) > 128 {
		for k, v := range registry.slots {
			if v.publish == nil && time.Since(v.at) > time.Hour {
				delete(registry.slots, k)
			}
		}
	}
}

func Watch(path string, publish func(Claim)) {
	registry.Lock()
	defer registry.Unlock()
	s := registry.slots[path]
	s.publish = publish
	registry.slots[path] = s
	publish(s.claim)
}
func Forget(path string) {
	if path == "" {
		return
	}
	registry.Lock()
	defer registry.Unlock()
	delete(registry.slots, path)
}
