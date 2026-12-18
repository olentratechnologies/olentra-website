import { createHash } from "node:crypto";
import type { ZoomParticipant } from "../zoom/zoom-client";
import { JOIN_EVENTS, LEAVE_EVENT, participantFields } from "../zoom/zoom-webhook";

/**
 * Turns what Zoom reports into connections (join → leave), and decides who each connection is.
 *
 * Identity, strongest first (display names are never enough on their own):
 *   1. the registrant ID from the intern's personal join link;
 *   2. a Zoom account ID already proven to belong to the intern (learnt from 1, or set by an admin);
 *   3. an exact match with the email the intern registered with;
 *   4. an admin's decision for this meeting (an intern, or "not an intern").
 *   5. staff (the host, a mentor, an admin): the mentor's own join link, or an exact match with a
 *      staff account's email or the meeting host's. They aren't interns, so they're set aside instead of holding up results.
 * Anything else stays unresolved and is shown to admins; it is never dropped.
 */
export type ParticipantRow = {
  id: string; source: "webhook" | "report"; instanceUuid: string; connectionKey: string; name: string; email: string;
  registrantId: string; participantUserId: string; joinedAt: number; leftAt: number | null; waitingRoom: boolean;
};
export type IdentityIndex = { byRegistrant: Map<string, string>; byParticipant: Map<string, string>; byEmail: Map<string, string>; staffEmails: Set<string>; staffRegistrants: Set<string> };
export type Resolution = { applicationId: string | null; guest: boolean };
export type Identity = { applicationId: string | null; by: "registrant ID" | "Zoom account" | "registered email" | "admin" | "staff" | null; guest: boolean; groupKey: string };

const JOINED = new Set(JOIN_EVENTS), LEFT = LEAVE_EVENT;
const time = (value: string) => { const at = Date.parse(value); return Number.isFinite(at) ? at : NaN; };
const lower = (value: unknown) => (typeof value === "string" ? value.trim().toLowerCase() : "");
export const normalizeName = (value: string) => value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
const rowId = (...parts: (string | number)[]) => createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 32);

/**
 * Connections from live webhook events. Events are ordered by Zoom's own timestamps, not arrival,
 * so out-of-order and repeated events give the same result. A join with no leave stays open
 * (leftAt null): its end is never invented.
 */
export function webhookRows(events: { event: string; eventTs?: number | null; payload: unknown }[]): ParticipantRow[] {
  type Point = { kind: "join" | "leave"; at: number; fields: ReturnType<typeof participantFields> };
  const groups = new Map<string, Point[]>();
  for (const item of events) {
    const joining = JOINED.has(item.event);
    if (!joining && item.event !== LEFT) continue;
    const fields = participantFields(item.payload);
    const key = fields.participantUuid || fields.userId || `${fields.registrantId}|${fields.userName}`;
    let at = time(joining ? fields.joinTime : fields.leaveTime);
    if (!Number.isFinite(at) && typeof item.eventTs === "number") at = item.eventTs;
    if (!fields.meetingUuid || !Number.isFinite(at)) continue;
    const group = `${fields.meetingUuid}\n${key}`;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push({ kind: joining ? "join" : "leave", at, fields });
  }
  const rows: ParticipantRow[] = [];
  for (const [group, points] of groups) {
    points.sort((a, b) => a.at - b.at || (a.kind === b.kind ? 0 : a.kind === "join" ? -1 : 1));
    const emit = (join: Point, leave: Point | null) => {
      const f = join.fields, g = leave?.fields;
      rows.push({
        id: rowId("webhook", group, join.at), source: "webhook", instanceUuid: f.meetingUuid, connectionKey: group.split("\n")[1],
        name: f.userName || g?.userName || "", email: lower(f.email || g?.email), registrantId: f.registrantId || g?.registrantId || "",
        participantUserId: f.participantUserId || g?.participantUserId || "", joinedAt: join.at, leftAt: leave ? leave.at : null, waitingRoom: false,
      });
    };
    let open: Point | null = null;
    for (const point of points) {
      if (point.kind === "join") {
        if (open && open.at === point.at) continue; // the same join delivered twice
        if (open) emit(open, null);
        open = point;
      } else if (open) { emit(open, point); open = null; }
      // A leave with no join before it is ignored: we don't know when that connection started.
    }
    if (open) emit(open, null);
  }
  return rows.sort((a, b) => a.joinedAt - b.joinedAt);
}

