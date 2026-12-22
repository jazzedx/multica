package handler

import (
	"testing"

	"github.com/google/uuid"
)

// A workspace that registers a station gets its built-in MCP adapters working
// without the deployment adding a key per station: the adapters reach the sites
// the station itself names.
func TestRegisteredStationMayUseItsBuiltInAdapters(t *testing.T) {
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", "")
	relayID := uuid.NewString()
	for _, adapter := range []string{"ones", "ones-wiki", "confluence", "sonarqube", "devops", "rbt", "nexus"} {
		if !testHandler.relayPersonalAllowed(relayID, "", adapter) {
			t.Fatalf("adapter %q refused on a registered station", adapter)
		}
	}
	if testHandler.relayPersonalAllowed(relayID, "", "custom") {
		t.Fatal("an adapter the station does not carry was allowed")
	}
	if testHandler.relayPersonalAllowed(relayID, "https://mcp.example.com/rpc", "confluence") {
		t.Fatal("an adapter call naming its own destination was allowed")
	}
}

// A destination a workspace setting chooses still needs the deployment to list
// it: that is where a member's credential would actually land.
func TestWorkspaceChosenDestinationNeedsADeploymentEntry(t *testing.T) {
	relayID := uuid.NewString()
	const target = "https://mcp.example.com/rpc"
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", "")
	if testHandler.relayPersonalAllowed(relayID, target, "") {
		t.Fatal("an unlisted destination was allowed")
	}
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", `{"`+relayID+`":["`+target+`"]}`)
	if !testHandler.relayPersonalAllowed(relayID, target, "") {
		t.Fatal("a destination listed for this station was refused")
	}
	if testHandler.relayPersonalAllowed(uuid.NewString(), target, "") {
		t.Fatal("a destination listed for one station was allowed on another")
	}
}

// "*" authorizes a destination once for every station, including the ones
// registered later, so adding a workspace does not mean editing the deployment.
func TestAllowAllEntryCoversStationsRegisteredLater(t *testing.T) {
	const target = "https://gitlab.example.org"
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", `{"*":["`+target+`"]}`)
	if !testHandler.relayPersonalAllowed(uuid.NewString(), target, "") {
		t.Fatal("a destination listed under * was refused for a new station")
	}
	if testHandler.relayPersonalAllowed(uuid.NewString(), "https://other.example.org", "") {
		t.Fatal("a destination that is not listed was allowed")
	}
}

// An entry for one station is the operator's decision about that station, even
// when it lists nothing: that is how a single station opts out.
func TestStationEntryAloneCanTurnPersonalUseOff(t *testing.T) {
	relayID, other := uuid.NewString(), uuid.NewString()
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", `{"`+relayID+`":[]}`)
	if testHandler.relayPersonalAllowed(relayID, "", "confluence") {
		t.Fatal("a station the operator listed with nothing still ran its adapters")
	}
	if !testHandler.relayPersonalAllowed(other, "", "confluence") {
		t.Fatal("listing one station turned adapters off everywhere")
	}
}

// Only a plain HTTPS destination is a destination: an adapter call never picks
// its own site, and these forms were never accepted.
func TestPersonalAuthorityRefusesMalformedDestinations(t *testing.T) {
	relayID := uuid.NewString()
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", `{"*":["http://mcp.example.com","https://mcp.example.com"]}`)
	if testHandler.relayPersonalAllowed(relayID, "http://mcp.example.com", "") {
		t.Fatal("a plain-HTTP destination was allowed")
	}
	if testHandler.relayPersonalAllowed(relayID, "https://user@mcp.example.com", "") {
		t.Fatal("a destination carrying credentials was allowed")
	}
	if testHandler.relayPersonalAllowed("not-a-uuid", "https://mcp.example.com", "") {
		t.Fatal("an invalid relay id was allowed")
	}
}

func TestRelayGitTokenGrantIsNarrow(t *testing.T) {
	const target = "https://forge.example.org"
	id := uuid.NewString()
	t.Setenv("MULTICA_RELAY_PERSONAL_TARGETS", "")
	t.Setenv("MULTICA_RELAY_GIT_TOKEN_TARGETS", `{"`+id+`":["`+target+`"],"*":["`+target+`"]}`)
	if !testHandler.relayGitTokenAllowed(id, "gitea", target) {
		t.Fatal("approved backup refused")
	}
	if testHandler.relayGitTokenAllowed(uuid.NewString(), "gitea", target) || testHandler.relayGitTokenAllowed(id, "gitea", target+"/other") || testHandler.relayGitTokenAllowed(id, "gitlab", target) || testHandler.relayPersonalAllowed(id, target, "") {
		t.Fatal("grant leaked across station, target or credential type")
	}
}
