"use client";

import { isProjectWork } from "@/lib/intern/project-work.mjs";
import { useId } from "react";
import Link from "next/link";
import {
  BriefcaseBusiness,
  CalendarDays,
  ChartNoAxesCombined,
  ClipboardList,
  Flag,
  GraduationCap,
  Link2,
  Megaphone,
  Pin,
  UsersRound,
} from "lucide-react";
import { useInternship } from "@/components/intern/InternshipProvider";
import { civilDay } from "@/lib/intern/portal-home-model.mjs";
import { InternProjectLinks } from "../ProjectLinks";
import { TeamRoster } from "./MyTeam";
import { AskAssistantButton, EmptyState, Heading, Panel, Progress, Status, WorkGate, formatDate } from "./PortalUI";
import portal from "./portal.module.css";
import styles from "./my-team.module.css";

function projectHref(projectId, taskId) {
  const path = `/intern/portal/projects/${encodeURIComponent(projectId)}`;
  return taskId ? `${path}#task-${encodeURIComponent(taskId)}` : path;
}

function TeamSection({ title, icon: Icon, children, caption }) {
  const titleId = useId();
  return (
    <Panel className={styles.section} aria-labelledby={titleId}>
      <header className={styles.sectionHeader}>
        <h2 id={titleId}><Icon size={17} aria-hidden="true" />{title}</h2>
        {caption && <span className={styles.meta}>{caption}</span>}
      </header>
      {children}
    </Panel>
  );
}

function DateText({ date }) {
  return <time dateTime={String(date).slice(0, 10)}>{formatDate(date)}</time>;
}

function TeamProgress({ progress }) {
  const { total = 0, approved = 0, underReview = 0 } = progress || {};
  return (
    <TeamSection title="Team progress" icon={ChartNoAxesCombined}>
      {total ? (
        <>
          <p className={styles.progressTotal}><strong>{approved} of {total}</strong> tasks approved</p>
          <Progress value={approved / total * 100} label="Percentage of team tasks approved" />
          <dl className={styles.progressStats}>
            <div><dt>Approved</dt><dd>{approved}</dd></div>
            <div><dt>Under review</dt><dd>{underReview}</dd></div>
            <div><dt>Open</dt><dd>{Math.max(0, total - approved - underReview)}</dd></div>
          </dl>
        </>
      ) : <p className={styles.empty}>Team progress appears when members have tasks on a team project.</p>}
    </TeamSection>
  );
}

function TeamProjects({ projects }) {
  return (
    <TeamSection title="Team projects" icon={BriefcaseBusiness}>
      {projects.length ? (
        <ul className={styles.rows}>
          {projects.map(project => (
            <li className={styles.row} key={project.id}>
              <div className={styles.rowCopy}>
                <Link className={portal.textLink} href={projectHref(project.id)}>{project.name}</Link>
                <span className={styles.meta}>{project.dueOn ? <>Due <DateText date={project.dueOn} /></> : "No deadline set"}</span>
              </div>
              {project.status && <Status value={project.status} />}
            </li>
          ))}
        </ul>
      ) : <p className={styles.empty}>Your team’s projects will appear here once assigned.</p>}
    </TeamSection>
  );
}

function TaskTracker({ groups, projectsById, ownTasks }) {
  const tasksById = new Map(ownTasks.map(task => [task.id, task]));
  return (
    <TeamSection title="Team task tracker" icon={ClipboardList}>
      {groups.length ? (
        <ul className={styles.rows}>
          {groups.map(group => {
            const project = projectsById.get(group.projectId);
            const task = tasksById.get(group.myTaskId);
            return (
              <li className={styles.row} key={group.id}>
                <div className={styles.rowCopy}>
                  {task
                    ? <Link className={portal.textLink} href={projectHref(project.id, task.id)}>{group.title}</Link>
                    : <strong>{group.title}</strong>}
                  <span className={styles.meta}>{project.name}{group.dueOn && <> · Due <DateText date={group.dueOn} /></>}</span>
                  <span className={styles.meta}>{group.approved} of {group.total} approved{group.underReview > 0 && ` · ${group.underReview} under review`}</span>
                </div>
                <div className={styles.taskStatus}>
                  <span className={styles.meta}>Your task</span>
                  <Status value={task?.status || group.myStatus || "Not assigned"} />
                </div>
              </li>
            );
          })}
        </ul>
      ) : <p className={styles.empty}>Assignments issued to your team will appear here.</p>}
    </TeamSection>
  );
}

function UpcomingDeadlines({ projects, projectsById, ownTasks }) {
  const today = civilDay();
  const dates = [
    ...projects
      .filter(project => project.status !== "Completed" && project.dueOn?.slice(0, 10) >= today && !ownTasks.some(task => isProjectWork(task) && task.projectId === project.id))
      .map(project => ({
        id: project.id,
        title: project.name,
        label: "Team project",
        dueOn: project.dueOn,
        href: projectHref(project.id),
        prompt: `When is the deadline for “${project.name}”, and what should I finish before then?`,
      })),
    ...ownTasks
      .filter(task => task.status !== "Approved" && task.dueOn?.slice(0, 10) >= today)
      .map(task => {
        const project = projectsById.get(task.projectId);
        return {
          id: task.id,
          title: isProjectWork(task) ? project.name : task.title,
          label: isProjectWork(task) ? "Submit the whole project" : `Your task · ${project.name}`,
          dueOn: task.dueOn,
          href: projectHref(task.projectId, task.id),
          prompt: `When is my ${isProjectWork(task) ? "" : `task “${task.title}” in `}${isProjectWork(task) ? "project " : ""}“${project.name}” due, and what should I finish before then?`,
        };
      }),
  ].sort((a, b) => a.dueOn.localeCompare(b.dueOn) || a.title.localeCompare(b.title));
  return (
    <TeamSection title="Upcoming deadlines" icon={CalendarDays}>
      {dates.length ? (
        <ul className={styles.rows}>
          {dates.map(date => (
            <li className={styles.row} key={date.id}>
              <div className={styles.rowCopy}>
                <Link className={portal.textLink} href={date.href}>{date.title}</Link>
                <span className={styles.meta}>{date.label}</span>
              </div>
              <div className={portal.actions}>
                <span className={styles.date}><DateText date={date.dueOn} /></span>
                <AskAssistantButton subject={`deadline for ${date.title}`} prompt={date.prompt} />
              </div>
            </li>
          ))}
        </ul>
      ) : <p className={styles.empty}>No upcoming project or task deadlines.</p>}
    </TeamSection>
  );
}

