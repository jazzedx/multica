import { useCallback } from "react";
import { toast } from "sonner";
import { clientErrorMessage } from "@multica/core/api";
import { useCreatePin, useDeletePin } from "@multica/core/pins";
import type { PinnedItemType } from "@multica/core/types";
import { useT } from "../../i18n";

/**
 * Reports a refused write of a palette command. Attach it to the promise of
 * `mutateAsync`: the palette unmounts the command's hooks before the write
 * settles, so a per-call `mutate` callback would be dropped.
 */
export function useUpdateFailedToast() {
  const { t } = useT("search");
  return useCallback(
    (err: unknown) => {
      toast.error(clientErrorMessage(err) ?? t(($) => $.toast.update_failed));
    },
    [t],
  );
}

/** Pins or unpins a sidebar item from the palette and says when it failed. */
export function useToggleSidebarPin() {
  const { mutateAsync: createPin } = useCreatePin();
  const { mutateAsync: deletePin } = useDeletePin();
  const reportFailure = useUpdateFailedToast();
  return useCallback(
    (itemType: PinnedItemType, itemId: string, pinned: boolean) => {
      const write: Promise<unknown> = pinned
        ? deletePin({ itemType, itemId })
        : createPin({ item_type: itemType, item_id: itemId });
      void write.catch(reportFailure);
    },
    [createPin, deletePin, reportFailure],
  );
}
