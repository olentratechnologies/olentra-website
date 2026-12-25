import test from "node:test";
import assert from "node:assert/strict";
import {
  answerLink, answerProgress, approvalFields, chatTranscript, filterChats, isComposingEnter,
  isNearBottom, lastQuestion, messageTime, pickVoice, plainText, showWelcome, speechChunks, streamRow,
} from "../src/lib/intern/assistant-ui.mjs";

test("copying and reading aloud use the answer's plain text, without Markdown marks", () => {
  const answer = "Your **next deadline** is *Sat 12 Dec*.\n\n- Build the checklist\n- Verify `keyboard` access\n\nSee [My Projects](/intern/portal/projects).";
  assert.equal(plainText(answer), "Your next deadline is Sat 12 Dec.\n\n• Build the checklist\n• Verify keyboard access\n\nSee My Projects.");
  assert.equal(plainText("## Heading\n> quote"), "Heading\nquote");
  assert.equal(plainText("| a | b |\n|---|---|\n| 1 | 2 |"), "| a | b |\n\n| 1 | 2 |");
  assert.equal(plainText(""), "");
  assert.equal(plainText(null), "");
  // Asterisks in ordinary text survive.
  assert.equal(plainText("2 * 3 = 6"), "2 * 3 = 6");
});

test("the list follows a streaming answer only while the reader is at the bottom", () => {
  assert.equal(isNearBottom({ scrollTop: 552, scrollHeight: 1000, clientHeight: 400 }), true);
  assert.equal(isNearBottom({ scrollTop: 300, scrollHeight: 1000, clientHeight: 400 }), false);
});

test("Enter used to pick a character in an input method doesn't send", () => {
  assert.equal(isComposingEnter({ isComposing: true }), true);
  assert.equal(isComposingEnter({ nativeEvent: { isComposing: true } }), true);
  assert.equal(isComposingEnter({ keyCode: 229 }), true);
  assert.equal(isComposingEnter({ keyCode: 13 }), false);
});

test("answer links: only web links and portal paths are followed", () => {
  assert.deepEqual(answerLink("https://example.com/a"), { href: "https://example.com/a", external: true });
  assert.deepEqual(answerLink("/intern/portal/projects"), { href: "/intern/portal/projects", external: false });
  assert.equal(answerLink("javascript:alert(1)"), null);
  assert.equal(answerLink("data:text/html,hi"), null);
  assert.equal(answerLink("/intern/dashboard"), null);
  assert.equal(answerLink("/intern/portal/../dashboard"), null);
  assert.equal(answerLink("//evil.example"), null);
  // The staff assistant's answers link to dashboard pages, and only those.
  assert.deepEqual(answerLink("/intern/dashboard/applications/OL-1", "dashboard"), { href: "/intern/dashboard/applications/OL-1", external: false });
  assert.equal(answerLink("/intern/portal", "dashboard"), null);
  assert.equal(answerLink("https://example.com/?q=data", "dashboard"), null);
  assert.equal(answerLink("/intern/dashboard/../portal", "dashboard"), null);
  assert.equal(answerLink("/intern/dashboardx", "dashboard"), null);
  assert.equal(answerLink(""), null);
});

test("Retry and Edit use the person's last question", () => {
  assert.equal(lastQuestion([{ role: "user", text: "a" }, { role: "assistant", text: "b" }, { role: "user", text: "c" }, { role: "assistant", text: "" }]), "c");
  assert.equal(lastQuestion([]), "");
});

test("message times are shown in India time", () => {
  assert.deepEqual(messageTime("2026-12-10T09:05:00.000Z"), { short: "14:35", full: "Thu, 10 Dec 2026, 14:35 IST", iso: "2026-12-10T09:05:00.000Z" });
  assert.equal(messageTime("not a date"), null);
});

test("answers are read aloud in short pieces, a sentence or list line at a time", () => {
  assert.deepEqual(speechChunks("Your deadline is Sat 12 Dec. It's for the checklist!\n\n• Build it\n• Test it"), ["Your deadline is Sat 12 Dec.", "It's for the checklist!", "Build it", "Test it"]);
  const long = speechChunks(`${"word ".repeat(80)}end`, 100);
  assert.ok(long.length > 1 && long.every(piece => piece.length <= 100));
  assert.deepEqual(speechChunks(""), []);
});

test("read aloud prefers an Indian English voice", () => {
  const voices = [{ name: "US", lang: "en-US" }, { name: "UK", lang: "en-GB" }, { name: "IN", lang: "en_IN" }, { name: "HI", lang: "hi-IN", default: true }];
  assert.equal(pickVoice(voices).name, "IN");
  assert.equal(pickVoice(voices.slice(0, 2)).name, "UK");
  assert.equal(pickVoice([{ name: "HI", lang: "hi-IN", default: true }]).name, "HI");
  assert.equal(pickVoice([]), null);
});

