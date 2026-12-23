import { redirect } from "next/navigation";
import {
  legacyCockpitRedirectTarget,
  searchParamsFromRecord,
} from "@multica/custom-requirements/cockpit/workbench-model";

// FDE workbench default entry: `/cockpit` lands on the research workbench
// (or dev when an old `?view=engineering` link is followed); `?project=` and
// `?req=` are inherited.
export default async function CockpitRedirectPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { workspaceSlug } = await params;
  const query = await searchParams;
  redirect(
    legacyCockpitRedirectTarget(workspaceSlug, "cockpit", searchParamsFromRecord(query)),
  );
}
