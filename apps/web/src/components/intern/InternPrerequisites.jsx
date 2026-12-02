import { BookOpen, Briefcase, CalendarCheck, Clock, Code, GraduationCap, Handshake, Languages, Laptop, Lightbulb, LineChart, Megaphone, MessagesSquare, Phone, Presentation, Rocket, ShieldCheck, Target, Users, Wifi } from "lucide-react";
import { DEFAULT_CAREERS_CONTENT } from "@/lib/intern/careers-content.mjs";
import styles from "./intern-sections.module.css";

export const PREREQUISITE_ICONS = { laptop: Laptop, wifi: Wifi, "calendar-check": CalendarCheck, "messages-square": MessagesSquare, rocket: Rocket, "graduation-cap": GraduationCap, briefcase: Briefcase, phone: Phone, languages: Languages, target: Target, users: Users, clock: Clock, handshake: Handshake, presentation: Presentation, "line-chart": LineChart, lightbulb: Lightbulb, "shield-check": ShieldCheck, "book-open": BookOpen, code: Code, megaphone: Megaphone };

/** General requirements for every internship role (each role's own page lists its specific ones). */
export default function InternPrerequisites({ content = DEFAULT_CAREERS_CONTENT.prerequisites }) {
  if (!content?.items?.length) return null;
  return (
    <section className={styles.section} id="internship-prerequisites" aria-labelledby="internship-prerequisites-title">
      <div className={styles.header}>
        {content.eyebrow && <span className={styles.eyebrow}>{content.eyebrow}</span>}
        <h2 id="internship-prerequisites-title">{content.title || "What you need to get started"}</h2>
        {content.intro && <p>{content.intro}</p>}
      </div>

      <h3 className={styles.subheading}>Essential requirements</h3>
      <ul className={styles.essentials} role="list">
        {content.items.map(({ icon, title, text }, index) => {
          const Icon = PREREQUISITE_ICONS[icon] || Rocket;
          return (
            <li key={`${index}-${title}`} className={styles.essential}>
              <span className={styles.essentialIcon} aria-hidden="true"><Icon size={20} strokeWidth={1.9} /></span>
              <strong>{title}</strong>
              {text && <span>{text}</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
