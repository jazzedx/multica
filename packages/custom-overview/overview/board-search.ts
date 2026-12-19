/**
 * The overview search params after switching the boards scope. A picked
 * squad (`?squad=`) belongs to the scope it was picked in, so it is dropped:
 * kept, it could name a squad the other scope does not have and strand the
 * squads board on "unavailable".
 */
export function scopeSearch(current: URLSearchParams, scope: "workspace" | "global") {
  const params = new URLSearchParams(current);
  if (scope === "global") params.set("scope", "global");
  else params.delete("scope");
  params.delete("squad");
  return params;
}
