"use client";

import { useMemo } from "react";
import { useOptionalNavigation } from "@multica/views/navigation";
import { DeliveryControlView } from "./delivery-view";
import { buildDeliveryPhases, tabFromParam, type DeliveryTab } from "./model";
import { useDeliveryRequirements } from "./use-delivery-requirements";
import { useMikaRequirementChat } from "./use-mika-requirement-chat";

export { DeliveryControlView } from "./delivery-view";
export type { DeliveryControlViewProps } from "./delivery-view";

export interface DeliveryControlPageProps {
  tab?: DeliveryTab;
}

export function DeliveryControlPage({ tab }: DeliveryControlPageProps = {}) {
  const navigation = useOptionalNavigation();
  const activeTab = tab ?? tabFromParam(navigation?.searchParams.get("tab"));
  const { requirements, isLoading, isError, refresh } = useDeliveryRequirements();
  const { start, pending, error } = useMikaRequirementChat();
  const phases = useMemo(() => buildDeliveryPhases(requirements), [requirements]);

  return (
    <DeliveryControlView
      activeTab={activeTab}
      phases={phases}
      requirements={requirements}
      loading={isLoading}
      listError={isError}
      onRetry={refresh}
      onNew={() => void start()}
      newPending={pending}
      newError={error}
      onOpen={(href) => navigation?.push(href)}
    />
  );
}
