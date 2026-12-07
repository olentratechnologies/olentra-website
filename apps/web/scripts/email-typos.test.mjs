import test from "node:test";
import assert from "node:assert/strict";
import { suggestEmailFix } from "../src/lib/intern/email-typos.mjs";

test("suggests the provider an applicant meant", () => {
  assert.equal(suggestEmailFix("harshinidubbaka01@gmail.con"), "harshinidubbaka01@gmail.com");
  assert.equal(suggestEmailFix("piyush131220@gmail.con"), "piyush131220@gmail.com");
  assert.equal(suggestEmailFix(" A@Gmial.com "), "a@gmail.com");
  assert.equal(suggestEmailFix("a@gmail.co"), "a@gmail.com");
  assert.equal(suggestEmailFix("a@yahoo.con"), "a@yahoo.com");
  assert.equal(suggestEmailFix("a@hotmial.com"), "a@hotmail.com");
  assert.equal(suggestEmailFix("a@outlok.com"), "a@outlook.com");
});

test("leaves real and unfamiliar domains alone", () => {
  for (const email of ["a@gmail.com", "a@mail.com", "a@gmx.com", "a@ymail.com", "a@me.com", "a@aol.com", "a@yahoo.co.in", "a@jntuh.ac.in", "a@vit.ac.in", "a@olentratechnologies.com", "a@iith.ac.in", "a@example.test", "", "nope", "a@"]) {
    assert.equal(suggestEmailFix(email), "", email);
  }
});
