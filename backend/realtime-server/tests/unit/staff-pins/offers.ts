import type { Pins } from "./pins";

export const pins: Pins = {
  changes: {
    schedule_interview: "approve people key | interview.schedule | application_id! starts_at! meeting_url",
    cancel_interview: "approve people key | interview.cancel | application_id! reason",
    issue_certificates: "approve people key | certificate.generate | application_ids!",
    set_story_photo: "approve people key | story.setPhoto | story_id! photo remove",
    review_success_story: "approve people key | story.review story.list | story_id! decision!",
    send_offer: "approve people key | offer.send offer.preview | application_id! kind! start_on stipend open_for_days message duration duration_reason policy_profile",
    send_offers_to_many: "typed people key | offer.send offer.preview | application_ids! kind! start_on stipend open_for_days message",
    enrol_directly: "typed people key | offer.enrollDirect offer.preview | application_ids! agreement_note! start_on stipend message duration duration_reason policy_profile",
    remind_about_offer: "approve people key | offer.remind | application_id! again",
    set_offer_deadline: "approve people key | offer.extend | application_id! respond_by!",
    extend_offers: "approve people key | offer.extendMany offer.extendable | application_ids! days",
    tell_offer_expired: "approve people key | offer.notifyExpired offer.expiredNotices | application_ids!",
    revise_offer: "approve people key | offer.revise offer.preview | application_id! start_on reason! days_to_answer duration policy_profile",
    withdraw_offer_revision: "approve people key | offer.revision.withdraw | application_id!",
    approve_onboarding: "approve people key | onboarding.approve | application_id!",
    approve_onboarding_for_many: "typed people key | onboarding.approveMany onboarding.reviewQueue | application_ids!",
    review_onboarding_document: "approve people key | onboarding.reviewDocument | application_id! document! decision! note",
    remind_about_onboarding: "approve people key | onboarding.remind onboarding.pending | application_id!",
    remind_everyone_about_onboarding: "typed people key | onboarding.remindAll onboarding.pending | batch schedule application_ids",
    invite_to_quidlo: "approve people never | quidlo.invite | application_ids everyone_not_invited batch schedule",
    resend_quidlo_invitation: "approve people never | quidlo.resend | application_id!",
    remove_from_quidlo: "approve people never | quidlo.remove | application_id!",
    sync_quidlo: "approve refuse never | quidlo.sync quidlo.list | ",
  },
  // Every one of these emails or notifies somebody, calls Quidlo, or changes the public website.
  atOnce: [],
  lookups: { offer_preview: "offer.preview person applicationId | applicationId! startOn! expiresInDays route direct", success_stories: "story.list refuse | " },
};