/** Connections from Zoom's post-meeting participant list (one row per connection). */
export function reportRows(instanceUuid: string, participants: ZoomParticipant[]): ParticipantRow[] {
  const seen = new Set<string>();
  const rows: ParticipantRow[] = [];
  for (const item of participants) {
    const joinedAt = time(item.join_time || "");
    if (!Number.isFinite(joinedAt)) continue;
    const leftAt = time(item.leave_time || "");
    const connectionKey = item.user_id || item.id || item.name || item.user_name || "";
    const id = rowId("report", instanceUuid, connectionKey, joinedAt);
    if (seen.has(id)) continue;
    seen.add(id);
    rows.push({
      id, source: "report", instanceUuid, connectionKey, name: item.name || item.user_name || "", email: lower(item.user_email),
      registrantId: item.registrant_id || "", participantUserId: item.participant_user_id || item.id || "",
      joinedAt, leftAt: Number.isFinite(leftAt) ? leftAt : null, waitingRoom: item.status === "in_waiting_room",
    });
  }
  return rows.sort((a, b) => a.joinedAt - b.joinedAt);
}

/**
 * Groups one person's connections for admin review: by Zoom account ID, else email, else display
 * name. The name is only used to group rows within one meeting, never to decide who someone is.
 */
export function groupKey(row: Pick<ParticipantRow, "participantUserId" | "email" | "name" | "connectionKey">) {
  if (row.participantUserId) return `zoom:${row.participantUserId}`;
  if (row.email) return `email:${row.email}`;
  const name = normalizeName(row.name);
  return name ? `name:${name}` : `connection:${row.connectionKey}`;
}

export function buildIdentityIndex(registrations: { applicationId: string; registrantId?: string | null; email?: string | null; knownParticipantIds?: string[] | null }[], staff: unknown[] = [], staffRegistrants: unknown[] = []): IdentityIndex {
  const index: IdentityIndex = { byRegistrant: new Map(), byParticipant: new Map(), byEmail: new Map(), staffEmails: new Set(staff.map(lower).filter(Boolean)), staffRegistrants: new Set(staffRegistrants.map(String)) };
  for (const reg of registrations) {
    if (reg.registrantId) index.byRegistrant.set(String(reg.registrantId), reg.applicationId);
    for (const id of reg.knownParticipantIds || []) index.byParticipant.set(String(id), reg.applicationId);
    if (reg.email) index.byEmail.set(lower(reg.email), reg.applicationId);
  }
  return index;
}

export function resolveIdentity(row: ParticipantRow, index: IdentityIndex, resolutions: Map<string, Resolution>): Identity {
  const key = groupKey(row);
  const byRegistrant = row.registrantId ? index.byRegistrant.get(row.registrantId) : undefined;
  if (byRegistrant) return { applicationId: byRegistrant, by: "registrant ID", guest: false, groupKey: key };
  const byParticipant = row.participantUserId ? index.byParticipant.get(row.participantUserId) : undefined;
  if (byParticipant) return { applicationId: byParticipant, by: "Zoom account", guest: false, groupKey: key };
  const byEmail = row.email ? index.byEmail.get(row.email) : undefined;
  if (byEmail) return { applicationId: byEmail, by: "registered email", guest: false, groupKey: key };
  const decided = resolutions.get(key);
  if (decided) return { applicationId: decided.guest ? null : decided.applicationId, by: decided.guest ? null : "admin", guest: decided.guest, groupKey: key };
  // Staff are grouped by their account (email, else their join link), so someone who connects twice
  // from different devices or Zoom sign-ins is listed once.
  if (row.email && index.staffEmails.has(row.email)) return { applicationId: null, by: "staff", guest: true, groupKey: `staff:email:${row.email}` };
  if (row.registrantId && index.staffRegistrants.has(row.registrantId)) return { applicationId: null, by: "staff", guest: true, groupKey: `staff:registrant:${row.registrantId}` };
  return { applicationId: null, by: null, guest: false, groupKey: key };
}

/** Interns whose name shares words with a participant's display name: suggestions for an admin, never automatic. */
export function nameSuggestions(name: string, people: { applicationId: string; name: string }[], limit = 3) {
  const words = new Set(normalizeName(name).split(/[^\p{L}\p{N}]+/u).filter(word => word.length > 1));
  if (!words.size) return [];
  return people
    .map(person => ({ ...person, score: normalizeName(person.name).split(/[^\p{L}\p{N}]+/u).filter(word => words.has(word)).length }))
    .filter(person => person.score > 0)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map(({ applicationId, name: personName }) => ({ applicationId, name: personName }));
}

/**
 * Two different display names connected at the same time through one personal link: a sign the
 * link may have been shared. Flagged for an admin; it doesn't change the result by itself.
 */
export function sharedLinkSuspected(rows: ParticipantRow[]) {
  const viaLink = rows.filter(row => row.registrantId && row.name);
  for (let i = 0; i < viaLink.length; i++) {
    for (let j = i + 1; j < viaLink.length; j++) {
      const a = viaLink[i], b = viaLink[j];
      if (normalizeName(a.name) === normalizeName(b.name)) continue;
      const aEnd = a.leftAt ?? Infinity, bEnd = b.leftAt ?? Infinity;
      if (a.joinedAt < bEnd && b.joinedAt < aEnd) return true;
    }
  }
  return false;
}
