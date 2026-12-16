export type EvidenceLinkKind = "video" | "sandbox" | "link";

export interface EvidenceLink {
  url: string;
  kind: EvidenceLinkKind;
  label: string;
}

const URL_PATTERN = /https?:\/\/[^\s<>"'`)\]，。、；：！？（）【】]+/g;
const VIDEO_PATTERN = /\.(?:mp4|webm|mov|m4v)(?:[?#]|$)/i;
const VIDEO_HOSTS = /(?:youtu\.be|youtube\.com|vimeo\.com|loom\.com)\b/i;
const SANDBOX_PATTERN = /(?:sandbox|codesandbox|stackblitz|replit|playground|preview|staging)/i;

function cleanUrl(raw: string): string {
  return raw.replace(/[.,;:!?，。、；：！？]+$/g, "");
}

function classify(url: string): EvidenceLinkKind {
  let pathname = url;
  let host = url;
  try {
    const parsed = new URL(url);
    pathname = `${parsed.hostname}${parsed.pathname}${parsed.search}`;
    host = parsed.hostname;
  } catch {
    // Treat malformed URLs as plain links.
  }
  if (VIDEO_PATTERN.test(pathname) || VIDEO_HOSTS.test(host)) return "video";
  if (SANDBOX_PATTERN.test(pathname)) return "sandbox";
  return "link";
}

function shortLabel(url: string): string {
  try {
    const parsed = new URL(url);
    const display = `${parsed.hostname}${parsed.pathname}`.replace(/\/$/, "");
    return display.length > 72 ? `${display.slice(0, 71)}…` : display;
  } catch {
    return url.length > 72 ? `${url.slice(0, 71)}…` : url;
  }
}

/** Extracts distinct http(s) evidence links and classifies video/sandbox URLs. */
export function parseEvidenceLinks(evidence: string | undefined | null): EvidenceLink[] {
  if (!evidence) return [];
  const seen = new Set<string>();
  const links: EvidenceLink[] = [];
  for (const match of evidence.matchAll(URL_PATTERN)) {
    const url = cleanUrl(match[0]);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    links.push({ url, kind: classify(url), label: shortLabel(url) });
    if (links.length >= 10) break;
  }
  return links;
}