function TeamAnnouncements({ announcements }) {
  const ordered = [...announcements].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || String(b.createdOn).localeCompare(String(a.createdOn)));
  return (
    <TeamSection title="Team announcements" icon={Megaphone}>
      {ordered.length ? (
        <ul className={styles.rows}>
          {ordered.map(item => (
            <li className={styles.announcement} key={item.id}>
              <div className={styles.announcementTitle}>
                <h3>{item.title}</h3>
                {item.pinned && <span className={styles.pinned}><Pin size={12} aria-hidden="true" /> Pinned</span>}
              </div>
              <p>{item.body}</p>
              {item.createdOn && <span className={styles.meta}><DateText date={item.createdOn} /></span>}
            </li>
          ))}
        </ul>
      ) : <p className={styles.empty}>No announcements for your team yet.</p>}
    </TeamSection>
  );
}

function TeamMilestones({ milestones, projectsById }) {
  const ordered = [...milestones].sort((a, b) => (a.dueOn || "9999").localeCompare(b.dueOn || "9999") || a.title.localeCompare(b.title));
  return (
    <TeamSection title="Milestones" icon={Flag}>
      {ordered.length ? (
        <ul className={styles.rows}>
          {ordered.map(milestone => (
            <li className={styles.row} key={milestone.id}>
              <div className={styles.rowCopy}>
                <strong>{milestone.title}</strong>
                {milestone.projectId && <Link className={portal.textLink} href={projectHref(milestone.projectId)}>{projectsById.get(milestone.projectId).name}</Link>}
                <span className={styles.meta}>{milestone.ownerName || "Unassigned"}{milestone.dueOn && <> · Due <DateText date={milestone.dueOn} /></>}</span>
              </div>
              <Status value={milestone.status} />
            </li>
          ))}
        </ul>
      ) : <p className={styles.empty}>No milestones have been added for your team.</p>}
    </TeamSection>
  );
}

function SharedResources({ projects, githubAccount, githubEnabled }) {
  const withLinks = projects.filter(project => project.links?.length > 0);
  return (
    <TeamSection title="Shared resources" icon={Link2}>
      {withLinks.length ? (
        <div className={styles.resources}>
          {withLinks.map(project => (
            <InternProjectLinks
              key={project.id}
              projectName={project.name}
              links={project.links}
              githubAccount={githubAccount}
              githubEnabled={githubEnabled}
            />
          ))}
        </div>
      ) : <p className={styles.empty}>Resources shared with you on team projects will appear here.</p>}
    </TeamSection>
  );
}

function TeamWorkspace({ team, my, githubEnabled }) {
  const teamProjectIds = new Set(team.projects.map(project => project.id));
  // The personal project snapshot contains only the resources available to this intern.
  const projects = (my.projects || []).filter(project => teamProjectIds.has(project.id));
  const projectsById = new Map(projects.map(project => [project.id, project]));
  const ownTasks = (my.tasks || []).filter(task => projectsById.has(task.projectId));
  const taskGroups = (team.taskGroups || []).filter(group => projectsById.has(group.projectId));
  const milestones = (team.milestones || []).filter(milestone => !milestone.projectId || projectsById.has(milestone.projectId));
  return (
    <>
      <div className={styles.overview}>
        <TeamSection title={team.name} icon={UsersRound} caption={`${team.members.length} ${team.members.length === 1 ? "member" : "members"}`}>
          <div className={styles.mentor}>
            <GraduationCap size={18} aria-hidden="true" />
            <span className={styles.meta}>Team mentor</span>
            <strong>{team.mentorName || "No mentor assigned"}</strong>
          </div>
          <TeamRoster members={team.members} />
        </TeamSection>
        <TeamProgress progress={team.progress} />
      </div>
      <div className={styles.columns}>
        <div className={styles.stack}>
          <TeamProjects projects={projects} />
          <TaskTracker groups={taskGroups} projectsById={projectsById} ownTasks={ownTasks} />
          <SharedResources projects={projects} githubAccount={my.application?.githubAccount} githubEnabled={githubEnabled} />
        </div>
        <div className={styles.stack}>
          <UpcomingDeadlines projects={projects} projectsById={projectsById} ownTasks={ownTasks} />
          <TeamAnnouncements announcements={team.announcements || []} />
          <TeamMilestones milestones={milestones} projectsById={projectsById} />
        </div>
      </div>
    </>
  );
}

export default function PortalTeam() {
  const { data, my } = useInternship();
  const team = data?.myTeam;
  return (
    <>
      <Heading title="My Team" />
      <WorkGate>
        {team ? <TeamWorkspace team={team} my={my} githubEnabled={Boolean(data.githubIntegration?.enabled)} /> : (
          <Panel>
            <EmptyState icon={UsersRound} title="You don’t have a team yet" description="Your teammates and their shared projects will appear here once you’re assigned." />
          </Panel>
        )}
      </WorkGate>
    </>
  );
}
