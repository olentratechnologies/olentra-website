/**
 * Reads a Markdown file into the New project form: the first "# Heading" is the name (else the
 * file's name), the first paragraph is the description, everything but the title is the plan, and a
 * "Due: 2027-01-15" line is the due date. Fields the file doesn't have come back empty.
 */
export const PLAN_MAX = 100_000;
const NAME_MAX = 100, NAME_MIN = 3, DESCRIPTION_MAX = 600, DESCRIPTION_MIN = 12;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const FENCE = /^\s{0,3}(```|~~~)/;
const DUE = /^\s*(?:[-*]\s+)?[*_]*(?:project\s+)?(?:due(?:\s+(?:date|on|by))?|deadline)[*_]*\s*[:：][*_]*\s*(.+?)\s*[*_]*\s*$/i;
/** Lines that start something other than a paragraph: headings, lists, quotes, tables, rules, images, HTML. */
const NOT_PROSE = /^\s*(#{1,6}\s|[-*+]\s|\d{1,3}[.)]\s|>|\||([-*_])(\s*\2){2,}\s*$|!\[|<)/;

/** "15 January 2027", "Jan 15, 2027", "15/01/2027" (day first) or "2027-01-15" as YYYY-MM-DD; "" if it isn't a real date. */
export function readDate(value) {
  const text = String(value || "").trim().toLowerCase().replace(/(\d)(st|nd|rd|th)\b/g, "$1");
  let year, month, day, match;
  if ((match = /^(\d{4})-(\d{1,2})-(\d{1,2})\b/.exec(text))) [, year, month, day] = match.map(Number);
  else if ((match = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\b/.exec(text))) [, day, month, year] = match.map(Number);
  else if ((match = /^(\d{1,2})\s+([a-z]{3,9})\.?,?\s+(\d{4})\b/.exec(text))) { day = Number(match[1]); month = MONTHS.indexOf(match[2].slice(0, 3)) + 1; year = Number(match[3]); }
  else if ((match = /^([a-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})\b/.exec(text))) { month = MONTHS.indexOf(match[1].slice(0, 3)) + 1; day = Number(match[2]); year = Number(match[3]); }
  else return "";
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date.toISOString().slice(0, 10) : "";
}

/** Markdown marks removed, for the fields shown as plain text. */
export function plainText(value) {
  return String(value || "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2").replace(/(^|[\s(])[*_]([^*_]+)[*_](?=$|[\s).,;:!?])/g, "$1$2").replace(/`([^`]+)`/g, "$1")
    .replace(/\s+/g, " ").trim();
}

/** Cut at a word, with "…", when it's too long for its field. */
function fit(text, max) {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1), space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, "")}…`;
}

export function readProjectFile(source, fileName = "") {
  let lines = String(source || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").split("\n");
  let name = "", dueOn = "";
  // Front matter ("---" block at the very top): its title and due date are used, and it isn't part of the plan.
  const end = lines[0]?.trim() === "---" ? lines.findIndex((line, index) => index > 0 && line.trim() === "---") : -1;
  if (end > 0 && lines.slice(1, end).every((line) => !line.trim() || /^\s|^[\w-]+\s*:|^#|^-\s/.test(line))) {
    for (const line of lines.slice(1, end)) {
      const title = /^(?:title|name)\s*:\s*(.+)$/i.exec(line);
      if (title && !name) name = title[1].trim().replace(/^(["'])(.*)\1$/, "$2");
      if (!dueOn) dueOn = readDate(DUE.exec(line)?.[1]?.replace(/^["']|["']$/g, ""));
    }
    lines = lines.slice(end + 1);
  }
  let fence = "";
  const inCode = lines.map((line) => {
    const mark = FENCE.exec(line)?.[1];
    if (fence) { if (mark === fence) fence = ""; return true; }
    if (mark) { fence = mark; return true; }
    return false;
  });
  // The title: the first "# Heading", or a line underlined with "===".
  const at = lines.findIndex((line, index) => !inCode[index] && (/^\s{0,3}#\s+\S/.test(line) || (line.trim() && /^\s{0,3}=+\s*$/.test(lines[index + 1] || ""))));
  let start = 0;
  if (at >= 0) {
    const underlined = !/^\s{0,3}#\s/.test(lines[at]), size = underlined ? 2 : 1;
    name = plainText(lines[at].replace(/^\s*#\s+/, "").replace(/\s+#+\s*$/, "")) || name;
    lines.splice(at, size); inCode.splice(at, size);
    start = at;
  }
  if (!name) name = String(fileName).replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ").trim().replace(/^./, (letter) => letter.toUpperCase());
  if (!dueOn) for (let index = 0; index < lines.length && !dueOn; index++) if (!inCode[index]) dueOn = readDate(DUE.exec(lines[index])?.[1]);

  let description = "", paragraph = [];
  for (let index = start; index <= lines.length && !description; index++) {
    const line = lines[index];
    if (line !== undefined && line.trim() && !inCode[index] && !NOT_PROSE.test(line) && !DUE.test(line)) { paragraph.push(line.trim()); continue; }
    const text = plainText(paragraph.join(" "));
    if (text.length >= DESCRIPTION_MIN) description = fit(text, DESCRIPTION_MAX);
    paragraph = [];
  }
  return { name: name.length >= NAME_MIN ? fit(name, NAME_MAX) : "", description, plan: lines.join("\n").trim(), dueOn };
}
