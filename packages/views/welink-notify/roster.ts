import type { WelinkGroupRosterMember } from "@multica/core/welink-notify";

/** Mirrors the server's roster bounds. */
export const MAX_ROSTER_MEMBERS = 500;
export const MAX_AT_ACCOUNTS = 10;

export type RosterParseErrorCode =
  | "invalid_file"
  | "account_missing"
  | "account_empty"
  | "limit";

export class RosterParseError extends Error {
  readonly code: RosterParseErrorCode;

  constructor(code: RosterParseErrorCode) {
    super(code);
    this.name = "RosterParseError";
    this.code = code;
  }
}

type RosterField = keyof WelinkGroupRosterMember;

// WeLink's exported group roster uses the Chinese headers; accept common
// English aliases too so an edited sheet still parses.
const HEADER_ALIASES: Record<RosterField, string[]> = {
  account: ["账号", "帐号", "account", "userid", "user_id", "we码账号"],
  employee_no: ["工号", "employee_no", "employee no", "employeeno", "employee_id", "jobnumber"],
  name: ["中文名", "姓名", "name", "chinese_name"],
  english_name: ["英文名", "english_name", "englishname", "english name"],
  nickname: ["昵称", "nickname"],
  department: ["部门", "department", "dept"],
};

function normalizeHeader(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString();
  return String(value).trim();
}

function headerIndex(header: unknown[], field: RosterField): number {
  const aliases = new Set((HEADER_ALIASES[field] ?? []).map(normalizeHeader));
  return header.findIndex((cell) => aliases.has(normalizeHeader(cell)));
}

/**
 * Parses the rows of a WeLink group roster sheet. The first non-empty row is
 * the header; the 账号 column is required and identifies the WeLink account
 * used to @ the member.
 */
export function parseRosterRows(rows: unknown[][]): WelinkGroupRosterMember[] {
  const headerRowIndex = rows.findIndex((row) => row.some((cell) => cellText(cell) !== ""));
  if (headerRowIndex < 0) throw new RosterParseError("account_empty");
  const header = rows[headerRowIndex] ?? [];
  const accountIndex = headerIndex(header, "account");
  if (accountIndex < 0) throw new RosterParseError("account_missing");
  const employeeIndex = headerIndex(header, "employee_no");
  const nameIndex = headerIndex(header, "name");
  const englishIndex = headerIndex(header, "english_name");
  const nicknameIndex = headerIndex(header, "nickname");
  const departmentIndex = headerIndex(header, "department");

  const seen = new Set<string>();
  const members: WelinkGroupRosterMember[] = [];
  for (let i = headerRowIndex + 1; i < rows.length; i += 1) {
    const row = rows[i] ?? [];
    const account = cellText(row[accountIndex]);
    if (!account || seen.has(account)) continue;
    seen.add(account);
    members.push({
      account,
      employee_no: employeeIndex >= 0 ? cellText(row[employeeIndex]) : "",
      name: nameIndex >= 0 ? cellText(row[nameIndex]) : "",
      english_name: englishIndex >= 0 ? cellText(row[englishIndex]) : "",
      nickname: nicknameIndex >= 0 ? cellText(row[nicknameIndex]) : "",
      department: departmentIndex >= 0 ? cellText(row[departmentIndex]) : "",
    });
  }
  if (members.length === 0) throw new RosterParseError("account_empty");
  if (members.length > MAX_ROSTER_MEMBERS) throw new RosterParseError("limit");
  return members;
}

/** Reads the first worksheet of an uploaded .xlsx roster file. */
export async function parseRosterFile(file: Blob): Promise<WelinkGroupRosterMember[]> {
  let sheets: { data: unknown[][] }[];
  try {
    const { default: readXlsxFile } = await import("read-excel-file/universal-single-thread");
    sheets = await readXlsxFile(file);
  } catch {
    throw new RosterParseError("invalid_file");
  }
  const data = sheets[0]?.data ?? [];
  return parseRosterRows(data);
}
