import { BriefcaseBusiness, Camera, ChartLine, CodeXml, Cpu, Gem, Handshake, Lightbulb, Megaphone, Palette, Rocket, Search, Send, Star, TrendingUp } from "lucide-react";
import { ROLE_ILLUSTRATIONS } from "@/lib/intern/roles.mjs";
import ReferenceArt from "./ReferenceArt";
import styles from "./role-art.module.css";

/** The icon each emblem shows. Names the art sheet only has as tiny pictures are drawn as icons too. */
export const ROLE_EMBLEMS = {
  code: CodeXml, handshake: Handshake, megaphone: Megaphone, search: Search, chart: ChartLine, growth: TrendingUp, palette: Palette,
  camera: Camera, briefcase: BriefcaseBusiness, bulb: Lightbulb, rocket: Rocket, star: Star, chip: Cpu, plane: Send, diamond: Gem,
};

/**
 * A role's artwork: one of the two large 3D illustrations, or an icon on a glass tile tinted with
 * the role's colour (`--role-accent` on an ancestor). The caller's class sets the width; the
 * emblem is square and scales with it. `data-kind` lets a layout treat the two differently.
 */
export default function RoleArt({ name, className = "" }) {
  if (ROLE_ILLUSTRATIONS.includes(name)) return <ReferenceArt name={name} className={className} />;
  const Icon = ROLE_EMBLEMS[name];
  if (!Icon) return null;
  return (
    <span className={`${styles.emblem} ${className}`} data-kind="emblem" aria-hidden="true">
      <span className={styles.tile}><Icon strokeWidth={1.7} /></span>
    </span>
  );
}

/** Whether a role's artwork is an emblem (rather than a 3D illustration or nothing). */
export const isEmblem = (name) => Boolean(ROLE_EMBLEMS[name]) && !ROLE_ILLUSTRATIONS.includes(name);
