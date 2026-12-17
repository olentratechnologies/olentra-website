const portalDate = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric",
});

/** Chat dividers and history use the portal's clock, even when the viewer is abroad. */
export function dayLabel(at, now = new Date()) {
  if (at == null) return "";
  const time = new Date(at);
  if (!Number.isFinite(time.getTime())) return "";
  const day = portalDate.format(time);
  const today = new Date(now);
  if (day === portalDate.format(today)) return "Today";
  // India has no daylight saving transitions.
  if (day === portalDate.format(today.getTime() - 86_400_000)) return "Yesterday";
  return day;
}

/** assistant.list already sorts newest first. Preserve that order within each group. */
export function groupChats(chats, now = new Date()) {
  const groups = { Today: [], Yesterday: [], Earlier: [] };
  for (const chat of chats) {
    const day = dayLabel(chat.updatedAt, now);
    (groups[day] ?? groups.Earlier).push(chat);
  }
  return Object.entries(groups).filter(([, rows]) => rows.length);
}
