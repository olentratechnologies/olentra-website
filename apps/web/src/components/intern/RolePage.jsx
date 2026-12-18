import Link from "next/link";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { ArrowRight, Rocket } from "lucide-react";
import { DEFAULT_ACCENT, roleAccentStyle } from "@/lib/intern/roles.mjs";
import { mediaImage } from "@/lib/intern/media-upload.mjs";
import { applicantCountries, isRemoteRole, listNames } from "@/lib/intern/job-posting.mjs";
import { draftingPolicies, INTERNSHIP_POLICIES, showPolicyLinks } from "@/lib/intern/policy-routes.mjs";
import RoleCard from "./RoleCard";
import RoleArt from "./RoleArt";
import { PREREQUISITE_ICONS as ICONS } from "./InternPrerequisites";
import styles from "./role-page.module.css";

/** Links in role text open safely; images in Markdown are not shown (use the gallery). */
const markdownComponents = {
  a: ({ href, children }) => <a href={href} rel="noopener noreferrer nofollow" target={/^https?:/.test(href || "") ? "_blank" : undefined}>{children}</a>,
  img: () => null,
};
/** The description sits under the page's own "About the role" heading, so its headings start one level down. */
const descriptionComponents = {
  ...markdownComponents,
  h1: ({ children }) => <h3>{children}</h3>,
  h2: ({ children }) => <h3>{children}</h3>,
  h3: ({ children }) => <h4>{children}</h4>,
};

function Picture({ image, alt, sizes, className, priority = false }) {
  if (!image) return null;
  // eslint-disable-next-line @next/next/no-img-element -- served at fixed widths by the internship service
  return <img className={className} src={image.src} srcSet={image.srcSet} sizes={sizes} width={image.width} height={image.height} alt={alt} loading={priority ? "eager" : "lazy"} decoding="async" />;
}

/** "Sat, 12 Dec, 10:00 am IST": rendered on the server, so the time zone is stated. */
const istDate = (iso) => `${new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} IST`;

/**
 * One internship role's public page. Server-rendered from the role catalog; `open` says whether
 * the Apply button shows. A preview renders a draft the same way, marked as a preview.
 */
export default function RolePage({ role, media = {}, duration, open, opensAt = null, preview = false, mediaBase, otherRoles = [] }) {
  const content = role.content;
  const accent = content.accent && content.accent !== DEFAULT_ACCENT ? `color-mix(in srgb, ${content.accent} 72%, #0b1530)` : undefined;
  const cover = content.coverImageId ? mediaImage(media[content.coverImageId], mediaBase) : null;
  const applyHref = `/careers/intern?role=${encodeURIComponent(role.id)}#internship-application`;
  const gallery = (content.gallery || []).map((item) => ({ ...item, image: mediaImage(media[item.mediaId], mediaBase) })).filter((item) => item.image);
  // Where applicants may live is shown here as well as in the Google Jobs data, which must match the page.
  const facts = [content.labels?.workMode, isRemoteRole(content) && `Open to applicants in ${listNames(applicantCountries(content))}`, content.labels?.schedule, duration && `Duration: ${duration}`].filter(Boolean);
  const applyButton = open
    ? <a href={applyHref} className={styles.apply}>{content.ctaLabel || "Apply now"} <ArrowRight size={17} aria-hidden="true" /></a>
    : <span className={styles.closed}>{opensAt ? `Applications open ${istDate(opensAt)}` : "Not accepting applications right now"}</span>;

  return (
    <main className={styles.page} style={{ ...roleAccentStyle(content.accent), ...(accent ? { "--accent": accent } : {}) }} id="main-content" data-theme="light">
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
            {cover ? <Picture image={cover} alt={content.coverAlt || ""} sizes="(max-width: 860px) 92vw, 45vw" priority /> : content.art ? <RoleArt name={content.art} className={styles.heroArt} /> : null}
          </div>
        </section>

        <section className={styles.section} aria-label="Program details">
          <RoleCard content={content} program={role} duration={duration} showHeader={false} />
        </section>

        {content.description && (
          <section className={styles.section} aria-labelledby="role-about">
            <h2 id="role-about">About the role</h2>
            <div className={styles.prose}><Markdown remarkPlugins={[remarkGfm]} components={descriptionComponents} skipHtml>{content.description}</Markdown></div>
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

        {otherRoles.length > 0 && (
          <section className={styles.section} aria-labelledby="role-others">
            <h2 id="role-others">Explore other roles</h2>
            <ul className={styles.others}>
              {otherRoles.map((other) => (
                <li key={other.id} style={roleAccentStyle(other.content.accent)}>
                  <Link href={`/careers/intern/${other.id}`}>
                    <RoleArt name={other.content.art} className={styles.otherArt} />
                    <span className={styles.otherText}>
                      <strong>{other.content.name}</strong>
                      {other.content.subtitle && <small>{other.content.subtitle}</small>}
                    </span>
                    <ArrowRight size={17} aria-hidden="true" />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className={styles.band} aria-label="Apply">
          <div>
            <h2>{open ? `Ready to apply for ${content.name}?` : "Applications for this role are closed"}</h2>
            <p>{open ? "It takes a few minutes: your details, your resume and a schedule that suits you." : "See the other internship roles, or check back for the next intake."}</p>
            {showPolicyLinks && (
              <Link className={styles.policyLink} href={INTERNSHIP_POLICIES}>
                {draftingPolicies ? "Review draft internship policies" : "Review internship policies and terms"}
              </Link>
            )}
          </div>
          {open ? applyButton : <Link href="/careers/intern#internship-tracks" className={styles.apply}>See all roles <ArrowRight size={17} aria-hidden="true" /></Link>}
        </section>
      </div>
    </main>
  );
}
