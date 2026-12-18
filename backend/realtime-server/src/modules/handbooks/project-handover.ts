// Delivered through the admin-only handbook editor. Saving, targeting and
// publishing still require the standard handbook workflow.
export const projectHandoverTemplate = {
  title: "Project ownership and handover",
  summary: "How to keep work accessible, document changes and hand over responsibilities securely.",
  body: `## Set up ownership

- Agree on the project owner, mentor and an authorized backup before work starts. Record them in the project documentation.
- Keep repositories, cloud resources, domains and administrative accounts under company control. Never leave one person as the only administrator.
- Use your own assigned login. Request access through your lead. Never send a password, recovery code or token to another person.

## Each working day

- Post your progress, blockers and next step in the portal. Link to the current task and approved work location.
- For engineering work, commit the day's code changes to the assigned branch in the company repository. Keep setup and testing instructions current. Do not commit credentials or private datasets.
- For other roles, save current drafts and source files in the approved team workspace. Record permissions for external assets.

## Weekly review

Team leads send the mentor a weekly report covering completed work, risks, unresolved decisions and upcoming milestones. Confirm the backup can find the latest work and explain the next steps. Ask an administrator to resolve any ownership gaps.

## Before a transfer or departure

1. Confirm the final working date and handover owner in writing. Use the notice terms in your accepted offer.
2. List open tasks, risks, deadlines, contacts and links to deliverables. For software, include deployment, testing and recovery instructions.
3. Walk the next owner through the project. Record questions, unresolved items and who will follow up.
4. Transfer file and service ownership through approved tools. Arrange asset return and retain the return receipt.
5. If access has already ended, request a supervised handover. Do not attempt to sign in again.

## Access closure

The responsible manager asks administrators to revoke repository, infrastructure, collaboration and other project access when authorization ends. Administrators verify removal, rotate affected credentials through approved tools and record completion. Report any remaining access immediately without using it.

## Support

Send questions or unresolved handover issues to intern.support@olentratechnologies.com. Keep confidential information out of ordinary email. This guidance does not change your offer or make payment conditional on clearance.`,
};
