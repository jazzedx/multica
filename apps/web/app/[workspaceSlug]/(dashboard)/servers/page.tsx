import { redirect } from "next/navigation";

// VTX-571: the retired servers page now lives on the Ops board; kept as a
// redirect so old bookmarks and links keep working.
export default async function ServersRedirectPage({
  params,
}: {
  params: Promise<{ workspaceSlug: string }>;
}) {
  const { workspaceSlug } = await params;
  redirect(`/${workspaceSlug}/boards?view=ops`);
}
