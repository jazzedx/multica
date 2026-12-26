import { redirect } from "next/navigation";

// VTX-427: the platform administrators page moved into Settings › Platform;
// the old route redirects there so bookmarks and shared links keep working.
export default async function PlatformAdminsRedirectPage({
  params,
}: {
  params: Promise<{ workspaceSlug: string }>;
}) {
  const { workspaceSlug } = await params;
  redirect(`/${workspaceSlug}/settings?tab=platform-admins`);
}
