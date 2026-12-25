// @vitest-environment node
import { describe, expect, it } from "vitest";
import { contentMentionsUser } from "./mention-filter";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";

describe("contentMentionsUser", () => {
  it("matches a direct member mention", () => {
    expect(contentMentionsUser(`[@Alice](mention://member/${USER_ID}) please review`, USER_ID)).toBe(true);
  });

  it("matches an @all broadcast", () => {
    expect(contentMentionsUser("[@所有人](mention://all/all) heads up", USER_ID)).toBe(true);
  });

  it("ignores mentions of other members and agents", () => {
    expect(contentMentionsUser(`[@Bob](mention://member/${OTHER_ID})`, USER_ID)).toBe(false);
    expect(contentMentionsUser(`[@Agent](mention://agent/${USER_ID})`, USER_ID)).toBe(false);
    expect(contentMentionsUser("plain text with no mentions", USER_ID)).toBe(false);
  });

  it("ignores mention syntax inside fenced and inline code", () => {
    const fenced = "```md\n[@Alice](mention://member/" + USER_ID + ")\n```";
    expect(contentMentionsUser(fenced, USER_ID)).toBe(false);
    expect(contentMentionsUser("`[@Alice](mention://member/" + USER_ID + ")`", USER_ID)).toBe(false);
  });

  it("matches a squad mention when the user belongs to that squad", () => {
    const content = "[@小队](mention://squad/squad-1) please check";
    expect(contentMentionsUser(content, USER_ID)).toBe(false);
    expect(contentMentionsUser(content, USER_ID, ["squad-1"])).toBe(true);
    expect(contentMentionsUser(content, USER_ID, new Set(["other-squad"]))).toBe(false);
  });

  it("returns false for missing content or user", () => {
    expect(contentMentionsUser(undefined, USER_ID)).toBe(false);
    expect(contentMentionsUser("[@Alice](mention://member/" + USER_ID + ")", undefined)).toBe(false);
  });
});
