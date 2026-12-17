"use client";

import common from "./pages.module.css";
import attendance from "./attendance.module.css";
import styles from "./team-standup.module.css";

const DAYS = [["mon", "Mon"], ["tue", "Tue"], ["wed", "Wed"], ["thu", "Thu"], ["fri", "Fri"], ["sat", "Sat"], ["sun", "Sun"]];
const LENGTHS = [10, 15, 20, 30];

/** Days, time and length of standups the portal runs: for one team, or the first of many. */
export default function StandupFields({ value, onChange, timeLabel = "Starts at (IST)", limits = { earliest: "08:00", latest: "21:00" } }) {
  const set = (patch) => onChange({ ...value, ...patch });
  const toggle = (day) => set({ days: DAYS.map(([id]) => id).filter((id) => (id === day ? !value.days.includes(id) : value.days.includes(id))) });
  const lengths = LENGTHS.includes(value.durationMinutes) ? LENGTHS : [...LENGTHS, value.durationMinutes].sort((a, b) => a - b);
  return <div className={styles.fields}>
    <fieldset className={styles.days}>
      <legend>Days</legend>
      <div className={attendance.chips}>{DAYS.map(([id, label]) => <button key={id} type="button" aria-pressed={value.days.includes(id)} onClick={() => toggle(id)}>{label}</button>)}</div>
    </fieldset>
    <div className={common.formGrid}>
      <label className={common.field}>{timeLabel}<input type="time" required min={limits.earliest} max={limits.latest} step={300} value={value.startTime} onChange={(event) => set({ startTime: event.target.value })} /></label>
      <label className={common.field}>Length
        <select value={value.durationMinutes} onChange={(event) => set({ durationMinutes: Number(event.target.value) })}>{lengths.map((minutes) => <option key={minutes} value={minutes}>{minutes} minutes</option>)}</select>
      </label>
    </div>
  </div>;
}
