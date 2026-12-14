import { redirect } from "next/navigation";
import { paths } from "@multica/core/paths";

// The retired requirement-pipeline entry path. Deep links and installed
// clients still carry it, so it redirects to the one pipeline entry instead of
// 404ing.
export default async function RequirementsPipelineRedirectPage({
  params,
}: {
  params: Promise<{ workspaceSlug: string }>;
}) {
  const { workspaceSlug } = await params;
  redirect(paths.workspace(workspaceSlug).workbench());
}
