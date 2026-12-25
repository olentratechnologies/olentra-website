import type { Pins } from "./pins";

export const pins: Pins = {
  changes: {
    change_application_status: "approve people key | application.bulkUpdate application.update | application_ids! status!",
    reject_applications: "approve people key | application.rejectMany application.bulkUpdate | application_ids! send_email",
    add_application_note: "approve people key | application.update | application_id! note!",
    assign_reviewer: "now people key | application.assign staff.reviewers | application_ids! reviewer unassign",
    bookmark_applications: "now people key | application.bookmark | application_ids! bookmarked",
    score_application: "approve people key | review.save review.list | application_id! scores! comment",
    move_people_to_batch: "approve scoped key | application.moveBatch | to_batch! from_batch from_assignment_id statuses! role_ids schedule",
    undo_batch_move: "approve people key | program.undoBatchMove | move_id!",
    correct_applicant_email: "approve people key | application.correctEmail | application_id! new_email! resend",
    rerun_ai_review: "approve people key | application.aiReviewRerun | application_ids!",
    score_all_with_ai: "approve refuse never | application.aiReviewBackfill | ",
    save_view: "now own key | view.save view.list | name! filters!",
    delete_view: "now own key | view.delete view.list | name!",
  },
  atOnce: [
    ["assign_reviewer", "Staff only; the answer says who it was before, so it can be put back."],
    ["bookmark_applications", "Staff only; the same action removes it."],
    ["save_view", "The person's own filters; the answer says what it replaced."],
    ["delete_view", "The person's own filters; the answer says what they were."],
  ],
  lookups: { batches: "program.batchOverview force | ", reviewers: "staff.reviewers content | ", saved_views: "view.list content | " },
};
