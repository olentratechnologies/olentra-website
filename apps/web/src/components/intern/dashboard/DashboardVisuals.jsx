"use client";

import { useId } from "react";

function useSvgId(prefix) {
  return `${prefix}-${useId().replace(/:/g, "")}`;
}

export function PlanetArtwork({ className, variant = "default" }) {
  const id = useSvgId("planet");
  return (
    <svg
      className={className}
      viewBox="0 0 240 160"
      fill="none"
      aria-hidden="true"
      style={{ overflow: "visible" }}
    >
      <defs>
        <radialGradient id={`${id}-body`} cx="28%" cy="18%" r="88%">
          <stop stopColor="#8af3ff" />
          <stop offset=".2" stopColor="#2f99ed" />
          <stop offset=".44" stopColor="#3044ca" />
          <stop offset=".7" stopColor="#151d6c" />
          <stop offset="1" stopColor="#071c49" />
        </radialGradient>
        <linearGradient
          id={`${id}-ring`}
          x1="24"
          y1="104"
          x2="215"
          y2="51"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#bc51ff" />
          <stop offset=".3" stopColor="#897dff" />
          <stop offset=".68" stopColor="#39bfff" />
          <stop offset="1" stopColor="#a4f0ff" />
        </linearGradient>
        <linearGradient
          id={`${id}-shine`}
          x1="90"
          y1="32"
          x2="133"
          y2="116"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#baf6ff" stopOpacity=".8" />
          <stop offset=".4" stopColor="#3f8cff" stopOpacity="0" />
          <stop offset="1" stopColor="#3ba6ff" stopOpacity=".8" />
        </linearGradient>
        <radialGradient id={`${id}-aura`}>
          <stop stopColor="#297dff" stopOpacity=".34" />
          <stop offset="1" stopColor="#267bff" stopOpacity="0" />
        </radialGradient>
        <filter id={`${id}-glow`} x="-80%" y="-80%" width="260%" height="260%">
          <feGaussianBlur stdDeviation="4" />
        </filter>
        <clipPath id={`${id}-front`}>
          <path d="M 0 98 L 240 25 L 240 160 L 0 160 Z" />
        </clipPath>
      </defs>
      <ellipse cx="121" cy="91" rx="115" ry="66" fill={`url(#${id}-aura)`} />
      <g transform="rotate(-22 120 82)">
        <ellipse
          cx="120"
          cy="82"
          rx="105"
          ry="23"
          stroke={`url(#${id}-ring)`}
          strokeWidth="5"
          opacity=".7"
          filter={`url(#${id}-glow)`}
        />
        <ellipse
          cx="120"
          cy="82"
          rx="103"
          ry="22"
          stroke={`url(#${id}-ring)`}
          strokeWidth="4"
          opacity=".7"
        />
        <ellipse
          cx="120"
          cy="82"
          rx="94"
          ry="17"
          stroke="#88c9ff"
          strokeWidth=".7"
          opacity=".5"
        />
        <ellipse
          cx="120"
          cy="82"
          rx="77"
          ry="40"
          stroke="#689bff"
          strokeWidth=".7"
          opacity=".38"
          transform="rotate(43 120 82)"
        />
      </g>
      <circle
        cx="120"
        cy="79"
        r="45"
        fill={`url(#${id}-body)`}
        stroke="#76c4ff"
        strokeOpacity=".65"
        strokeWidth=".7"
      />
      <path
        d="M 89 47 C 101 29 125 30 139 39"
        stroke="#aff2ff"
        strokeWidth="1.5"
        strokeLinecap="round"
        opacity=".8"
      />
      <circle cx="120" cy="79" r="44" fill={`url(#${id}-shine)`} />
      <path
        d="M 152 49 C 168 78 156 105 136 117"
        stroke="#1597fa"
        strokeOpacity=".5"
        strokeWidth="2"
      />
      <g clipPath={`url(#${id}-front)`}>
        <g transform="rotate(-22 120 82)">
          <ellipse
            cx="120"
            cy="82"
            rx="103"
            ry="22"
            stroke={`url(#${id}-ring)`}
            strokeWidth="6"
            opacity=".4"
            filter={`url(#${id}-glow)`}
          />
          <ellipse
            cx="120"
            cy="82"
            rx="103"
            ry="22"
            stroke={`url(#${id}-ring)`}
            strokeWidth="4"
          />
          <ellipse
            cx="120"
            cy="82"
            rx="98"
            ry="19"
            stroke="#d8c8ff"
            strokeWidth=".7"
            opacity=".8"
          />
          <ellipse
            cx="120"
            cy="82"
            rx="91"
            ry="16"
            stroke="#2f63fe"
            strokeWidth="1.3"
            opacity=".6"
          />
        </g>
      </g>
      <path
        d="M 159 29 V 39 M 154 34 H 164"
        stroke="#d0f4ff"
        strokeWidth="1"
        opacity={variant === "small" ? ".5" : ".8"}
      />
      <circle
        cx="159"
        cy="34"
        r="3"
        fill="#b0f6ff"
        opacity=".8"
        filter={`url(#${id}-glow)`}
      />
      <circle cx="56" cy="117" r="1.2" fill="#cda6ff" />
      <circle cx="182" cy="89" r="1" fill="#9ad5ff" />
    </svg>
  );
}
