import type { ChangeRule } from "../write-rules";
import { ATTENDANCE_CHANGES } from "./connected-attendance";
import { GITHUB_CHANGES } from "./connected-github";
import { PROJECT_CHANGES } from "./connected-projects";
import { REPOSITORY_CHANGES } from "./connected-repositories";
import { SLACK_CHANGES } from "./connected-slack";

/** Meetings, Slack, GitHub, and the project library with its assignments and requests. */
export const CONNECTED_CHANGES: Record<string, ChangeRule> = { ...ATTENDANCE_CHANGES, ...SLACK_CHANGES, ...GITHUB_CHANGES, ...REPOSITORY_CHANGES, ...PROJECT_CHANGES };
