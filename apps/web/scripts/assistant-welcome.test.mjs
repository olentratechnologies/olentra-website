import test from "node:test";
import assert from "node:assert/strict";
import { suggestionQuestions, welcomeCards } from "../src/lib/intern/assistant-welcome.mjs";

const subjects = {
  candidate: [/application/, /interview/, /message/],
  offer_sent: [/offer/, /terms/, /question/],
  offer_accepted: [/onboarding/, /documents/, /first day/],
  onboarding: [/requirements/, /submit/, /under review/],
  active: [/task/, /attendance/, /handbook/],
  completed: [/certificate/, /projects/, /feedback/],
  inactive: [/status/, /documents/, /message/],
  staff: [/application/, /attendance/, /message/],
};

for (const [stage, topics] of Object.entries(subjects)) {
  test(`the ${stage} welcome has three distinct, relevant drafts`, () => {
    const cards = welcomeCards(stage);
    assert.equal(cards.length, 3);
    assert.equal(new Set(cards.map(card => card.art)).size, 3);
    assert.equal(new Set(cards.map(card => card.title)).size, 3);
    cards.forEach(({ prompt }, index) => assert.match(prompt, topics[index]));
  });
}

test("a missing or unfamiliar stage never assumes active internship access", () => {
  for (const stage of [null, undefined, "intern", "new_stage", "constructor"]) {
    const cards = welcomeCards(stage);
    assert.deepEqual(cards.map(card => card.title), ["Review my updates", "Find my documents", "Draft a message to the team"]);
  }
});

test("starter and follow-up chips keep the server's text and order, without empty or duplicate buttons", () => {
  assert.deepEqual(suggestionQuestions(["What's due?", null, "", "   ", "下一步是什么？", "What's due?"]), ["What's due?", "下一步是什么？"]);
  assert.deepEqual(suggestionQuestions(undefined), []);
  assert.deepEqual(suggestionQuestions("hello"), []);
});
