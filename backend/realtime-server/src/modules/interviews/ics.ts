/**
 * Minimal iCalendar (RFC 5545) invite for one interview. A cancellation uses
 * the same UID with a higher SEQUENCE, so calendars update the event in place.
 */
const stamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
/** Escapes text values: backslash, comma, semicolon and newlines. */
export const icsText = (value: string) => value.replace(/\\/g, "\\\\").replace(/;/g, "\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
/** Folds lines longer than 75 octets, as the format requires. */
function fold(line: string) {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const parts: string[] = [];
  let current = "";
  for (const character of line) {
    if (new TextEncoder().encode(current + character).length > (parts.length ? 74 : 75)) { parts.push(current); current = ""; }
    current += character;
  }
  parts.push(current);
  return parts.join("\r\n ");
}

export function interviewIcs({ uid, sequence, startsAt, minutes = 45, summary, description, url, method, now = new Date().toISOString() }: {
  uid: string; sequence: number; startsAt: string; minutes?: number; summary: string; description: string; url: string; method: "REQUEST" | "CANCEL"; now?: string;
}) {
  const end = new Date(new Date(startsAt).getTime() + minutes * 60_000).toISOString();
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Olentra Technologies//Internships//EN", "CALSCALE:GREGORIAN", `METHOD:${method}`,
    "BEGIN:VEVENT",
    `UID:${uid}@olentratechnologies.com`, `SEQUENCE:${sequence}`, `DTSTAMP:${stamp(now)}`, `DTSTART:${stamp(startsAt)}`, `DTEND:${stamp(end)}`,
    `SUMMARY:${icsText(summary)}`, `DESCRIPTION:${icsText(description)}`, `LOCATION:${icsText(url)}`, `URL:${url.replace(/[\r\n]/g, "")}`,
    `STATUS:${method === "CANCEL" ? "CANCELLED" : "CONFIRMED"}`,
    "END:VEVENT", "END:VCALENDAR",
  ];
  return lines.map(fold).join("\r\n") + "\r\n";
}

const ICS_DAYS: Record<string, string> = { mon: "MO", tue: "TU", wed: "WE", thu: "TH", fri: "FR", sat: "SA", sun: "SU" };
/** A quoted parameter value (a person's name): quotes and line breaks can't appear inside it. */
const icsName = (value: string) => `"${value.replace(/["\r\n]/g, " ").trim()}"`;

/**
 * A repeating standup, in India time: weekly on `days` from its first date (`from`) until `until`,
 * both included. Organizer and attendee make mail apps treat it as an invitation. Updates and
 * cancellations work as for an interview: same UID, higher SEQUENCE.
 */
export function standupIcs({ uid, sequence, startTime, durationMinutes, days, from, until, title, description, url, organizer, attendee, method, now = new Date().toISOString() }: {
  uid: string; sequence: number; startTime: string; durationMinutes: number; days: string[]; from: string; until: string; title: string; description: string; url: string;
  organizer: { name: string; email: string }; attendee: { name: string; email: string }; method: "REQUEST" | "CANCEL"; now?: string;
}) {
  const start = `${from.replace(/-/g, "")}T${startTime.replace(":", "")}00`;
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Olentra Technologies//Internships//EN", "CALSCALE:GREGORIAN", `METHOD:${method}`,
    "BEGIN:VTIMEZONE", "TZID:Asia/Kolkata", "BEGIN:STANDARD", "DTSTART:19700101T000000", "TZOFFSETFROM:+0530", "TZOFFSETTO:+0530", "TZNAME:IST", "END:STANDARD", "END:VTIMEZONE",
    "BEGIN:VEVENT",
    `UID:${uid}@olentratechnologies.com`, `SEQUENCE:${sequence}`, `DTSTAMP:${stamp(now)}`, `DTSTART;TZID=Asia/Kolkata:${start}`, `DURATION:PT${durationMinutes}M`,
    `RRULE:FREQ=WEEKLY;BYDAY=${days.map(day => ICS_DAYS[day]).join(",")};UNTIL=${stamp(new Date(Date.parse(`${until}T23:59:59+05:30`)).toISOString())}`,
    `ORGANIZER;CN=${icsName(organizer.name)}:mailto:${organizer.email}`,
    `ATTENDEE;CN=${icsName(attendee.name)};ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${attendee.email}`,
    `SUMMARY:${icsText(title)}`, `DESCRIPTION:${icsText(description)}`, `LOCATION:${icsText(url)}`, `URL:${url.replace(/[\r\n]/g, "")}`,
    `STATUS:${method === "CANCEL" ? "CANCELLED" : "CONFIRMED"}`, "TRANSP:OPAQUE",
    "END:VEVENT", "END:VCALENDAR",
  ];
  return lines.map(fold).join("\r\n") + "\r\n";
}

/** "Tuesday, 22 Dec 2026, 10:00 am IST (04:30 UTC)": a batch session's time, with the weekday (India time) so the day can't be misread. */
export function sessionTimeLabel(iso: string) {
  const weekday = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", weekday: "long" }).format(new Date(iso));
  return `${weekday}, ${interviewTimeLabel(iso)}`;
}

/** "12 Nov 2026, 3:30 pm IST (10:00 UTC)" — India time first, with UTC for anyone elsewhere. */
export function interviewTimeLabel(iso: string) {
  const date = new Date(iso);
  const ist = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
  return `${ist} IST (${date.toISOString().slice(11, 16)} UTC)`;
}
