// @vitest-environment node

import { describe, expect, it } from "vitest";
import type { OriginTotals, Repository, RepositoryActivity } from "@multica/core/resources";
import {
  ambiguousRepositoryNames,
  commitRowsFromActivity,
  countCommitsAwaitingDeploy,
  computeWaitHours,
  extractTaskId,
  groupCommitsByAuthor,
  isMergeCommit,
  isMulticaRepo,
  listableCommits,
  memberFilterOptions,
  mapMergeRow,
  mergeRowsFromActivity,
  normalizeOrigin,
  originShare,
  pickPipelineRepos,
  pipelineGroupPage,
  pipelinePage,
  resolveTaskId,
  versionCardState,
} from "./pipeline-board-model";

const totals = (scope: number, multica: number, multicaInferred = 0, aiOutside = 0): OriginTotals => ({
  scope,
  multica,
  multica_inferred: multicaInferred,
  ai_outside: aiOutside,
  other: scope - multica - multicaInferred - aiOutside,
});

function activity(commits: Array<Record<string, unknown>>, merges: RepositoryActivity["merges"] = []): RepositoryActivity {
  return {
    summary: { commits: commits.length, merges: merges.length, commit_additions: 0, commit_deletions: 0, merge_additions: 0, merge_deletions: 0 },
    contributors: [],
    commits: commits as RepositoryActivity["commits"],
    merges,
    buckets: [],
    page: 1,
    per_page: 100,
    has_more: false,
    has_more_merges: false,
    open_merges: [],
    partial: false,
  } as unknown as RepositoryActivity;
}

const repo = (id: string, name: string, provider = "gitea"): Repository =>
  ({ id, name, provider, status: "ready" }) as Repository;

describe("pickPipelineRepos", () => {
  it("prefers the aggregate repository and otherwise the first ready one by name", () => {
    const repos = [repo("1", "multica"), repo("2", "ps-vertex-solution"), repo("3", "zzz-not-ready", "gitea")];
    repos[2]!.status = "pending" as Repository["status"];
    expect(pickPipelineRepos(repos).primary?.id).toBe("2");
    expect(pickPipelineRepos([repo("1", "multica"), repo("2", "zzz")]).primary?.id).toBe("1");
    expect(pickPipelineRepos([]).primary).toBeUndefined();
  });

  it("flags repository names that occur under more than one owner", () => {
    const repos = [repo("1", "ps-vertex-solution", "gitea"), repo("2", "ps-vertex-solution", "gitlab"), repo("3", "multica")];
    expect([...ambiguousRepositoryNames(repos)]).toEqual(["ps-vertex-solution"]);
    expect(ambiguousRepositoryNames([repo("3", "multica")]).size).toBe(0);
  });
});

describe("extractTaskId", () => {
  it("matches only the workspace prefix", () => {
    expect(extractTaskId("VTX-17 deploy", "VTX")).toBe("VTX-17");
    expect(extractTaskId("vert-33019 chore", "VERT")).toBe("VERT-33019");
    expect(extractTaskId("VTX-12 fix", "OPS")).toBeNull();
    expect(extractTaskId("no task here", "VTX")).toBeNull();
  });

  it("links nothing until the workspace prefix is known", () => {
    expect(extractTaskId("VTX-17 deploy")).toBeNull();
    expect(extractTaskId("VERT-33019 chore", null)).toBeNull();
  });
});

describe("computeWaitHours", () => {
  it("measures hours between created and merged", () => {
    expect(computeWaitHours("2026-12-01T00:00:00Z", "2026-12-01T06:30:00Z")).toBeCloseTo(6.5);
  });

  it("does not count unknown timestamps as years in review", () => {
    expect(computeWaitHours("0001-01-01T00:00:00Z", "2026-01-01T00:00:00Z")).toBeNull();
  });
});

describe("mapMergeRow", () => {
  it("reads task id from branch when title has none", () => {
    const row = mapMergeRow(
      {
        number: 1,
        title: "deploy config",
        pr_created_at: "2026-12-01T00:00:00Z",
        merged_at: "2026-12-01T01:00:00Z",
        branch: "agent/VTX-9-fix",
        author: "bot",
        attribution: "agent",
        additions: 1,
        deletions: 0,
      },
      "VTX",
    );
    expect(row.taskId).toBe("VTX-9");
    expect(row.waitHours).toBe(1);
    expect(row.origin).toBeNull();
  });

  it("keeps the origin the backend reported and drops one it does not know", () => {
    const base = { number: 2, title: "via agent", author: "ann", merged_at: "2026-12-01T01:00:00Z", additions: 1, deletions: 0 };
    expect(mapMergeRow({ ...base, origin: "multica" } as never, "VTX").origin).toBe("multica");
    expect(mapMergeRow({ ...base, origin: "something-new" } as never, "VTX").origin).toBeNull();
    expect(normalizeOrigin("ai_outside")).toBe("ai_outside");
  });
});

