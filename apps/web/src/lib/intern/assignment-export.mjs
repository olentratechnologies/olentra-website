// The Day-1 assignments CSV. Each role's assignment has its own hand-in items and scoring criteria,
// so those columns are built from the rows being exported instead of from one fixed assignment.
import { DEFAULT_CRITERIA, DEFAULT_DELIVERABLES } from "./assessment-config.mjs";

const LEADING = ["Intern", "Email", "Program", "Status", "Sent", "Due", "Opened", "Submitted", "Late"];
const TRAILING = ["Total", "Out of", "Decision", "Review notes", "Reviewed by"];

/**
 * One column per label, in the order the labels are first seen. Each row is a list of
 * `{ label, value }`. A row without a label gets a blank cell; two entries with the same label in
 * one row share its cell.
 */
export function labelledColumns(rows) {
  const labels = [];
  const byRow = rows.map((entries) => {
    const values = new Map();
    for (const { label, value } of entries) {
      if (!labels.includes(label)) labels.push(label);
      if (!values.has(label)) values.set(label, []);
      if (value !== "" && value != null) values.get(label).push(value);
    }
    return values;
  });
  const cell = (found = []) => (found.length > 1 ? found.join("\n") : found[0] ?? "");
  return { labels, rows: byRow.map((values) => labels.map((label) => cell(values.get(label)))) };
}

/** What an assignment asked for and is scored on (assignments sent before roles had their own: the original ones). */
const deliverablesOf = (item) => (item.deliverables?.length ? item.deliverables : DEFAULT_DELIVERABLES);
const criteriaOf = (item) => (item.criteria?.length ? item.criteria : DEFAULT_CRITERIA);
/** What a reviewed assignment's total is out of: roles score on different numbers of criteria, each 1 to 5. */
const outOf = (item) => (item.review ? (item.review.max ?? criteriaOf(item).length * 5) : "");

/** `{ headers, rows }` for the assignments on screen, with each row's own hand-in items and scores. */
export function assignmentExport(items) {
  const handIns = labelledColumns(items.map((item) => deliverablesOf(item).map((entry) => ({ label: entry.label, value: item.submission?.[entry.id] || "" }))));
  const scores = labelledColumns(items.map((item) => criteriaOf(item).map((entry) => ({ label: entry.label, value: item.review?.scores?.[entry.id] ?? "" }))));
  return {
    headers: [...LEADING, ...handIns.labels, "Notes", ...scores.labels, ...TRAILING],
    rows: items.map((item, index) => [
      item.name, item.email, item.program, item.status, item.sentAt, item.dueAt, item.openedAt || "", item.submission?.submittedAt || "", item.submission?.late ? "Yes" : "",
      ...handIns.rows[index],
      item.submission?.notes || "",
      ...scores.rows[index],
      item.review?.total ?? "", outOf(item), item.review?.decision || "", item.review?.notes || "", item.review?.reviewerName || "",
    ]),
  };
}
