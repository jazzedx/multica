// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  uploadFile: vi.fn(),
  getBaseUrl: vi.fn(() => "http://api.test"),
  getToken: vi.fn(() => "token-1"),
}));

vi.mock("@multica/core/api", () => ({
  api: {
    uploadFile: (...args: unknown[]) => mocks.uploadFile(...args),
    getBaseUrl: () => mocks.getBaseUrl(),
    getToken: () => mocks.getToken(),
  },
}));

import { uploadAttachmentWithProgress } from "./media-upload";

class FakeXMLHttpRequest {
  static instances: FakeXMLHttpRequest[] = [];
  method = "";
  url = "";
  headers: Record<string, string> = {};
  withCredentials = false;
  status = 0;
  statusText = "";
  responseText = "";
  aborted = false;
  sentBody: unknown;
  upload: { onprogress?: (event: ProgressEvent) => void } = {};
  onabort?: () => void;
  onerror?: () => void;
  onload?: () => void;

  constructor() {
    FakeXMLHttpRequest.instances.push(this);
  }

  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }

  abort() {
    this.aborted = true;
    this.onabort?.();
  }

  send(body: unknown) {
    this.sentBody = body;
  }

  emitProgress(loaded: number, total: number) {
    this.upload.onprogress?.({ lengthComputable: true, loaded, total } as ProgressEvent);
  }

  respond(status: number, body: unknown, statusText = "") {
    this.status = status;
    this.statusText = statusText;
    this.responseText = typeof body === "string" ? body : JSON.stringify(body);
    this.onload?.();
  }
}

const originalXhr = globalThis.XMLHttpRequest;

beforeEach(() => {
  FakeXMLHttpRequest.instances = [];
  mocks.uploadFile.mockReset();
  mocks.getToken.mockReturnValue("token-1");
  document.cookie = "multica_csrf=csrf-1";
  vi.stubGlobal("XMLHttpRequest", FakeXMLHttpRequest);
});

afterEach(() => {
  vi.unstubAllGlobals();
  if (originalXhr) globalThis.XMLHttpRequest = originalXhr;
});

describe("uploadAttachmentWithProgress", () => {
  it("uploads via XHR with auth headers, byte progress and normalized attachment", async () => {
    const progress: number[] = [];
    const file = new File(["audio"], "访谈录音-04.m4a", { type: "audio/mp4" });
    const pending = uploadAttachmentWithProgress(file, {
      wsId: "ws-1",
      onProgress: (percent) => progress.push(percent),
    });
    const xhr = FakeXMLHttpRequest.instances[0]!;
    expect(xhr.method).toBe("POST");
    expect(xhr.url).toBe("http://api.test/api/upload-file");
    expect(xhr.withCredentials).toBe(true);
    expect(xhr.headers["Authorization"]).toBe("Bearer token-1");
    expect(xhr.headers["X-Workspace-ID"]).toBe("ws-1");
    expect(xhr.headers["X-CSRF-Token"]).toBe("csrf-1");
    expect(xhr.sentBody).toBeInstanceOf(FormData);

    xhr.emitProgress(62, 100);
    xhr.respond(200, {
      id: "att-9",
      filename: "访谈录音-04.m4a",
      url: "https://files/访谈录音-04.m4a",
    });
    await expect(pending).resolves.toEqual({
      id: "att-9",
      name: "访谈录音-04.m4a",
      url: "https://files/访谈录音-04.m4a",
    });
    expect(progress).toEqual([62]);
  });

  it("rejects with AbortError when the signal aborts", async () => {
    const controller = new AbortController();
    const pending = uploadAttachmentWithProgress(new File(["a"], "a.mp3"), {
      wsId: "ws-1",
      signal: controller.signal,
    });
    const xhr = FakeXMLHttpRequest.instances[0]!;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(xhr.aborted).toBe(true);
  });

  it("surfaces the server error code from a failed upload", async () => {
    const pending = uploadAttachmentWithProgress(new File(["a"], "a.mp3"), { wsId: "ws-1" });
    const xhr = FakeXMLHttpRequest.instances[0]!;
    xhr.respond(413, { error: "too large", code: "payload_too_large" }, "Payload Too Large");
    await expect(pending).rejects.toMatchObject({
      status: 413,
      body: { code: "payload_too_large" },
    });
  });

  it("falls back to api.uploadFile when XMLHttpRequest is unavailable", async () => {
    vi.stubGlobal("XMLHttpRequest", undefined);
    mocks.uploadFile.mockResolvedValue({
      id: "att-fallback",
      filename: "a.pdf",
      download_url: "/api/attachments/att-fallback/download",
    });
    const progress: number[] = [];
    const file = new File(["a"], "a.pdf", { type: "application/pdf" });
    await expect(
      uploadAttachmentWithProgress(file, { wsId: "ws-1", onProgress: (p) => progress.push(p) }),
    ).resolves.toEqual({
      id: "att-fallback",
      name: "a.pdf",
      url: "/api/attachments/att-fallback/download",
    });
    expect(mocks.uploadFile).toHaveBeenCalledWith(file, { workspaceId: "ws-1" }, undefined);
    expect(progress).toEqual([100]);
  });
});
