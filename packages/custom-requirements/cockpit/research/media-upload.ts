import { api } from "@multica/core/api";

export interface UploadProgressOptions {
  wsId: string;
  signal?: AbortSignal;
  /** Upload byte progress, 0–100. */
  onProgress?: (percent: number) => void;
}

export interface UploadedAttachment {
  id: string;
  name: string;
  url: string;
}

interface AttachmentLike {
  id?: unknown;
  filename?: unknown;
  markdown_url?: unknown;
  download_url?: unknown;
  url?: unknown;
}

const CSRF_HEADER = "X-CSRF-Token";
const SESSION_CSRF_COOKIE = "multica_csrf_session";
const CSRF_COOKIE = "multica_csrf";

function abortError(): Error {
  const error = new Error("Upload aborted");
  error.name = "AbortError";
  return error;
}

function readCookie(name: string): string {
  if (typeof document === "undefined") return "";
  const prefix = `${name}=`;
  for (const part of (document.cookie ?? "").split(";")) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) return decodeURIComponent(trimmed.slice(prefix.length));
  }
  return "";
}

function csrfToken(): string {
  return readCookie(SESSION_CSRF_COOKIE) || readCookie(CSRF_COOKIE);
}

function normalizeAttachment(raw: unknown, file: File): UploadedAttachment {
  const record = (typeof raw === "object" && raw !== null ? raw : {}) as AttachmentLike;
  const text = (value: unknown) => (typeof value === "string" ? value : "");
  const id = text(record.id);
  const url = text(record.markdown_url) || text(record.download_url) || text(record.url);
  if (!id || !url) throw new Error("上传返回内容无法识别");
  return { id, name: text(record.filename) || file.name, url };
}

/**
 * Uploads one attachment with real byte-level progress via XHR and supports
 * cancellation through `signal`. Falls back to the core api client when
 * XMLHttpRequest is unavailable (SSR / unit tests without a DOM).
 */
export async function uploadAttachmentWithProgress(
  file: File,
  options: UploadProgressOptions,
): Promise<UploadedAttachment> {
  const xhrAvailable =
    typeof XMLHttpRequest !== "undefined" &&
    typeof (api as { getBaseUrl?: unknown }).getBaseUrl === "function";
  if (!xhrAvailable) {
    const attachment = await api.uploadFile(file, { workspaceId: options.wsId }, options.signal);
    options.onProgress?.(100);
    return normalizeAttachment(attachment, file);
  }
  if (options.signal?.aborted) throw abortError();

  return await new Promise<UploadedAttachment>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;
    const cleanup = () => {
      options.signal?.removeEventListener("abort", onAbort);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const succeed = (value: UploadedAttachment) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const onAbort = () => {
      xhr.abort();
      fail(abortError());
    };

    xhr.open("POST", `${api.getBaseUrl()}/api/upload-file`);
    xhr.withCredentials = true;
    const token = typeof api.getToken === "function" ? api.getToken() : null;
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    if (options.wsId) {
      xhr.setRequestHeader("X-Workspace-ID", options.wsId);
      xhr.setRequestHeader("X-Workspace-Slug", "");
    }
    const csrf = csrfToken();
    if (csrf) xhr.setRequestHeader(CSRF_HEADER, csrf);

    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable || event.total <= 0) return;
      const percent = Math.max(0, Math.min(100, Math.round((event.loaded / event.total) * 100)));
      options.onProgress?.(percent);
    };
    xhr.onabort = () => fail(abortError());
    xhr.onerror = () => fail(new Error("上传失败，请重试"));
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        let parsed: unknown;
        try {
          parsed = JSON.parse(xhr.responseText || "{}");
        } catch {
          fail(new Error("上传返回内容无法识别"));
          return;
        }
        try {
          succeed(normalizeAttachment(parsed, file));
        } catch (error) {
          fail(error instanceof Error ? error : new Error(String(error)));
        }
        return;
      }
      let body: unknown;
      try {
        body = JSON.parse(xhr.responseText || "{}");
      } catch {
        body = undefined;
      }
      const message =
        (typeof body === "object" && body !== null && typeof (body as { error?: unknown }).error === "string"
          ? (body as { error: string }).error
          : "") || `Upload failed: ${xhr.status}`;
      const error = new Error(message) as Error & { status: number; statusText: string; body?: unknown };
      error.name = "ApiError";
      error.status = xhr.status;
      error.statusText = xhr.statusText;
      error.body = body;
      fail(error);
    };

    options.signal?.addEventListener("abort", onAbort, { once: true });
    const formData = new FormData();
    formData.append("file", file);
    xhr.send(formData);
  });
}
