import { useId } from "react";

// Small illustrations for the welcome rows. The title next to each drawing carries its meaning.
function Checklist({ ink }) {
  return (
    <>
      <g transform="rotate(-7 21 24)">
        <rect x="6" y="7" width="30" height="37" rx="4" fill="#2353b0" />
        <rect x="6" y="5" width="30" height="37" rx="4" fill={ink} />
        <rect x="9" y="8.5" width="24" height="30" rx="2" fill="#f4fbff" />
        <rect x="14" y="4" width="14" height="7" rx="2" fill="#163d94" />
        <path d="M18 5a3 3 0 0 1 6 0h2v3H16V5Z" fill="#bddeff" />
        <path d="M20 16h9m-9 7h8m-8 7h5" stroke="#829fcf" strokeWidth="2.2" />
        <path d="m12.5 16 1.5 1.5 3-3.5m-4.5 9 1.5 1.5 3-3.5" stroke="#0c80ab" strokeWidth="2" />
        <rect x="12.5" y="28" width="4" height="4" rx="1" stroke="#82a8ec" strokeWidth="1.6" />
      </g>
      <g transform="rotate(32 35 26)">
        <rect x="31" y="10" width="8" height="26" rx="2" fill="#ea7729" />
        <path d="M31 15h5v20h-5Z" fill="#ffcb49" />
        <path d="M31 14h8v3h-8Z" fill="#fff2bf" />
        <path d="M31 35h8l-4 8Z" fill="#ffe0b2" />
        <path d="M33 39h4l-2 4Z" fill="#243f72" />
      </g>
    </>
  );
}

function Calendar({ ink }) {
  return (
    <>
      <g transform="rotate(5 21 23)">
        <rect x="4" y="9" width="36" height="31" rx="5" fill="#0c787d" />
        <rect x="4" y="7" width="36" height="31" rx="5" fill="#e0fcfa" stroke="#5acbbf" />
        <path d="M4 17v-5a5 5 0 0 1 5-5h26a5 5 0 0 1 5 5v5Z" fill={ink} />
        <path d="M13 5v6m18-6v6" stroke="#22566c" strokeWidth="3.8" />
        <path d="M12.5 4.5v5m18-5v5" stroke="#a9dfef" strokeWidth="1.6" />
        <path d="M11 23h2m6 0h2m6 0h2m-18 7h2m6 0h2" stroke="#82cfc8" strokeWidth="4" />
        <path d="m17 22 2 2 4-4" stroke="#00816f" strokeWidth="2.2" />
      </g>
      <circle cx="34" cy="34" r="11.5" fill="#11546b" />
      <circle cx="34" cy="33" r="11" fill={ink} />
      <circle cx="34" cy="33" r="8.5" fill="white" />
      <path d="M34 27v6l4 2" stroke="#13607b" strokeWidth="2.2" />
    </>
  );
}

function Book({ ink }) {
  return (
    <>
      <g transform="rotate(-9 22 24)">
        <rect x="7" y="5" width="29" height="37" rx="4" fill="#b9491c" />
        <path d="M11 34h24v6H11a3 3 0 0 1 0-6Z" fill="#fff4de" />
        <path d="M13 37h21" stroke="#fbc574" strokeWidth="1.5" />
        <path d="M7 37V9a5 5 0 0 1 5-5h22a2 2 0 0 1 2 2v28H12q-3 0-5 3Z" fill={ink} />
        <path d="M11 5v28" stroke="#ffe1a8" strokeWidth="1.7" />
        <path d="M17 12h13m-13 5h8" stroke="#fff8de" strokeWidth="2.3" />
        <path d="M15 36h6v9l-3-2-3 2Z" fill="#e84845" />
      </g>
      <path d="m37 35 6 7" stroke="#194298" strokeWidth="5.5" />
      <path d="m37 34 6 7" stroke="#518af2" strokeWidth="2.8" />
      <circle cx="31" cy="29" r="9" fill="#caf1ff" stroke="#2653af" strokeWidth="3.2" />
      <path d="M26 29q0-4 5-5" stroke="white" strokeWidth="2.6" />
    </>
  );
}

