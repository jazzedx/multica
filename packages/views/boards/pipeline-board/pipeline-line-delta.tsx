export function PipelineLineDelta({
  added,
  removed,
}: {
  added: number | null;
  removed: number | null;
}) {
  return (
    <span className="inline-flex gap-2 whitespace-nowrap font-mono text-caption tabular-nums">
      <span className="text-success">+{added?.toLocaleString() ?? "—"}</span>
      <span className="text-destructive">−{removed?.toLocaleString() ?? "—"}</span>
    </span>
  );
}