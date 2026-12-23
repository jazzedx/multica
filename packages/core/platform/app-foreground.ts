/**
 * Whether the app is in the foreground right now — the signal that decides
 * between the in-app notice panel and the native OS notification.
 *
 * Desktop asks the main process: Electron's DOM focus can stay stale after
 * the window loses OS focus. Web reads the document. Node tests and SSR have
 * no foreground, so they fall back to the system-notification path.
 */
export async function isAppForeground(): Promise<boolean> {
  const desktopAPI = (
    globalThis as unknown as {
      desktopAPI?: { getWindowForeground?: () => Promise<boolean> };
    }
  ).desktopAPI;
  if (typeof desktopAPI?.getWindowForeground === "function") {
    try {
      return await desktopAPI.getWindowForeground();
    } catch {
      return false;
    }
  }
  if (typeof document === "undefined") return false;
  return document.visibilityState === "visible" && document.hasFocus();
}