function Folder({ ink }) {
  return (
    <g transform="rotate(-6 24 24)">
      <path d="M4 12q0-4 4-4h9l5 5h16q4 0 4 4v21H4Z" fill="#6936cb" />
      <rect x="11" y="6" width="26" height="26" rx="3" fill="#d8ceff" transform="rotate(17 24 19)" />
      <rect x="9" y="11" width="29" height="24" rx="3" fill="#faf8ff" />
      <path d="M14 16h14m-14 5h19" stroke="#c0b4ee" strokeWidth="2.5" />
      <path d="M4 20h15l4-4h18q4 0 4 4l-2 17q0 4-4 4H9q-4 0-4-4Z" fill="#6438ad" />
      <path d="M4 20h15l4-4h18q4 0 4 4l-2 15q0 4-4 4H9q-4 0-4-4Z" fill={ink} />
      <path d="M11 33h8" stroke="white" strokeWidth="2.5" />
    </g>
  );
}

function Messages({ ink }) {
  return (
    <>
      <path d="M25 16h9a11 11 0 0 1 6 20l2 7-10-5h-7a11 11 0 0 1 0-22Z" fill="#2861d2" />
      <path d="M24 16h9a10 10 0 0 1 6 18l2 6-9-4h-8a10 10 0 0 1 0-20Z" fill="#79baff" />
      <path d="M15 5h9a13 13 0 0 1 0 26h-6L7 37l1-8A13 13 0 0 1 15 5Z" fill="#0b717e" />
      <path d="M15 5h9a12 12 0 0 1 0 24h-7L7 34l2-7A12 12 0 0 1 15 5Z" fill={ink} />
      <path d="M12 17h.1m7 0h.1m7 0h.1" stroke="white" strokeWidth="4.4" />
    </>
  );
}

function Certificate({ ink }) {
  return (
    <g transform="rotate(-6 24 24)">
      <rect x="4" y="9" width="40" height="30" rx="3" fill="#ba6e1e" />
      <rect x="4" y="7" width="40" height="30" rx="3" fill={ink} />
      <rect x="7" y="10" width="34" height="24" rx="1" fill="#fff9ed" />
      <path d="M17 16h14" stroke="#876428" strokeWidth="2.8" />
      <path d="M12 22h17m-17 5h9" stroke="#c6b389" strokeWidth="2.2" />
      <path d="M29 31h10l2 13-7-4-7 4Z" fill="#345de4" />
      <circle cx="34" cy="29" r="8.5" fill={ink} stroke="#e99130" strokeWidth="1.5" />
      <path d="m34 23.5 1.6 3.5 4 .5-3 2.7.8 3.8-3.4-2-3.4 2 .8-3.8-3-2.7 4-.5Z" fill="white" />
    </g>
  );
}

const drawings = {
  checklist: [Checklist, "#8fcbff", "#225de5"],
  calendar: [Calendar, "#4ce2c5", "#018081"],
  book: [Book, "#ffd469", "#e95c20"],
  folder: [Folder, "#c5afff", "#804ee9"],
  messages: [Messages, "#44d5cb", "#05758f"],
  certificate: [Certificate, "#ffdc75", "#eb8822"],
};

export default function WelcomeArt({ name, className }) {
  const id = useId();
  const [Drawing, light, dark] = drawings[name];
  return (
    <svg className={className} width="44" height="44" viewBox="0 0 48 48" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={id} x1="0%" y1="0%" x2="65%" y2="100%">
          <stop stopColor={light} />
          <stop offset="1" stopColor={dark} />
        </linearGradient>
      </defs>
      <Drawing ink={`url(#${id})`} />
    </svg>
  );
}
