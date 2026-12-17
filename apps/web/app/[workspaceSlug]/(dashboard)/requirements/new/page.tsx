import { redirect } from "next/navigation";
import {
  legacyCockpitRedirectTarget,
  searchParamsFromRecord,
} from "@multica/custom-requirements/cockpit/workbench-model";

// `/requirements/new` is retired: candidate requirements are created from the
// workbenches; old links land in the research workbench.
export default async function RequirementsNewRedirectPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { workspaceSlug } = await params;
  const query = await searchParams;
  redirect(
    legacyCockpitRedirectTarget(
      workspaceSlug,
      "requirements-new",
      searchParamsFromRecord(query),
    ),
  );
}
