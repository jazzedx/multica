// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import {
  DOCS_SESSION_MAX_TURNS,
  DOCS_SESSION_VERSION,
  clearDocsSession,
  docsSessionStorageKey,
  readDocsSession,
  writeDocsSession,
  type DocsSessionSnapshot,
  type DocsSessionTurn,
} from "./session-model";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    storage: {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => {
        data.set(key, value);
      },
      removeItem: (key: string) => {
        data.delete(key);
      },
    } as unknown as Storage,
  };
}

function turn(index: number): DocsSessionTurn {
  return {
    id: `turn-${index}`,
    role: index % 2 === 0 ? "user" : "assistant",
    text: `消息 ${index}`,
  };
}

const KEY = docsSessionStorageKey("ws-1", "p1");

afterEach(() => {
  window.sessionStorage.clear();
});

describe("docs session model", () => {
  it("builds a namespaced key per workspace and project", () => {
    expect(KEY).toBe("multica.docs.session.v1:ws-1:p1");
    expect(docsSessionStorageKey("ws-1", "p2")).not.toBe(KEY);
  });

  it("round-trips a snapshot with turns, draft, references and lastSession", () => {
    const snapshot: DocsSessionSnapshot = {
      version: DOCS_SESSION_VERSION,
      composerText: "继续补全验收标准",
      references: ["M-001 访谈纪要"],
      turns: [
        { ...turn(0), references: ["M-001 访谈纪要"] },
        {
          ...turn(1),
          boundary: "去调研工作台登记素材",
          route: {
            intent: "research",
            target: "research",
            title: "素材登记与上传归调研工作台",
            description: "素材登记由调研工作台负责",
            nextStepAction: "去调研工作台登记素材",
            researchTarget: { zone: "materials", intake: "material" },
          },
          intent: "research",
        },
      ],
      lastSession: { kind: "studio", requirementId: "REQ-0241" },
    };

    writeDocsSession(window.sessionStorage, KEY, snapshot);
    expect(readDocsSession(window.sessionStorage, KEY)).toEqual(snapshot);
  });

  it("returns null for missing, invalid JSON, non-object and version-mismatched records", () => {
    const storage = window.sessionStorage;
    expect(readDocsSession(storage, KEY)).toBeNull();
    storage.setItem(KEY, "{broken");
    expect(readDocsSession(storage, KEY)).toBeNull();
    storage.setItem(KEY, "[]");
    expect(readDocsSession(storage, KEY)).toBeNull();
    storage.setItem(KEY, JSON.stringify({ version: 99, turns: [] }));
    expect(readDocsSession(storage, KEY)).toBeNull();
  });

  it("sanitizes malformed fields, drops unknown turn fields and invalid lastSession", () => {
    const storage = window.sessionStorage;
    storage.setItem(
      KEY,
      JSON.stringify({
        version: DOCS_SESSION_VERSION,
        composerText: 42,
        references: ["M-001", 7],
        turns: [
          { id: "t1", role: "user", text: "保留", unknown: "丢弃", references: ["M-001"] },
          { id: "bad-role", role: "system", text: "丢弃" },
          { id: 3, role: "user", text: "丢弃" },
          "not-an-object",
        ],
        lastSession: { kind: "studio", requirementId: "" },
      }),
    );

    const snapshot = readDocsSession(storage, KEY);
    expect(snapshot).not.toBeNull();
    expect(snapshot?.composerText).toBe("");
    expect(snapshot?.references).toEqual([]);
    expect(snapshot?.turns).toEqual([{ id: "t1", role: "user", text: "保留", references: ["M-001"] }]);
    expect(Object.keys(snapshot?.turns[0] ?? {})).not.toContain("unknown");
    expect(snapshot?.lastSession).toBeNull();
  });

  it("accepts only intake=material in a stored research target", () => {
    const storage = window.sessionStorage;
    const withTarget = (target: unknown) =>
      JSON.stringify({
        version: DOCS_SESSION_VERSION,
        composerText: "",
        references: [],
        turns: [
          {
            id: "t1",
            role: "assistant",
            text: "交接",
            route: {
              intent: "research",
              target: "research",
              title: "标题",
              description: "说明",
              nextStepAction: "动作",
              researchTarget: target,
            },
          },
        ],
        lastSession: null,
      });

    storage.setItem(KEY, withTarget({ zone: "materials", intake: "material" }));
    expect(readDocsSession(storage, KEY)?.turns[0]?.route?.researchTarget).toEqual({
      zone: "materials",
      intake: "material",
    });

    storage.setItem(KEY, withTarget({ zone: "materials", intake: "bogus" }));
    expect(readDocsSession(storage, KEY)?.turns[0]?.route?.researchTarget).toEqual({
      zone: "materials",
    });
  });

  it("keeps at most the last 50 turns", () => {
    const turns = Array.from({ length: DOCS_SESSION_MAX_TURNS + 5 }, (_, index) => turn(index));
    writeDocsSession(window.sessionStorage, KEY, {
      version: DOCS_SESSION_VERSION,
      composerText: "",
      references: [],
      turns,
      lastSession: { kind: "library" },
    });

    const snapshot = readDocsSession(window.sessionStorage, KEY);
    expect(snapshot?.turns).toHaveLength(DOCS_SESSION_MAX_TURNS);
    expect(snapshot?.turns[0]?.id).toBe("turn-5");
    expect(snapshot?.turns[DOCS_SESSION_MAX_TURNS - 1]?.id).toBe(`turn-${DOCS_SESSION_MAX_TURNS + 4}`);
    expect(snapshot?.lastSession).toEqual({ kind: "library" });
  });

  it("silently ignores storage failures", () => {
    const throwing = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    } as unknown as Storage;

    expect(readDocsSession(throwing, KEY)).toBeNull();
    expect(() =>
      writeDocsSession(throwing, KEY, {
        version: DOCS_SESSION_VERSION,
        composerText: "x",
        references: [],
        turns: [],
        lastSession: null,
      }),
    ).not.toThrow();
    expect(() => clearDocsSession(throwing, KEY)).not.toThrow();
  });

  it("treats null storage as empty and clears snapshots on request", () => {
    expect(readDocsSession(null, KEY)).toBeNull();
    expect(() =>
      writeDocsSession(null, KEY, {
        version: DOCS_SESSION_VERSION,
        composerText: "",
        references: [],
        turns: [],
        lastSession: null,
      }),
    ).not.toThrow();
    expect(() => clearDocsSession(null, KEY)).not.toThrow();

    const { data, storage } = memoryStorage();
    writeDocsSession(storage, KEY, {
      version: DOCS_SESSION_VERSION,
      composerText: "草稿",
      references: [],
      turns: [],
      lastSession: null,
    });
    expect(data.has(KEY)).toBe(true);
    clearDocsSession(storage, KEY);
    expect(data.has(KEY)).toBe(false);
  });
});
