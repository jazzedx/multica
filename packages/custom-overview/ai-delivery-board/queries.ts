import { queryOptions } from "@tanstack/react-query";
import { AI_DELIVERY_MOCK } from "./ai-delivery-board-mock";
import {
  AI_DELIVERY_AUTO_REFRESH_MS,
  type AiDeliverySnapshot,
} from "./ai-delivery-board-model";

export interface AiDeliveryBoardQuery {
  tz: string;
}

/**
 * Returns the board snapshot. This phase serves the local mock; swapping the
 * body for `api.request("/api/ai-delivery-board", ...)` later keeps every
 * component unchanged.
 */
export function getAiDeliveryBoard(_query: AiDeliveryBoardQuery): Promise<AiDeliverySnapshot> {
  return Promise.resolve({ ...AI_DELIVERY_MOCK, generatedAt: new Date().toISOString() });
}

export function aiDeliveryBoardOptions(wsId: string, tz: string) {
  return queryOptions({
    queryKey: ["ai-delivery-board", wsId, tz] as const,
    queryFn: () => getAiDeliveryBoard({ tz }),
    enabled: !!wsId,
    staleTime: AI_DELIVERY_AUTO_REFRESH_MS,
    retry: false,
    placeholderData: (previous) => previous,
  });
}
