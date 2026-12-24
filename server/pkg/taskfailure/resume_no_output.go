package taskfailure

import "strings"

// resumeNoOutputMaxOutputTokens is how much model output a run may have
// produced and still count as "answered nothing". A resumed session that is
// over the context window ends with a single-token or empty turn (VTX-340
// recorded output_tokens = 1), while any run that really worked — even one
// delivering its result only through tool calls — pays for those calls in
// output tokens.
const resumeNoOutputMaxOutputTokens = 1

// ResumeNoOutputMessage is the failure text recorded for a resumed session
// that produced nothing. It is fixed prose, so the UI never renders an empty
// "completed" reply for a run that did no work.
const ResumeNoOutputMessage = "The resumed session produced no output: no message, no tool call, and an empty result. " +
	"The session was retired so the next run starts with a fresh one."

// ResumeNoOutputCompletion reports whether a run that the backend reported as
// "completed" is really a resumed session that produced nothing at all — the
// shape VTX-340 captured: resume an already saturated session, get a
// status=completed frame with an empty output, a 1-token turn, zero task
// messages and zero tool calls.
//
// Every clause is required, because "completed with empty output" is also the
// legitimate shape of a run that did all its work through tool calls (posting
// comments, pushing code) and wrote no final message. That run has tool calls
// and output tokens, so it never matches. A run that started cold (resumed ==
// false) is never this shape either: with no prior session there is nothing
// saturated to blame, and the empty output stays as valid as it was before.
//
// The daemon applies this before reporting /complete; the server's /complete
// boundary applies the same predicate to evidence it can read from the task
// row, for daemons too old to carry the check.
func ResumeNoOutputCompletion(resumed bool, messages, tools int, output string, outputTokens int64) bool {
	if !resumed {
		return false
	}
	if strings.TrimSpace(output) != "" {
		return false
	}
	if messages != 0 || tools != 0 {
		return false
	}
	return outputTokens <= resumeNoOutputMaxOutputTokens
}
