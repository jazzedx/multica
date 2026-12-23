import { redirect } from "next/navigation";
import {
  legacyCockpitRedirectTarget,
  searchParamsFromRecord,
} from "@multica/custom-requirements/cockpit/workbench-model";

// The retired delivery console redirects into the research workbench;
// `?tab=requirements` and other old tab params are dropped, project/req stay.
export default async function DeliveryRedirectPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { workspaceSlug } = await params;
  const query = await searchParams;
  redirect(
    legacyCockpitRedirectTarget(workspaceSlug, "delivery", searchParamsFromRecord(query)),
  );
}