describe("resolveTaskId", () => {
  it("falls back to branch", () => {
    expect(resolveTaskId({ title: "fix", branch: "feature/VERT-1" }, "VERT")).toBe("VERT-1");
  });
});

describe("pipeline pagination", () => {
  it("slices after combining and keeps the requested page inside the list", () => {
    const rows = Array.from({ length: 25 }, (_, index) => mapMergeRow(
      {
        number: index + 1,
        title: index ? "BOAR-2 import" : "VERT-1 outside",
        pr_created_at: "2026-01-01T00:00:00Z",
        merged_at: "2026-01-01T01:00:00Z",
        author: "tester",
        attribution: "unattributed",
        additions: null,
        deletions: null,
      },
      "BOAR",
    ));
    for (const size of [10, 20, 50]) {
      for (const page of [1, 2, 3]) {
        const view = pipelinePage(rows, page, size);
        expect(view.rows).toHaveLength(Math.min(size, Math.max(0, 25 - (view.page - 1) * size)));
      }
    }
    expect(pipelinePage(rows, 2, 20).rows[0]?.number).toEqual(21);
    expect(pipelinePage(rows, 9, 20).page).toEqual(2);
    expect(pipelinePage([], 2, 20)).toEqual({ rows: [], page: 1, hasMore: false });
    expect(extractTaskId("EXT-2 fix boar-7", "BOAR")).toBe("BOAR-7");
  });

  it("pages over whole groups so a subtotal never shares a page with another member", () => {
    const groups = [
      { author: "a", rows: new Array(6).fill(0) },
      { author: "b", rows: new Array(6).fill(0) },
      { author: "c", rows: new Array(20).fill(0) },
    ];
    const first = pipelineGroupPage(groups, 1, 10);
    expect(first.groups.map((group) => group.author)).toEqual(["a"]);
    expect(first.hasMore).toBe(true);
    const second = pipelineGroupPage(groups, 2, 10);
    expect(second.groups.map((group) => group.author)).toEqual(["b"]);
    // A group larger than the page size gets a page of its own.
    expect(pipelineGroupPage(groups, 3, 10).groups.map((group) => group.author)).toEqual(["c"]);
    expect(pipelineGroupPage(groups, 4, 10).page).toBe(3);
    expect(pipelineGroupPage([], 1, 10)).toEqual({ groups: [], page: 1, pageCount: 1, hasMore: false });
  });
});

const commit = (sha: string, subject: string, extra: Record<string, unknown> = {}) => ({
  sha,
  subject,
  author: "ann",
  committed_at: "2026-12-18T02:00:00Z",
  parents: [] as string[],
  additions: 1,
  deletions: 0,
  attribution: "unattributed",
  ...extra,
});

