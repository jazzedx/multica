interface Stamped {
  created_at?: string;
}

// A timeline item merged from streamed fragments keeps the time of its last
// fragment. The run's first reply is its first fragment, so that time is kept
// here, beside the item, without changing the item's shape.
const firstStamps = new WeakMap<Stamped, string>();

export function noteFirstStamp(item: Stamped, first: Stamped): void {
  if (first.created_at) firstStamps.set(item, first.created_at);
}

/** When the run log's first message was produced; undefined when unknown. */
export function firstMessageTime(items: readonly Stamped[]): string | undefined {
  let earliest: string | undefined;
  let earliestMs = Number.POSITIVE_INFINITY;
  for (const item of items) {
    const stamp = firstStamps.get(item) ?? item.created_at;
    const ms = stamp ? Date.parse(stamp) : Number.NaN;
    if (ms < earliestMs) {
      earliest = stamp;
      earliestMs = ms;
    }
  }
  return earliest;
}
