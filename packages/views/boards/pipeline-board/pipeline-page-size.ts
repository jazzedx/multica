/** Values accepted by `GET .../repository-activity/{id}?per_page=` (server max 100). */
export const PIPELINE_PAGE_SIZES = [10, 20, 50] as const;
export type PipelinePageSize = (typeof PIPELINE_PAGE_SIZES)[number];
export const DEFAULT_PIPELINE_PAGE_SIZE: PipelinePageSize = 20;

export function parsePipelinePageSize(raw: string | null): PipelinePageSize {
  const n = Number(raw);
  return PIPELINE_PAGE_SIZES.includes(n as PipelinePageSize)
    ? (n as PipelinePageSize)
    : DEFAULT_PIPELINE_PAGE_SIZE;
}