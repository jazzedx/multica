package workbench

import (
	"regexp"
	"strings"
)

// The workbench keeps its flow state in the requirement issue's own comment
// timeline, exactly as the page reads it (packages/custom-requirements). The
// assistant reads the same markers, so it never needs a table of its own and
// can never disagree with what the page shows.
//
// A workbench-chat comment carries its own marker:
//
//	<!-- workbench:chat role=user -->
//	<!-- workbench:chat role=assistant -->
//
// The role is explicit because both sides of the conversation are posted by
// the signed-in member: the page writes the question and the reply, and the
// author's identity alone cannot say which is which.
const (
	chatRoleUser      = "user"
	chatRoleAssistant = "assistant"
)

var (
	stepMarker          = regexp.MustCompile(`<!--\s*collab:step\s+step=([^\s]+)\s*-->`)
	acceptMarker        = regexp.MustCompile(`<!--\s*collab:accept\s+step=([^\s]+)\s*-->`)
	gateMarker          = regexp.MustCompile(`<!--\s*pipeline:gate\s+gate=([^\s]+)\s*-->`)
	artifactMarker      = regexp.MustCompile(`<!--\s*pipeline:artifact\s+stage=([^\s]+)`)
	returnMarker        = regexp.MustCompile(`<!--\s*collab:return\s+from=([^\s]+)\s+to=([^\s]+)\s*-->`)
	resolveReturnMarker = regexp.MustCompile(`<!--\s*collab:return-resolved\s+from=([^\s]+)\s+to=([^\s]+)\s*-->`)
	dispatchMarker      = regexp.MustCompile(`<!--\s*collab:dispatch\s+([^>]*?)\s*-->`)
	chatMarker          = regexp.MustCompile(`<!--\s*(?:workbench:chat|analysis:session)\s+([^>]*?)\s*-->`)
	markerAttribute     = regexp.MustCompile(`([a-z]+)=([^\s]+)`)
	docMention          = regexp.MustCompile(`\[([^\]]*)\]\(mention://doc/([^)\s]+)\)`)
	markerID            = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)
)

// instructionMarker marks a comment that quotes the registration format as an
// example. Its artifact markers are documentation, not registrations.
const instructionMarker = "pipeline:instruction"

// artifact is one deliverable a stage registered. Only the title is kept: the
// assistant never reads a document body.
type artifact struct {
	step  string
	title string
	docID string
}

// returnFact is a rework sent from one stage back to another; open until a
// later comment resolves it.
type returnFact struct {
	from string
	to   string
	open bool
}

// rootMarkers is the flow state the timeline records.
type rootMarkers struct {
	currentStep   string
	acceptedSteps []string
	approvedGates []string
	artifacts     []artifact
	returns       []returnFact
}

// readRootMarkers reads the flow's state from the issue's comments, oldest
// first. A broken marker is skipped rather than guessed at.
func readRootMarkers(contents []string) rootMarkers {
	var markers rootMarkers
	for _, content := range contents {
		if !strings.Contains(content, "<!--") {
			continue
		}
		instructed := strings.Contains(content, instructionMarker)
		for _, match := range stepMarker.FindAllStringSubmatch(content, -1) {
			if id := markerIDOf(match[1]); id != "" {
				markers.currentStep = id
			}
		}
		for _, match := range acceptMarker.FindAllStringSubmatch(content, -1) {
			if id := markerIDOf(match[1]); id != "" {
				markers.acceptedSteps = appendUnique(markers.acceptedSteps, id)
			}
		}
		for _, match := range gateMarker.FindAllStringSubmatch(content, -1) {
			if id := markerIDOf(match[1]); id != "" {
				markers.approvedGates = appendUnique(markers.approvedGates, id)
			}
		}
		if !instructed {
			for _, match := range artifactMarker.FindAllStringSubmatch(content, -1) {
				if id := markerIDOf(match[1]); id != "" {
					markers.artifacts = append(markers.artifacts, artifactOf(id, content, match[0]))
				}
			}
		}
		for _, match := range returnMarker.FindAllStringSubmatch(content, -1) {
			from, to := markerIDOf(match[1]), markerIDOf(match[2])
			if from != "" && to != "" {
				markers.returns = append(markers.returns, returnFact{from: from, to: to, open: true})
			}
		}
		for _, match := range resolveReturnMarker.FindAllStringSubmatch(content, -1) {
			from, to := markerIDOf(match[1]), markerIDOf(match[2])
			for i := range markers.returns {
				// The oldest open return of this pair is the one being answered.
				if markers.returns[i].open && markers.returns[i].from == from && markers.returns[i].to == to {
					markers.returns[i].open = false
					break
				}
			}
		}
	}
	return markers
}

// artifactOf takes the title from the document mention the registration
// comment carries. Only the title and the id are read; the document body is
// never fetched.
func artifactOf(step, content, marker string) artifact {
	start := strings.Index(content, marker)
	if start < 0 {
		return artifact{step: step, title: step}
	}
	doc := docMention.FindStringSubmatch(content[start:])
	if doc == nil {
		return artifact{step: step, title: step}
	}
	title := strings.TrimSpace(doc[1])
	if title == "" {
		title = step
	}
	return artifact{step: step, title: title, docID: doc[2]}
}

// dispatchRecord is the association a dispatched sub-issue's description
// carries: which stage of the parent it came from and who it went to.
type dispatchRecord struct {
	step       string
	targetKind string
	targetID   string
	mode       string
}

// parseDispatchRecord reads the record marker a sub-issue's description holds.
// A description without a usable marker is not a dispatch of this flow.
func parseDispatchRecord(description string) (dispatchRecord, bool) {
	match := dispatchMarker.FindStringSubmatch(description)
	if match == nil {
		return dispatchRecord{}, false
	}
	values := map[string]string{}
	for _, attribute := range markerAttribute.FindAllStringSubmatch(match[1], -1) {
		values[attribute[1]] = attribute[2]
	}
	step := markerIDOf(values["step"])
	if step == "" {
		return dispatchRecord{}, false
	}
	kind, id, found := strings.Cut(values["target"], ":")
	if !found || kind == "" || id == "" {
		return dispatchRecord{}, false
	}
	return dispatchRecord{step: step, targetKind: kind, targetID: id, mode: values["mode"]}, true
}

// chatRole reports the role a workbench-chat comment declares, and false for
// a comment that is not part of the conversation.
func chatRole(content string) (string, bool) {
	match := chatMarker.FindStringSubmatch(content)
	if match == nil {
		return "", false
	}
	for _, attribute := range markerAttribute.FindAllStringSubmatch(match[1], -1) {
		if attribute[1] != "role" {
			continue
		}
		switch attribute[2] {
		case chatRoleUser, chatRoleAssistant:
			return attribute[2], true
		}
	}
	return "", false
}

func markerIDOf(value string) string {
	if markerID.MatchString(value) {
		return value
	}
	return ""
}

func appendUnique(list []string, value string) []string {
	for _, existing := range list {
		if existing == value {
			return list
		}
	}
	return append(list, value)
}
