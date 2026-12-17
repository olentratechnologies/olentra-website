import { ArrowUpLeft } from "lucide-react";
import { suggestionQuestions, welcomeCards } from "@/lib/intern/assistant-welcome.mjs";
import WelcomeArt from "./WelcomeArt";
import styles from "./welcome.module.css";

export function SuggestionChips({ questions, onAsk, disabled, label = "Suggested follow-up questions", heading }) {
  const prompts = suggestionQuestions(questions);
  if (!prompts.length) return null;
  const chips = (
    <div className={styles.chips} role="group" aria-label={label}>
      {prompts.map(text => (
        <button key={text} type="button" disabled={disabled} onClick={() => onAsk(text)} aria-description="Sends this question now.">
          <bdi>{text}</bdi>
        </button>
      ))}
    </div>
  );
  if (!heading) return chips;
  return (
    <div className={styles.section}>
      <h3>{heading}</h3>
      {chips}
    </div>
  );
}

export default function AssistantWelcome({ info, onDraft, onAsk, blocked, canAsk, children }) {
  const name = info.firstName?.trim();
  return (
    <div className={styles.welcome}>
      <div className={styles.intro}>
        <h2>{name && name !== "there" ? <>Hello, <bdi>{name}</bdi>!</> : "Hello!"}</h2>
        <p>How can I help you today?</p>
      </div>
      {children}
      <div className={styles.section}>
        <h3>Things I can help you with</h3>
        <div className={styles.cards}>
          {welcomeCards(info.suggestionStage).map(({ art, title, prompt }) => (
            <button
              key={title}
              type="button"
              disabled={blocked}
              onClick={() => onDraft(prompt)}
              aria-description="Adds a draft question you can edit before sending."
            >
              <WelcomeArt name={art} className={styles.art} />
              <span>{title}</span>
              <ArrowUpLeft size={17} strokeWidth={1.9} aria-hidden="true" className={styles.arrow} />
            </button>
          ))}
        </div>
      </div>
      <SuggestionChips questions={info.suggestions} onAsk={onAsk} disabled={blocked || !canAsk} heading="Try asking" label="Suggested questions" />
    </div>
  );
}
