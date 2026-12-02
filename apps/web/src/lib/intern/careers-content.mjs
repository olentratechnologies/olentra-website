// The careers page's own text (hero, roles heading, "Why choose Olentra", prerequisites, general FAQ, contact):
// the schema shared with the realtime service, plus helpers the page uses to read it.
export {
  AUTOMATIC_FAQ_IDS, CareersContentError, DEFAULT_CAREERS_CONTENT, WHY_ART, careersMediaRefs, defaultCareersContent, normalizeCareersContent,
} from "../../../../../backend/realtime-server/src/modules/programs/careers-content.mjs";
import { AUTOMATIC_FAQ_IDS, DEFAULT_CAREERS_CONTENT } from "../../../../../backend/realtime-server/src/modules/programs/careers-content.mjs";

const object = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : null);

/**
 * The published careers page text from the catalog, section by section; any section the catalog
 * lacks (service down, older service) uses today's built-in text, so the page never shows blanks.
 */
export function careersPage(catalog) {
  const page = object(catalog?.page) || {};
  const section = (name) => object(page[name]) || DEFAULT_CAREERS_CONTENT[name];
  return {
    hero: { ...DEFAULT_CAREERS_CONTENT.hero, ...section("hero") },
    roles: section("roles"),
    why: section("why"),
    prerequisites: section("prerequisites"),
    faq: section("faq"),
    contactEmail: typeof page.contactEmail === "string" && page.contactEmail ? page.contactEmail : DEFAULT_CAREERS_CONTENT.contactEmail,
  };
}

/**
 * The FAQ in its usual order: questions answered from live data stay where they are; the general
 * ones use staff's wording, disappear when staff removed them, and new ones follow at the end.
 */
export function mergeFaq(computed, items = []) {
  const edited = new Map((Array.isArray(items) ? items : []).filter((item) => item?.id && item.question && item.answer).map((item) => [item.id, item]));
  const merged = computed.flatMap((question) => {
    if (AUTOMATIC_FAQ_IDS.includes(question.id)) return [question];
    const own = edited.get(question.id);
    return own ? [{ ...question, question: own.question, answer: own.answer }] : [];
  });
  const known = new Set(computed.map((question) => question.id));
  return [...merged, ...[...edited.values()].filter((item) => !known.has(item.id)).map(({ id, question, answer }) => ({ id, question, answer }))];
}

/** Splits text so a phrase (the company name) can be shown in bold wherever it appears. */
export function emphasize(text, phrase) {
  const value = String(text || "");
  if (!phrase || !value.includes(phrase)) return [{ text: value, strong: false }];
  return value.split(phrase).flatMap((part, index) => (index ? [{ text: phrase, strong: true }, { text: part, strong: false }] : [{ text: part, strong: false }])).filter((part) => part.text);
}
