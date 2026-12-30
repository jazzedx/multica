import { expect, it } from "vitest";
import { MAX_AT_ACCOUNTS, parseRosterRows, RosterParseError } from "./roster";

it("parses the WeLink group roster columns and skips duplicate or empty accounts", () => {
  const members = parseRosterRows([
    ["群组", "账号", "工号", "中文名", "英文名", "昵称", "部门"],
    ["杨荣锋,廖子杰,郑聪", "2r56cmn29hdw@57bb962c04", 13311, "杨荣锋", "yangrongfeng", "", "CAD产品部"],
    ["杨荣锋,廖子杰,郑聪", "2r56cmn29hdw@57bb962c04", "13311", "重复", "", "", ""],
    ["杨荣锋,廖子杰,郑聪", "", "", "空账号", "", "", ""],
    ["杨荣锋,廖子杰,郑聪", "4mi7bd1an3r1@57bb962c04", "15140", "廖子杰", "liaozijie", "杰", "CAD产品部"],
  ]);
  expect(members).toHaveLength(2);
  expect(members[0]!).toEqual({
    account: "2r56cmn29hdw@57bb962c04",
    employee_no: "13311",
    name: "杨荣锋",
    english_name: "yangrongfeng",
    nickname: "",
    department: "CAD产品部",
  });
  expect(members[1]!.name).toBe("廖子杰");
});

it("accepts English header aliases", () => {
  const members = parseRosterRows([
    ["Account", "Employee No", "Name", "Department"],
    ["acct-1", "1001", "Zhang San", "CAD"],
  ]);
  expect(members[0]!.account).toBe("acct-1");
  expect(members[0]!.employee_no).toBe("1001");
});

it("rejects a roster without an account column or valid accounts", () => {
  expect(() => parseRosterRows([["群组", "中文名"], ["g", "杨荣锋"]])).toThrowError(RosterParseError);
  try {
    parseRosterRows([["群组", "账号"], ["g", ""]]);
    throw new Error("expected account_empty");
  } catch (error) {
    expect(error).toBeInstanceOf(RosterParseError);
    expect((error as RosterParseError).code).toBe("account_empty");
  }
  expect(MAX_AT_ACCOUNTS).toBe(10);
});
