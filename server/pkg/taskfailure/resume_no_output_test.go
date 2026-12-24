package taskfailure

import "testing"

func TestResumeNoOutputCompletion(t *testing.T) {
	cases := []struct {
		name         string
		resumed      bool
		messages     int
		tools        int
		output       string
		outputTokens int64
		want         bool
	}{
		{
			name: "VTX-340 resumed empty 1-token completion", resumed: true,
			output: "", outputTokens: 1, want: true,
		},
		{
			name: "resumed empty completion with no usage at all", resumed: true,
			output: "", outputTokens: 0, want: true,
		},
		{
			name: "resumed completion that narrated through a message", resumed: true, messages: 1,
			output: "", outputTokens: 1, want: false,
		},
		{
			name: "resumed completion that ran a tool", resumed: true, tools: 1,
			output: "", outputTokens: 0, want: false,
		},
		{
			name: "resumed completion with more than one output token", resumed: true,
			output: "", outputTokens: 2, want: false,
		},
		{
			name: "resumed completion with a real answer", resumed: true,
			output: "Done.", outputTokens: 1, want: false,
		},
		{
			name: "cold run with empty output stays a valid completion", resumed: false,
			output: "", outputTokens: 1, want: false,
		},
		{
			name: "tool-driven completion with no final text", resumed: false, tools: 4,
			output: "", outputTokens: 900, want: false,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := ResumeNoOutputCompletion(tc.resumed, tc.messages, tc.tools, tc.output, tc.outputTokens); got != tc.want {
				t.Fatalf("ResumeNoOutputCompletion(%v, %d, %d, %q, %d) = %v, want %v",
					tc.resumed, tc.messages, tc.tools, tc.output, tc.outputTokens, got, tc.want)
			}
		})
	}
}

// The fixed failure text must not read as provider context-exhaustion prose
// by itself: it is reported with an explicit reason, and a later classifier
// pass over the same text should not silently rename it.
func TestResumeNoOutputMessageIsPlainProse(t *testing.T) {
	if ResumeNoOutputMessage == "" {
		t.Fatal("ResumeNoOutputMessage must not be empty")
	}
	if Classify(ResumeNoOutputMessage) == ReasonAgentContextOverflow {
		t.Fatalf("ResumeNoOutputMessage must not classify by text alone: %q", ResumeNoOutputMessage)
	}
}
