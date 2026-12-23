import { PipelineConsolePage } from "@multica/custom-requirements/pipeline-console";

export default async function CockpitPipelinePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  const pick = (key: string): string | null => {
    const value = query[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (Array.isArray(value) && value[0]?.trim()) return value[0].trim();
    return null;
  };
  return (
    <PipelineConsolePage
      initialRun={pick("run")}
      initialIssue={pick("issue")}
      initialDemo={pick("demo") === "1"}
    />
  );
}
