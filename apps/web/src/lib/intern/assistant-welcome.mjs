// Cards only fill the composer. The server's starter questions are separate, one-tap prompts.
const card = (art, title, prompt) => ({ art, title, prompt });
const documents = card("folder", "Find my documents", "Which documents are available to me, and where can I find them in the portal?");
const message = card("messages", "Draft a message to the team", "Help me draft a message to the Olentra team.");

const capabilities = {
  candidate: [
    card("checklist", "Review my application", "Summarize my application and highlight anything that still needs my attention."),
    card("calendar", "Prepare for my interview", "How can I prepare for an interview for the role I applied for?"),
    message,
  ],
  offer_sent: [
    card("certificate", "Review my offer", "Summarize my offer, including the role, dates and decision deadline."),
    card("book", "Understand the terms", "Explain the terms of my offer in plain language. What should I check before deciding?"),
    card("messages", "Ask about my offer", "Help me draft a question for the Olentra team about my offer."),
  ],
  offer_accepted: [
    card("checklist", "Get ready for onboarding", "Make me a checklist of the onboarding steps I need to complete."),
    card("folder", "Check which documents I need", "Which documents do I need to gather for onboarding?"),
    card("calendar", "Plan my first day", "What should I know about joining, and how can I prepare for my first day?"),
  ],
  onboarding: [
    card("checklist", "Find missing requirements", "Which onboarding requirements do I still need to complete?"),
    card("folder", "Learn how to submit documents", "Where and how should I submit my onboarding documents?"),
    card("calendar", "Review my onboarding progress", "Summarize what I have completed and what is still under review for onboarding."),
  ],
  active: [
    card("checklist", "Break down my next task", "Break down my next project task into manageable steps and highlight the deadline."),
    card("calendar", "Review my attendance", "Summarize my recent attendance and flag any meetings I missed."),
    card("book", "Find a handbook policy", "What policies does my handbook cover, and where can I find them?"),
  ],
  completed: [
    card("certificate", "Check my certificate", "Is my internship certificate available, and how can I get it?"),
    card("folder", "Review my project history", "Summarize the projects I worked on during my internship."),
    card("messages", "Prepare my feedback", "Help me organize my thoughts into feedback about my internship."),
  ],
  // Staff, in the dashboard (docs/staff-assistant.md).
  staff: [
    card("checklist", "Review an applicant", "Summarize the application of [name] and what is still open."),
    card("calendar", "Check an intern’s progress", "How is [name] doing? Include their tasks, hand-ins, attendance and any warnings."),
    card("messages", "Draft a message", "Draft a short message to [name] about "),
  ],
  inactive: [
    card("checklist", "Review my internship status", "Explain my current internship status and what I can do next."),
    documents,
    message,
  ],
};

const general = [
  card("checklist", "Review my updates", "Summarize my latest portal notifications and anything that needs my attention."),
  documents,
  message,
];

/** Use the portal's journey stage, never infer an active internship from the account role. */
export function welcomeCards(suggestionStage) {
  return Object.hasOwn(capabilities, suggestionStage) ? capabilities[suggestionStage] : general;
}

export function suggestionQuestions(questions) {
  if (!Array.isArray(questions)) return [];
  return [...new Set(questions.filter(text => typeof text === "string" && text.trim()))];
}
