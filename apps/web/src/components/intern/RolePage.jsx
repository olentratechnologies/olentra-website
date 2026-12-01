import Link from "next/link";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ArrowRight, BookOpen, Briefcase, CalendarCheck, Clock, Code, GraduationCap, Handshake, Languages, Laptop, Lightbulb, LineChart, Megaphone, MessagesSquare, Phone, Presentation, Rocket, ShieldCheck, Target, Users, Wifi } from "lucide-react";
import { DEFAULT_ACCENT } from "@/lib/intern/roles.mjs";
import { mediaImage } from "@/lib/intern/media-upload.mjs";
import RoleCard from "./RoleCard";
import ReferenceArt from "./ReferenceArt";
import styles from "./role-page.module.css";

const ICONS = { laptop: Laptop, wifi: Wifi, "calendar-check": CalendarCheck, "messages-square": MessagesSquare, rocket: Rocket, "graduation-cap": GraduationCap, briefcase: Briefcase, phone: Phone, languages: Languages, target: Target, users: Users, clock: Clock, handshake: Handshake, presentation: Presentation, "line-chart": LineChart, lightbulb: Lightbulb, "shield-check": ShieldCheck, "book-open": BookOpen, code: Code, megaphone: Megaphone };
/** Links in role text open safely; images in Markdown are not shown (use the gallery). */
const markdownComponents = {
  a: ({ href, children }) => <a href={href} rel="noopener noreferrer nofollow" target={/^https?:/.test(href || "") ? "_blank" : undefined}>{children}</a>,
  img: () => null,
};

function Picture({ image, alt, sizes, className, priority = false }) {
  if (!image) return null;
  // eslint-disable-next-line @next/next/no-img-element -- served at fixed widths by the internship service
  return <img className={className} src={image.src} srcSet={image.srcSet} sizes={sizes} width={image.width} height={image.height} alt={alt} loading={priority ? "eager" : "lazy"} decoding="async" />;
}

/**
 * One internship role's public page. Server-rendered from the role catalog; `open` says whether
 * the Apply button shows. A preview renders a draft the same way, marked as a preview.
 */
export default function RolePage({ role, media = {}, duration, open, preview = false, mediaBase }) {
  const content = role.content;
  const accent = content.accent && content.accent !== DEFAULT_ACCENT ? `color-mix(in srgb, ${content.accent} 72%, #0b1530)` : undefined;
  const cover = content.coverImageId ? mediaImage(media[content.coverImageId], mediaBase) : null;
  const applyHref = `/careers/intern?role=${encodeURIComponent(role.id)}#internship-application`;
  const gallery = (content.gallery || []).map((item) => ({ ...item, image: mediaImage(media[item.mediaId], mediaBase) })).filter((item) => item.image);
  const facts = [content.labels?.workMode, content.labels?.schedule, duration && `Duration: ${duration}`].filter(Boolean);
  const applyButton = open
    ? <a href={applyHref} className={styles.apply}>{content.ctaLabel || "Apply now"} <ArrowRight size={17} aria-hidden="true" /></a>
    : <span className={styles.closed}>Not accepting applications right now</span>;

  return (
    <main className={styles.page} style={accent ? { "--accent": accent } : undefined} id="main-content" data-theme="light">
      {preview && <p className={styles.previewBanner} role="status">Preview of unpublished changes. Only people with this link can see it, and it expires 15 minutes after it was opened from the dashboard.</p>}
      <div className={styles.container}>
        <nav aria-label="Breadcrumb">
          <ol className={styles.crumbs}>
            <li><Link href="/careers/intern">Internships</Link></li>
            <li aria-current="page">{content.name}</li>
          </ol>
        </nav>
        <section className={styles.hero} aria-labelledby="role-title">
          <div>
            <span className={styles.eyebrow}>{content.subtitle || "Internship program"}</span>
            <h1 id="role-title">{content.name}</h1>
            {content.summary && <p className={styles.summary}>{content.summary}</p>}
            {facts.length > 0 && <ul className={styles.facts}>{facts.map((fact) => <li key={fact}>{fact}</li>)}</ul>}
            <div className={styles.actions}>
              {applyButton}
              <Link href="/careers/intern#internship-tracks" className={styles.secondary}>All internship roles</Link>
            </div>
          </div>
          <div className={styles.heroMedia}>
            {cover ? <Picture image={cover} alt={content.coverAlt || ""} sizes="(max-width: 860px) 92vw, 45vw" priority /> : content.art ? <ReferenceArt name={content.art} className={styles.heroArt} /> : null}
          </div>
        </section>

        <section className={styles.section} aria-label="Program details">
          <RoleCard content={content} program={role} duration={duration} showHeader={false} />
        </section>

        {content.description && (
          <section className={styles.section} aria-labelledby="role-about">
            <h2 id="role-about">About the role</h2>
            <div className={styles.prose}><Markdown remarkPlugins={[remarkGfm]} components={markdownComponents} skipHtml>{content.description}</Markdown></div>
          </section>
        )}

        {content.prerequisites?.length > 0 && (
          <section className={styles.section} aria-labelledby="role-needs">
            <h2 id="role-needs">What you need to get started</h2>
            <ul className={styles.essentials}>
              {content.prerequisites.map((item) => {
                const Icon = ICONS[item.icon] || Rocket;
                return <li key={item.title}><Icon size={22} strokeWidth={1.9} aria-hidden="true" /><strong>{item.title}</strong>{item.text && <span>{item.text}</span>}</li>;
              })}
            </ul>
          </section>
        )}

        {gallery.length > 0 && (
          <section className={styles.section} aria-labelledby="role-gallery">
            <h2 id="role-gallery">Life in this role</h2>
            <div className={styles.gallery}>
              {gallery.map((item) => (
                <figure key={item.mediaId}>
                  <Picture image={item.image} alt={item.alt} sizes="(max-width: 600px) 92vw, 33vw" />
                  {item.caption && <figcaption>{item.caption}</figcaption>}
                </figure>
              ))}
            </div>
          </section>
        )}

        {content.faq?.length > 0 && (
          <section className={styles.section} aria-labelledby="role-faq">
            <h2 id="role-faq">Questions about this role</h2>
            <div className={styles.faq}>
              {content.faq.map((item) => (
                <details key={item.id}>
                  <summary>{item.question}</summary>
                  <div><Markdown remarkPlugins={[remarkGfm]} components={markdownComponents} skipHtml>{item.answer}</Markdown></div>
                </details>
              ))}
            </div>
          </section>
        )}

        <section className={styles.band} aria-label="Apply">
          <div>
            <h2>{open ? `Ready to apply for ${content.name}?` : "Applications for this role are closed"}</h2>
            <p>{open ? "It takes a few minutes: your details, your resume and a schedule that suits you." : "See the other internship roles, or check back for the next intake."}</p>
          </div>
          {open ? applyButton : <Link href="/careers/intern#internship-tracks" className={styles.apply}>See all roles <ArrowRight size={17} aria-hidden="true" /></Link>}
        </section>
      </div>
    </main>
  );
}
