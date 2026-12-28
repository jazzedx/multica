package runoutcome

import "testing"

func TestClassify(t *testing.T) {
	cases := []struct {
		name   string
		raw    string
		status string
		err    string
		want   Class
	}{
		{"normal end turn", "end_turn", "completed", "", ClassCompleted},
		{"dsh max tokens", "max_tokens", "failed", "dsh stopped", ClassOutputLimit},
		{"dsh hyphen max tokens", "max-tokens", "failed", "dsh stopped", ClassOutputLimit},
		{"length", "length", "failed", "", ClassOutputLimit},
		{"refusal", "refusal", "failed", "", ClassError},
		{"cancelled raw", "cancelled", "cancelled", "", ClassCancelled},
		{"cancelled by status", "", "cancelled", "", ClassCancelled},
		{"timeout by status", "", "timeout", "", ClassInterrupted},
		{"failed with error", "", "failed", "boom", ClassError},
		{"failed without error", "", "failed", "", ClassUnreported},
		{"completed without raw", "", "completed", "", ClassUnreported},
		{"unknown raw", "some_new_reason", "failed", "x", ClassUnknown},
		{"empty everything", "", "", "", ClassUnreported},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := Classify(tc.raw, tc.status, tc.err); got != tc.want {
				t.Fatalf("Classify(%q, %q, %q) = %q, want %q", tc.raw, tc.status, tc.err, got, tc.want)
			}
		})
	}
}

func TestNormalizeFillsClassOnce(t *testing.T) {
	if Normalize(nil, "failed", "x") != nil {
		t.Fatal("nil outcome must stay nil")
	}
	o := &Outcome{StopReason: "max_tokens"}
	Normalize(o, "failed", "cut off")
	if o.StopReasonClass != ClassOutputLimit {
		t.Fatalf("class = %q, want %q", o.StopReasonClass, ClassOutputLimit)
	}
	o2 := &Outcome{StopReason: "max_tokens", StopReasonClass: ClassError}
	Normalize(o2, "failed", "cut off")
	if o2.StopReasonClass != ClassError {
		t.Fatalf("existing class overwritten: %q", o2.StopReasonClass)
	}
}
