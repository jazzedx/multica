/* global window, document */
// Isolated document shared by the three legacy collaboration views.
window.addEventListener("message", (event) => {
  if (event.source !== window.parent || event.data?.type !== "board-theme") return;
  if (event.data.theme === "light" || event.data.theme === "dark") {
    document.documentElement.dataset.theme = event.data.theme;
  }
});

function boardClock(meta, epoch = 0) {
  const options = { timeZone: meta.time_zone, year: "numeric", month: "2-digit", day: "2-digit" };
  const day = new Intl.DateTimeFormat("en-CA", options);
  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone: meta.time_zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const starts = new Map();
  function format(t, full) {
    const ms = (epoch + t) * 1000;
    if (!Number.isFinite(ms)) return "—";
    return day.format(ms).slice(full ? 0 : 5) + " " + clock.format(ms);
  }
  // Axis ticks are viewing-zone midnights. A day need not be 86400 seconds.
  function* ticks(from, until, step) {
    const date = Date.parse(day.format((epoch + from) * 1000) + "T00:00:00Z");
    for (let utc = date + 86400000; utc <= (epoch + until + 86400) * 1000; utc += step * 86400000) {
      if (!starts.has(utc)) {
        const label = new Date(utc).toISOString().slice(0, 10);
        let low = utc / 1000 - 86400,
          high = utc / 1000 + 86400;
        while (low < high) {
          const mid = Math.floor((low + high) / 2);
          if (day.format(mid * 1000) < label) low = mid + 1;
          else high = mid;
        }
        starts.set(utc, low - epoch);
      }
      const tick = starts.get(utc);
      if (tick >= until) break;
      if (tick > from) yield tick;
    }
  }
  return { format, ticks };
}
