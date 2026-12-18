// @vitest-environment node
import { describe, expect, it } from "vitest";
import { ApiError } from "../api/errors";
import { definitionInUseUsages } from "./definition-sharing";

describe("definitionInUseUsages", () => {
  it("reads the usages of a definition-in-use conflict", () => {
    const err = new ApiError("in use", 409, "Conflict", {
      code: "agent_definition_in_use",
      usages: [{ kind: "squad_leader", id: "s1", name: "Review squad" }, { kind: 1 }],
    });
    expect(definitionInUseUsages(err)).toEqual([
      { kind: "squad_leader", id: "s1", name: "Review squad" },
      { kind: "", id: "", name: "" },
    ]);
  });

  it("falls back to no usages on a malformed body", () => {
    const err = new ApiError("in use", 409, "Conflict", { code: "agent_definition_in_use", usages: "x" });
    expect(definitionInUseUsages(err)).toEqual([]);
  });

  it("ignores other errors", () => {
    expect(definitionInUseUsages(new ApiError("no", 409, "Conflict", { code: "other" }))).toBeNull();
    expect(definitionInUseUsages(new Error("no"))).toBeNull();
  });
});
