package platformusage

import "github.com/multica-ai/multica/server/internal/repoactivity"

// OriginCounts is one workspace's commits of the period split by how they
// were produced, using the same four origins the code pipeline board's
// evidence chain classifies (server/internal/repoactivity/origin.go).
type OriginCounts struct {
	Total           int64 `json:"total"`
	Multica         int64 `json:"multica"`
	MulticaInferred int64 `json:"multica_inferred"`
	AiOutside       int64 `json:"ai_outside"`
	Other           int64 `json:"other"`
	// AgentShare is (multica + multica_inferred) / total, or null when the
	// workspace had no commit in the period: an empty ratio is not zero.
	AgentShare *float64 `json:"agent_share"`
}

// AgentCommits is the number of commits Multica's agents produced, confirmed
// plus inferred push evidence.
func (o OriginCounts) AgentCommits() int64 {
	return o.Multica + o.MulticaInferred
}

// AddClass folds one origin class's commit count into the totals. An origin
// outside the four named classes counts as other, the same fallback the
// classification uses.
func (o *OriginCounts) AddClass(origin string, count int64) {
	o.Total += count
	switch origin {
	case repoactivity.OriginMultica:
		o.Multica += count
	case repoactivity.OriginMulticaInferred:
		o.MulticaInferred += count
	case repoactivity.OriginAiOutside:
		o.AiOutside += count
	default:
		o.Other += count
	}
}

// Add folds another origin count into this one.
func (o *OriginCounts) Add(other OriginCounts) {
	o.Total += other.Total
	o.Multica += other.Multica
	o.MulticaInferred += other.MulticaInferred
	o.AiOutside += other.AiOutside
	o.Other += other.Other
}

// Finish fills AgentShare from the folded counts. Call it once after every Add.
func (o *OriginCounts) Finish() {
	if o.Total <= 0 {
		o.AgentShare = nil
		return
	}
	share := float64(o.AgentCommits()) / float64(o.Total)
	o.AgentShare = &share
}
