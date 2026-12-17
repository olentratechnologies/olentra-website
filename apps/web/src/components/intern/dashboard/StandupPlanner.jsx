"use client";

import { useEffect, useMemo, useState } from "react";
import { useInternship } from "../InternshipProvider";
import StandupFields from "./StandupFields";
import styles from "./team-standup.module.css";

const USUAL = { days: ["mon", "tue", "wed", "thu", "fri"], startTime: "10:00", durationMinutes: 15 };

/**
 * Times for many standups at once: days, length and the first time are set once, the portal proposes
 * a free time per team, and any of them can be changed. Saving checks them again.
 */
export function useStandupPlanner(teams, enabled = true) {
  const { commands } = useInternship();
  const [slot, setSlotState] = useState(USUAL);
  const [edits, setEdits] = useState({});
  const [proposal, setProposal] = useState(null);
  const count = teams.length, askKey = JSON.stringify({ count, ...slot });
  useEffect(() => {
    if (!enabled || !count) return undefined;
    let current = true;
    const timer = setTimeout(async () => {
      const result = await commands.teamRead("attendance.standups.times", JSON.parse(askKey));
      if (current) setProposal({ key: askKey, times: result.ok ? result.data.times : [], error: result.ok ? "" : typeof result.error === "string" ? result.error : "Couldn’t work out the times. Please try again." });
    }, 250);
    return () => { current = false; clearTimeout(timer); };
  }, [askKey, commands, count, enabled]);
  const fresh = proposal?.key === askKey ? proposal : null;
  const rows = teams.map((team, index) => ({ ...team, startTime: edits[team.key] ?? fresh?.times[index] ?? "" }));
  const moved = fresh?.times[0] && fresh.times[0] !== slot.startTime ? slot.startTime : "";
  const full = fresh && !fresh.error ? rows.filter((row) => !row.startTime).length : 0;
  return {
    slot, rows, moved, error: fresh?.error || "", loading: enabled && count > 0 && !fresh, full,
    // New days, length or first time: every team is proposed a time again.
    setSlot: (value) => { setSlotState(value); setEdits({}); },
    setTime: (key, startTime) => setEdits((current) => ({ ...current, [key]: startTime })),
    ready: Boolean(fresh && !fresh.error && count && !full),
    items: rows.map(({ key, startTime }) => ({ key, days: slot.days, durationMinutes: slot.durationMinutes, startTime })),
  };
}

export default function StandupPlanner({ planner }) {
  const { slot, rows, moved, loading, error, full } = planner;
  const summary = useMemo(() => {
    const times = rows.map((row) => row.startTime).filter(Boolean).sort();
    return times.length > 1 ? `${times[0]} to ${times.at(-1)} IST` : times[0] ? `${times[0]} IST` : "";
  }, [rows]);
  return <>
    <StandupFields value={slot} onChange={planner.setSlot} timeLabel="First standup (IST)" />
    <p className={styles.check} role="status" data-ok={error || full ? false : undefined}>
      {error || (loading ? "Finding a free time for each team…" : full ? `No free time left for ${full === 1 ? "one team" : `${full} teams`} on these days. Choose a shorter standup, or set some teams up on other days.` : `${rows.length} ${rows.length === 1 ? "standup" : "standups"}, ${summary}. ${moved ? `${moved} is taken by another meeting. ` : ""}One account hosts them all, so each has its own time.`)}
    </p>
    <ul className={styles.times}>
      {rows.map((row) => <li key={row.key}>
        <span><strong>{row.name || "Unnamed team"}</strong><small>{row.memberCount === 1 ? "1 person" : `${row.memberCount} people`}</small></span>
        <input type="time" aria-label={`Standup time for ${row.name || "this team"}`} min="08:00" max="21:00" step={300} value={row.startTime} disabled={loading} onChange={(event) => planner.setTime(row.key, event.target.value)} />
      </li>)}
    </ul>
  </>;
}
