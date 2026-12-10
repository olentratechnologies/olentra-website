import test from "node:test";
import assert from "node:assert/strict";
import { answerLink, isComposingEnter, isNearBottom, lastQuestion, messageTime, plainText } from "../src/lib/intern/assistant-ui.mjs";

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
