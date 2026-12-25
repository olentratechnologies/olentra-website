import { REFUSE, testPerson, under, type MoreLookup } from "./define";

export const OFFER_LOOKUPS: Record<string, MoreLookup> = {
  // modules/lifecycle/offer-schedules.ts (offer.preview): works the dates out and returns before anything is written.
  offer_preview: {
    method: "offer.preview", page: "Offers", title: "Dates and deadline an offer would have", words: "end date duration calculate schedule offer terms", test: testPerson("applicationId"),
    description: "What an offer to one person would say if it started on startOn: the end date, the length, the schedule and the day to answer by. For an instant offer give route, for someone who already agreed give direct. Sends and saves nothing. Admins only.",
    params: { applicationId: { type: "id" }, startOn: { type: "day" }, expiresInDays: { type: "int", min: 1, max: 30 }, route: { type: "enum", values: ["instant"] }, direct: { type: "bool" } }, required: ["applicationId", "startOn"],
    keep: ["startOn", "endOn", "durationLabel", "schedule", "workMode", "expiresOn", "leadDays", "maxOpenDays", "payType", ...under("policy", "profile", "version")],
  },
  // modules/stories/stories.service.ts (story.list). It has no real/test filter.
  success_stories: {
    method: "story.list", page: "Certificates", title: "Interns' success stories", words: "testimonial quote careers page waiting review", test: REFUSE,
    description: "The newest 200 stories interns shared, those waiting for review first, each with its id, text and state. Approved ones are on the public careers page.",
    keep: under("*", "id", "applicationId", "displayName", "program", "quote", "status", "submittedOn", "reviewedOn"),
  },
};
