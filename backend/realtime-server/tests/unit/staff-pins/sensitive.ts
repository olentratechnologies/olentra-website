import type { Pins } from "./pins";

export const pins: Pins = {
  changes: {
    invite_staff: "typed refuse key | staff.invite | name! email! role!",
    resend_staff_invite: "approve refuse key | staff.resendInvite | email!",
    change_staff_access: "typed refuse key | staff.update | email! role disabled",
    create_staff_role: "typed refuse key | role.create | name! permissions! mentoring",
    change_staff_role: "typed refuse key | role.update | role! new_name add_permissions remove_permissions mentoring",
    change_program_settings: "approve refuse key | settings.update | program_name taking_applications internship_type deadline remove_deadline duration_quantity duration_unit onboarding_lead_days",
    change_notification_settings: "approve refuse key | settings.update | application_alerts rejection_emails weekly_digest review_reminder",
    set_scoring_criteria: "approve refuse key | settings.update | criteria!",
    set_onboarding_documents: "approve refuse key | settings.update | documents!",
    set_applicant_data_deletion: "typed refuse key | settings.update | days turn_off",
    set_activity_history_days: "typed refuse never | activity.settings.save | days!",
    change_portal_assistant_settings: "approve refuse never | assistantSettings.save | available_to candidates interns monthly_budget_usd questions_per_day voice_input",
    link_agent_key: "approve refuse never | agentKey.setConnection | key_id! connection_id",
    submit_test_application: "approve scoped never | application.submitTest | name! email! role_id! schedule! linkedin github video_url",
    delete_test_account: "typed people never | testAccount.delete | application_id!",
    erase_applicant: "typed refuse never | applicant.erase | application_id!",
  },
  atOnce: [],
  lookups: {
    staff: "staff.list refuse | page pageSize", staff_roles: "role.list content | ", activity_log: "audit.list refuse | page pageSize area", program_settings: "intern.snapshot content | ", activity_settings: "activity.settings.get content | ",
    portal_assistant: "assistant.stats refuse | month", agent_keys: "agentKey.list refuse | ", test_accounts: "testAccount.list force | schedule batch", ai_review_queue: "application.aiQueue refuse | ",
  },
};
