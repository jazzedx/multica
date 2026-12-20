import type { TFunction } from "i18next";

/** The issues-namespace translator every feedback label is read through. */
export type FeedbackT = TFunction<"issues">;

const FEEDBACK_TYPES = ["problem", "optimization", "requirement"] as const;
type FeedbackTypeKey = (typeof FEEDBACK_TYPES)[number];

function isFeedbackType(typeKey: string): typeKey is FeedbackTypeKey {
  return (FEEDBACK_TYPES as readonly string[]).includes(typeKey);
}

/**
 * One hue per feedback type, so a row's type reads at a glance from the type
 * tag, the display id prefix and the title's leading dot alike. The three
 * hues: destructive (broken), info (slower than it should be), yellow
 * (not built yet). Anything unknown falls back to the muted tail.
 */
export type FeedbackTypeTone = "problem" | "optimization" | "requirement" | "unknown";

export function experienceFeedbackTypeTone(typeKey: string): FeedbackTypeTone {
  return typeKey === "problem" || typeKey === "optimization" || typeKey === "requirement"
    ? typeKey
    : "unknown";
}

export function experienceFeedbackTypeDocumentLabel(t: FeedbackT, typeKey: string): string {
  return isFeedbackType(typeKey) ? t(($) => $.feedback_ui.type_document[typeKey]) : typeKey;
}

/** Type choices of the filters, named like the rows they select. */
export function experienceFeedbackTypeOptions(t: FeedbackT): { value: string; label: string }[] {
  return FEEDBACK_TYPES.map((value) => ({ value, label: experienceFeedbackTypeDocumentLabel(t, value) }));
}

export type ExperienceFeedbackStatusDot = "ring" | "brand" | "pulse" | "solid" | "success";

/**
 * The workflow states, in the order the feedback moves through them, with
 * the display label each state gets for a given type. `accepted` means
 * "being specified" for a requirement and "picked up" for the other two.
 */
export const EXPERIENCE_FEEDBACK_STATUS_ORDER = [
  "pending",
  "accepted",
  "in_progress",
  "awaiting_verification",
  "closed",
  "declined",
] as const;

/**
 * Status choices of the filters, named like the list's status pills so a
 * filter selects rows that read the same.
 */
export function experienceFeedbackStatusOptions(t: FeedbackT): { value: string; label: string }[] {
  return EXPERIENCE_FEEDBACK_STATUS_ORDER.map((value) => ({
    value,
    label: experienceFeedbackStatusLabel(t, value),
  }));
}

/** List + drawer display labels (not raw DB enums). */
export function experienceFeedbackStatusLabel(t: FeedbackT, status: string, typeKey?: string): string {
  switch (status) {
    case "pending":
      return t(($) => $.feedback_ui.status.pending);
    case "accepted":
      return typeKey === "requirement"
        ? t(($) => $.feedback_ui.status.accepted_requirement)
        : t(($) => $.feedback_ui.status.accepted);
    case "declined":
      return t(($) => $.feedback_ui.status.declined);
    case "in_progress":
      return t(($) => $.feedback_ui.status.in_progress);
    case "awaiting_verification":
      return t(($) => $.feedback_ui.status.awaiting_verification);
    case "closed":
      return t(($) => $.feedback_ui.status.closed);
    default:
      return status;
  }
}

export function experienceFeedbackStatusDotVariant(
  status: string,
  typeKey?: string,
): ExperienceFeedbackStatusDot {
  if (status === "pending") return "ring";
  if (status === "closed") return "success";
  if (status === "declined") return "solid";
  if (status === "in_progress") return "pulse";
  if (status === "accepted" && typeKey === "requirement") return "pulse";
  return "brand";
}

export function experienceFeedbackTypeLabel(t: FeedbackT, typeKey: string): string {
  return isFeedbackType(typeKey) ? t(($) => $.feedback_ui.type[typeKey]) : typeKey;
}

function transitionConfirmMessage(t: FeedbackT, displayId: string, typeKey: string, from: string, to: string) {
  return t(($) => $.feedback_ui.transition_confirm, {
    id: displayId,
    from: experienceFeedbackStatusLabel(t, from, typeKey),
    to: experienceFeedbackStatusLabel(t, to, typeKey),
  });
}

/** Copy for the decline confirm (pending → declined). */
export function experienceFeedbackDeclineConfirmMessage(t: FeedbackT, displayId: string, typeKey: string): string {
  return transitionConfirmMessage(t, displayId, typeKey, "pending", "declined");
}

/** Copy for verify-pass confirm (awaiting_verification → closed). */
export function experienceFeedbackVerifyPassConfirmMessage(
  t: FeedbackT,
  displayId: string,
  typeKey: string,
): string {
  return transitionConfirmMessage(t, displayId, typeKey, "awaiting_verification", "closed");
}