describe("commit rows", () => {
  it("orders rows by the instant, not by the timestamp text, across committer time zones", () => {
    // Real shape of a window: `committed_at` keeps each committer's own offset.
    // The same 23rd-morning-in-Shanghai instant is written three ways here.
    const rows = commitRowsFromActivity(
      [
        {
          repository: repo("r1", "multica"),
          data: activity([
            // 12-23 12:53 Shanghai, written in US Pacific: the newest.
            commit("c576e4d0000000", "US Pacific, really the newest", { committed_at: "2026-12-22T20:53:39-08:00" }),
            // 12-23 12:38 Shanghai, written in UTC.
            commit("0a194700000000", "UTC", { committed_at: "2026-12-23T04:38:41Z" }),
            // 12-23 09:11 Shanghai, written in US Pacific: text says "12-22".
            commit("62a4fa000000000", "US Pacific, 09:11:16", { committed_at: "2026-12-22T17:11:16-08:00" }),
            // 12-23 09:11 Shanghai, written in Shanghai.
            commit("47e8ef100000000", "Shanghai, 09:11:04", { committed_at: "2026-12-23T09:11:04+08:00" }),
            // 12-23 04:52 Shanghai, written in US Pacific: text says "12-22", the oldest.
            commit("545f4920000000", "US Pacific, the oldest", { committed_at: "2026-12-22T12:52:51-08:00" }),
          ]),
        },
      ],
      "VTX",
    );
    // Reading the text would file the three -08:00 rows under the 22nd and
    // push them behind everything dated the 23rd.
    // In Shanghai time the rows read 12:53, 12:38, 09:11:16, 09:11:04, 04:52.
    expect(rows.map((row) => row.shortSha)).toEqual([
      "c576e4d",
      "0a19470",
      // Twelve seconds apart: the later instant first.
      "62a4fa0",
      "47e8ef1",
      "545f492",
    ]);
  });

  it("maps rows, detects merge commits, task ids and the reported origin", () => {
    const rows = commitRowsFromActivity(
      [
        {
          repository: repo("r1", "multica"),
          data: activity([
            commit("abcdef1234567890", "feat: VTX-160 pipeline", { origin: "multica", committed_at: "2026-12-18T01:00:00Z" }),
            commit("1234567abcdef", "chore: no task"),
            commit("2222222aaaaaaa", "Merge branch 'x' into vertex-dev", { parents: ["p1", "p2"], origin: "multica" }),
            commit("3333333bbbbbbb", "chore: upstream release", { upstream: true }),
            commit("4444444ccccccc", "VTX-18 fix", { origin: "ai_outside" }),
          ]),
        },
      ],
      "VTX",
    );
    // Newest first; rows that share a timestamp keep their repository order.
    expect(rows.map((row) => row.shortSha)).toEqual(["1234567", "2222222", "3333333", "4444444", "abcdef1"]);
    const own = rows.find((row) => row.shortSha === "abcdef1");
    expect(own).toMatchObject({ taskId: "VTX-160", origin: "multica", repositoryName: "multica", repositoryProvider: "gitea", isMerge: false, upstream: false });
    expect(rows.find((row) => row.shortSha === "1234567")?.origin).toBeNull();
    expect(rows.find((row) => row.shortSha === "2222222")).toMatchObject({ isMerge: true, origin: "multica" });
    expect(rows.find((row) => row.shortSha === "4444444")).toMatchObject({ origin: "ai_outside", taskId: "VTX-18" });

    // The default commit list leaves merge and upstream rows to the merge block.
    expect(listableCommits(rows).map((row) => row.shortSha)).toEqual(["1234567", "4444444", "abcdef1"]);
    expect(isMergeCommit({ subject: "Merge pull request #1" })).toBe(true);
    expect(isMergeCommit({ subject: "fix: thing", parents: ["p"] })).toBe(false);
  });

  it("lists a commit that two connected repositories share only once", () => {
    const rows = commitRowsFromActivity(
      [
        { repository: repo("r2", "b-mirror"), data: activity([commit("9999999ddddddd", "shared commit")]) },
        { repository: repo("r1", "a-origin"), data: activity([commit("9999999ddddddd", "shared commit")]) },
      ],
      "VTX",
    );
    expect(rows).toHaveLength(1);
    expect(mergeRowsFromActivity(
      [
        { repository: repo("r2", "b-mirror"), data: activity([], [{ number: 7, title: "same", sha: "abc", author: "ann", merged_at: "2026-12-18T03:00:00Z", additions: 1, deletions: 0 } as never]) },
        { repository: repo("r1", "a-origin"), data: activity([], [{ number: 7, title: "same", sha: "abc", author: "ann", merged_at: "2026-12-18T03:00:00Z", additions: 1, deletions: 0 } as never]) },
      ],
      "VTX",
    )).toHaveLength(1);
  });
});

describe("origin share", () => {
  it("counts confirmed and inferred Multica commits together, and reports the confirmed part alone", () => {
    expect(originShare(totals(570, 83, 75, 337))).toEqual({ pct: 28, confirmedPct: 15 });
    expect(originShare(totals(4, 0, 0, 0))).toEqual({ pct: 0, confirmedPct: 0 });
  });

  it("is unavailable without a reported total or without any in-scope commit", () => {
    expect(originShare(null)).toEqual({ pct: null, confirmedPct: null });
    expect(originShare(undefined)).toEqual({ pct: null, confirmedPct: null });
    expect(originShare(totals(0, 0))).toEqual({ pct: null, confirmedPct: null });
  });
});

describe("groupCommitsByAuthor", () => {
  it("groups rows by author, reads the subtotal from the window's author totals and sorts by share", () => {
    const rowsOf = (author: string, ...shas: string[]) =>
      commitRowsFromActivity([{ repository: repo("r", "x"), data: activity(shas.map((sha) => ({ ...commit(sha, "x"), author }))) }], "VTX");
    const groups = groupCommitsByAuthor(
      [...rowsOf("yang", "1", "3"), ...rowsOf("jzd", "2")],
      new Map([
        ["yang", totals(69, 34, 35)],
        ["jzd", totals(94, 20, 14, 60)],
      ]),
    );
    expect(groups.map((group) => group.author)).toEqual(["yang", "jzd"]);
    expect(groups[0]?.rows).toHaveLength(2);
    expect(groups[0]?.share).toEqual({ pct: 100, confirmedPct: 49 });
    expect(groups[1]?.share.pct).toBe(36);
    // An author the backend did not report has no subtotal, not a zero one.
    const unknown = groupCommitsByAuthor(rowsOf("new", "4"), new Map())[0];
    expect(unknown?.origin).toBeNull();
    expect(unknown?.share).toEqual({ pct: null, confirmedPct: null });
  });
});

