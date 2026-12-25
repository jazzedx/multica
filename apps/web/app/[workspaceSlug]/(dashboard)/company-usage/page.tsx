import { redirect } from "next/navigation";

// VTX-380: the retired company usage page redirects to the platform board;
// kept for one release so old bookmarks keep working.
export default async function CompanyUsageRedirectPage({
  params,
}: {
  params: Promise<{ workspaceSlug: string }>;
}) {
  const { workspaceSlug } = await params;
  redirect(`/${workspaceSlug}/boards?view=platform`);
}
