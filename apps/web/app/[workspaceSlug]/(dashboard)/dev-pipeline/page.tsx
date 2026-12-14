import { redirect } from "next/navigation";
import { paths } from "@multica/core/paths";

// The retired five-stage cockpit route. Deep links and installed clients still
// carry this path, so it redirects to the one pipeline entry instead of 404ing.
export default async function DevPipelineRedirectPage({
  params,
}: {
  params: Promise<{ workspaceSlug: string }>;
}) {
  const { workspaceSlug } = await params;
  redirect(paths.workspace(workspaceSlug).workbench());
}
