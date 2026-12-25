import type { ChangeRule } from "../write-rules";
import { ASSIGNMENT_CHANGES } from "./content-assignments";
import { BATCH_WELCOME_CHANGES } from "./content-batches";
import { MESSAGE_CHANGES } from "./content-messages";
import { PAGE_CHANGES } from "./content-pages";
import { ROLE_CHANGES } from "./content-roles";

/** Changes to messages, emails, templates, handbooks, assignments, roles, batches and media. */
export const CONTENT_CHANGES: Record<string, ChangeRule> = { ...MESSAGE_CHANGES, ...PAGE_CHANGES, ...ROLE_CHANGES, ...ASSIGNMENT_CHANGES, ...BATCH_WELCOME_CHANGES };