describe("isMulticaRepo and the version card states", () => {
  const repos = [
    { id: "m", name: "Vertex-Harness/multica" },
    { id: "o", name: "yf25006/oppofix" },
  ];

  it("recognizes the multica repository by name, ignoring case", () => {
    expect(isMulticaRepo("multica")).toBe(true);
    expect(isMulticaRepo("Vertex/MULTICA-web")).toBe(true);
    expect(isMulticaRepo("oppofix")).toBe(false);
  });

  it("shows the Multica-titled card when every repository is selected and one is multica", () => {
    expect(versionCardState(repos, null)).toEqual({ show: true, multicaTitle: true });
  });

  it("shows the Multica-titled card when the multica repository is selected", () => {
    expect(versionCardState(repos, "m")).toEqual({ show: true, multicaTitle: true });
  });

  it("hides the version card when another repository alone is selected", () => {
    expect(versionCardState(repos, "o")).toEqual({ show: false, multicaTitle: false });
  });

  it("keeps the generic version title when the workspace has no multica repository", () => {
    expect(versionCardState([{ id: "o", name: "yf25006/oppofix" }], null)).toEqual({
      show: true,
      multicaTitle: false,
    });
  });
});

describe("countCommitsAwaitingDeploy", () => {
  const live = "2026-12-23T01:53:00Z";
  const commit = (committedAt: string, isMerge = false) => ({ committedAt, isMerge });

  it("counts the commits that landed after the newest live build", () => {
    const commits = [
      commit("2026-12-23T01:00:00Z"), // shipped
      commit("2026-12-23T01:52:59Z"), // shipped, just
      commit("2026-12-23T01:53:01Z"), // landed a second after going live
      commit("2026-12-23T02:10:00Z"),
    ];
    expect(countCommitsAwaitingDeploy(commits, live)).toBe(2);
  });

  it("skips merge commits so a one-commit pull request is not reported as two", () => {
    const commits = [commit("2026-12-23T02:00:00Z"), commit("2026-12-23T02:00:05Z", true)];
    expect(countCommitsAwaitingDeploy(commits, live)).toBe(1);
  });

  it("reports zero once everything is live", () => {
    expect(countCommitsAwaitingDeploy([commit("2026-12-23T01:00:00Z")], live)).toBe(0);
  });

  it("is null without a live build to compare against, rather than a false all-clear", () => {
    expect(countCommitsAwaitingDeploy([commit("2026-12-23T02:00:00Z")], null)).toBeNull();
    expect(countCommitsAwaitingDeploy([commit("2026-12-23T02:00:00Z")], undefined)).toBeNull();
    expect(countCommitsAwaitingDeploy([commit("2026-12-23T02:00:00Z")], "0001-01-01T00:00:00Z")).toBeNull();
    expect(countCommitsAwaitingDeploy([commit("2026-12-23T02:00:00Z")], "not a date")).toBeNull();
  });

  it("ignores a commit whose own timestamp is unusable", () => {
    expect(countCommitsAwaitingDeploy([commit("garbage"), commit("2026-12-23T02:00:00Z")], live)).toBe(1);
  });
});

describe("memberFilterOptions", () => {
  // The multica repository's real author list: the team, a member's synced
  // GitHub account, upstream contributors and bots.
  const authors = ["jazzedx", "jiazhendong", "multica-team[bot]", "yangrongfeng", "pseudoyu"];
  const roster = ["yangrongfeng", "jiazhendong", "liaozijie"];

  it("offers the workspace roster plus the team's extra accounts, not the repository's authors", () => {
    expect(memberFilterOptions(authors, roster)).toEqual(["jazzedx", "jiazhendong", "liaozijie", "yangrongfeng"]);
  });

  it("still lists a member or account with no commits in the window", () => {
    const options = memberFilterOptions(["jiazhendong"], roster);
    expect(options).toContain("liaozijie");
    expect(options).toContain("jazzedx");
  });

  it("never offers an upstream contributor or a bot, whatever the window holds", () => {
    const options = memberFilterOptions(authors, roster);
    expect(options).not.toContain("pseudoyu");
    expect(options).not.toContain("multica-team[bot]");
  });

  it("falls back to the window's authors until the roster is known, so a failed roster empties nothing", () => {
    expect(memberFilterOptions(authors, null)).toEqual([...authors].sort((a, b) => a.localeCompare(b)));
  });
});
