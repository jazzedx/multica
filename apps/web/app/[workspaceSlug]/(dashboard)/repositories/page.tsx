import { redirect } from "next/navigation";

// VTX-571: the retired code activity page now lives on the Code pipeline
// board; kept as a redirect so old bookmarks and links keep working.
export default async function RepositoriesRedirectPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { workspaceSlug } = await params;
  const query = await searchParams;
  const next = new URLSearchParams({ view: "pipeline" });
  for (const key of ["repository", "days", "since", "until"]) {
    const value = query[key];
    if (typeof value === "string" && value) next.set(key, value);
  }
  redirect(`/${workspaceSlug}/boards?${next.toString()}`);
}
