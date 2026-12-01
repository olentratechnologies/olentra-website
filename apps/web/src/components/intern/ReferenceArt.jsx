import styles from "./intern.module.css";

export const ART_SOURCE = "/images/intern/reference-art.png";

// Source coordinates retain the supplied artwork without baking UI into an image.
export const artwork = {
  hero: [595, 60, 570, 310],
  book: [391, 488, 197, 176],
  trophy: [946, 488, 182, 176],
  users: [108, 830, 39, 38],
  rocket: [238, 830, 39, 38],
  star: [367, 830, 39, 38],
  benefitRocket: [99, 1054, 38, 39],
  benefitUsers: [215, 1054, 38, 39],
  chip: [329, 1054, 38, 39],
  growth: [448, 1054, 39, 39],
  bulb: [885, 817, 56, 60],
  plane: [579, 1003, 39, 37],
  diamond: [65, 986, 27, 27],
  bars: [65, 755, 27, 29],
};

/** One illustration cut from the careers page sprite sheet. */
export default function ReferenceArt({ name, className = "" }) {
  if (!artwork[name]) return null;
  return (
    <svg
      viewBox={artwork[name].join(" ")}
      className={`${styles.referenceArt} ${className}`}
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
      focusable="false"
    >
      <image href={ART_SOURCE} width="1199" height="1312" />
      {name === "hero" && (
        <g transform="rotate(-10 817 185)">
          {/* Cover the reference mark to keep the laptop unbranded. */}
          <rect x="807" y="174" width="21" height="23" rx="6" fill="#30369d" />
        </g>
      )}
    </svg>
  );
}
