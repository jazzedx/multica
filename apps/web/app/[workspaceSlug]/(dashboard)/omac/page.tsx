import { redirect } from "next/navigation";
import {
  legacyCockpitRedirectTarget,
  searchParamsFromRecord,
} from "@multica/custom-requirements/cockpit/workbench-model";

// The retired OMAC entry merged into the dev workbench. Old bookmarks and
// links still carry this path, so it redirects instead of 404ing.
export default async function OmacRedirectPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { workspaceSlug } = await params;
  const query = await searchParams;
  redirect(
    legacyCockpitRedirectTarget(workspaceSlug, "omac", searchParamsFromRecord(query)),
  );
}
