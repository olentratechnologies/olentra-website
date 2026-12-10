/**
 * Small, framework-free helpers for the portal assistant panel, kept here so they can be tested
 * with node --test (apps/web/scripts/assistant-ui.test.mjs).
 */

/**
 * The answer as plain text, for copying and reading aloud: Markdown marks removed, links reduced
 * to their text, list items kept on their own lines.
 */
export function plainText(markdown) {
  return String(markdown || "")
    .replace(/```[^\n]*\n([\s\S]*?)```/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[^\w*])\*(?!\s)([^*\n]+?)\*(?!\w)/g, "$1$2")
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]{0,3}>[ \t]?/gm, "")
    .replace(/^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*$/gm, "")
    .replace(/^[ \t]*[-*+•][ \t]+/gm, "• ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** True while the reader is at (or within `slack` pixels of) the bottom: only then does the list follow a streaming answer. */
export function isNearBottom({ scrollTop, scrollHeight, clientHeight }, slack = 48) {
  return scrollHeight - scrollTop - clientHeight <= slack;
}

/** Enter pressed to pick a character in an input method (Chinese, Japanese, Korean…), which must not send the question. */
export function isComposingEnter(event) {
  return Boolean(event?.isComposing || event?.nativeEvent?.isComposing || event?.keyCode === 229);
}

/** Only these links in an answer are followed: web links open in a new tab, portal paths in the same tab. */
export function answerLink(href) {
  const value = String(href || "").trim();
  if (/^\/intern\/portal(\/[\w\-./?=&#%]*)?$/.test(value) && !value.includes("..")) return { href: value, external: false };
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? { href: url.href, external: true } : null;
  } catch {
    return null;
  }
}

/** The person's last question, for Retry and Edit. */
export function lastQuestion(messages) {
  for (let i = (messages?.length ?? 0) - 1; i >= 0; i--) if (messages[i].role === "user") return messages[i].text;
  return "";
}

/** "14:05" in India time, the portal's clock, plus the full date and time for a tooltip. */
export function messageTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const short = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" }).format(date);
  const full = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(date);
  return { short, full: `${full} IST`, iso: date.toISOString() };
}

/**
 * Text split into short pieces for reading aloud. Some browsers stop long utterances part-way, so
 * each piece is a sentence or a list line, and long ones are split at commas or spaces.
 */
export function speechChunks(text, max = 180) {
  const pieces = [];
  for (const line of String(text || "").split(/\n+/).map(item => item.replace(/^•\s*/, "").trim()).filter(Boolean)) {
    for (const sentence of line.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) || [line]) {
      let rest = sentence.trim();
      while (rest.length > max) {
        const cut = Math.max(rest.lastIndexOf(", ", max), rest.lastIndexOf(" ", max));
        const at = cut > max / 3 ? cut + 1 : max;
        pieces.push(rest.slice(0, at).trim());
        rest = rest.slice(at).trim();
      }
      if (rest) pieces.push(rest);
    }
  }
  return pieces;
}

/** The voice to read with: Indian English first, then British, then any English, then the default. */
export function pickVoice(voices) {
  const list = Array.from(voices || []);
  const by = test => list.find(voice => test(String(voice.lang || "").replace("_", "-").toLowerCase()));
  return by(lang => lang === "en-in") || by(lang => lang === "en-gb") || by(lang => lang.startsWith("en")) || list.find(voice => voice.default) || null;
}

/** A chat as plain text for "Download chat": who said what and when, without Markdown marks. */
export function chatTranscript(messages, { title = "Olentra Assistant chat", downloadedAt = new Date().toISOString() } = {}) {
  const who = role => (role === "user" ? "You" : role === "update" ? "Portal update" : "Assistant");
  const lines = [title, `Downloaded ${messageTime(downloadedAt)?.full ?? ""}`, "Answers are written by AI and can be wrong; the portal is the source of truth.", ""];
  for (const row of messages || []) {
    if (!row?.text) continue;
    const time = row.at ? messageTime(row.at)?.full : null;
    lines.push(`${who(row.role)}${time ? ` (${time})` : ""}:`, plainText(row.text), "");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

/** Chats whose title contains every word typed in the search box. */
export function filterChats(chats, query) {
  const words = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
  return (chats || []).filter(chat => words.every(word => String(chat.title || "").toLowerCase().includes(word)));
}
