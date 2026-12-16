import { redirect } from "next/navigation";
import { paths } from "@multica/core/paths";

// The retired OMAC entry merged into the cockpit's engineering cabin. Old
// bookmarks and links still carry this path, so it redirects there instead of
// 404ing.
export default async function OmacRedirectPage({
  params,
}: {
  params: Promise<{ workspaceSlug: string }>;
}) {
  const { workspaceSlug } = await params;
  redirect(`${paths.workspace(workspaceSlug).cockpit()}?view=engineering`);
}