test("a downloaded chat says who said what and when, as plain text", () => {
  const text = chatTranscript([
    { role: "user", text: "When is my deadline?", at: "2026-12-10T09:05:00.000Z" },
    { role: "assistant", text: "**Sat 12 Dec**", at: "2026-12-10T09:05:30.000Z" },
    { role: "assistant", text: "" },
  ], { downloadedAt: "2026-12-10T10:00:00.000Z" });
  assert.equal(text, "Olentra Assistant chat\nDownloaded Thu, 10 Dec 2026, 15:30 IST\nAnswers are written by AI and can be wrong; the portal is the source of truth.\n\nYou (Thu, 10 Dec 2026, 14:35 IST):\nWhen is my deadline?\n\nAssistant (Thu, 10 Dec 2026, 14:35 IST):\nSat 12 Dec\n");
});

test("searching past chats matches every word in the title", () => {
  const chats = [{ title: "Do I have any warnings?" }, { title: "When is my next deadline?" }];
  assert.deepEqual(filterChats(chats, "next DEADLINE").map(chat => chat.title), ["When is my next deadline?"]);
  assert.equal(filterChats(chats, "").length, 2);
  assert.equal(filterChats(chats, "offer").length, 0);
});

test("only an available, fully opened, empty chat shows the welcome screen", () => {
  const empty = { info: { available: true }, messages: [], actions: [] };
  assert.equal(showWelcome(empty), true);
  for (const change of [
    { info: null }, { info: { available: false } }, { messages: [{ role: "update" }] },
    { actions: [{ status: "proposed" }] }, { preparingHelp: true },
    { waiting: true }, { loading: true }, { busy: { turnId: null } },
  ]) assert.equal(showWelcome({ ...empty, ...change }), false);
});

const stream = () => ({ role: "assistant", text: "", steps: [], status: "streaming" });
const live = { connected: true };

test("approval cards keep fixed terms and avoid showing an original value beside the editable one", () => {
  const terms = { label: "Length", value: "3 months" };
  const preview = { fields: [terms, { label: "Reason", value: "Original" }] };
  const action = { status: "proposed", preview, editable: [{ name: "reason", label: "Reason (optional)" }] };
  assert.deepEqual(approvalFields(action), [terms]);
  assert.deepEqual(approvalFields({ ...action, status: "executed" }), preview.fields);
  const bio = { fields: [{ label: "Bio", value: "Old → New" }] };
  assert.deepEqual(approvalFields({ status: "proposed", tool: "update_my_profile", preview: bio, editable: [{ label: "Bio" }] }), bio.fields);
});

test("parallel lookups can interrupt text and return to a single loading state until the next words", () => {
  let row = stream();
  const emit = (event, data) => { row = streamRow(row, "assistant." + event, { turnId: "turn", ...data }); };
  assert.match(answerProgress(row, live), /Preparing/);
  emit("text", { delta: "First " });
  assert.equal(answerProgress(row, live), "");
  emit("tool_start", { callId: "a", title: "Project plan" });
  emit("tool_start", { callId: "b", title: "Attendance" });
  assert.equal(answerProgress(row, live), "Project plan · Attendance");
  emit("tool_end", { callId: "b", ok: false });
  assert.equal(answerProgress(row, live), "Project plan");
  emit("tool_end", { callId: "a", ok: true });
  assert.match(answerProgress(row, live), /Preparing/);
  emit("text", { delta: "answer" });
  assert.equal(row.text, "First answer");
  assert.equal(answerProgress(row, live), "");
  assert.deepEqual(row.steps.map(step => step.ok), [true, false]);
  emit("done", { status: "done", text: "Final answer", followUps: ["What next?"] });
  assert.equal(row.text, "Final answer");
  assert.equal(row.fresh, true);
  assert.deepEqual(row.followUps, ["What next?"]);
});

test("approval before text binds to its turn, while reconnect and help take priority over typing", () => {
  const row = streamRow(stream(), "assistant.approval", { turnId: "card" });
  assert.equal(row.turnId, "card");
  assert.match(answerProgress(row, { connected: false, waiting: true }), /Reconnecting/);
  assert.match(answerProgress(row, { ...live, waiting: true }), /Waiting/);
  assert.match(answerProgress(null, { ...live, preparingHelp: true }), /message/);
  const user = { role: "user", text: "Please help" };
  assert.equal(streamRow(user, "assistant.text", { delta: "Hi" }), user);
});

test("all terminal events stop the loader, including interrupted lookups", () => {
  for (const status of ["done", "failed", "cancelled"]) {
    const row = streamRow({ ...stream(), text: "Partial" }, "assistant.tool_start", { callId: "a", title: "Project plan" });
    const result = streamRow(row, "assistant.done", { status, text: "Finished" }, "2026-12-17T10:00:00Z");
    assert.equal(result.status, status);
    assert.equal(result.text, status === "done" ? "Finished" : "Partial");
    assert.equal(result.at, "2026-12-17T10:00:00Z");
    assert.equal(answerProgress(result, live), "");
    assert.equal(streamRow(result, "assistant.text", { delta: "late" }), result);
  }
});
