import type { ModelUsage } from "./model-adapter";

/**
 * Prices in US dollars per million tokens, used to keep the assistant inside its monthly budget.
 * The Claude Console's own spend limit is the hard backstop; this keeps the portal from reaching it.
 * An unknown model is priced like the most expensive one, so a mistake can only stop the assistant
 * early, never overspend.
 */
type Price = { input: number; output: number; cacheRead: number; cacheWrite: number };
export const PRICES: Record<string, Price> = {
  "claude-haiku-5-5": { input: 0.10, output: 0.50, cacheRead: 0.01, cacheWrite: 0.125 },
  "claude-sonnet-5-6": { input: 2, output: 10, cacheRead: 0.10, cacheWrite: 2.5 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.20, cacheWrite: 5 },
};
const FALLBACK: Price = PRICES["claude-opus-5-5"]!;

/** Cost in micro-dollars (millionths of a dollar), so totals stay whole numbers. */
export function costMicros(model: string, usage: ModelUsage) {
  const price = PRICES[model] ?? Object.entries(PRICES).find(([name]) => model.startsWith(name))?.[1] ?? FALLBACK;
  return Math.ceil(usage.inputTokens * price.input + usage.outputTokens * price.output + usage.cacheReadTokens * price.cacheRead + usage.cacheWriteTokens * price.cacheWrite);
}

export const dollars = (micros: number) => Math.round(micros) / 1_000_000;

/** The budget month in IST, e.g. "2026-12". */
export const monthKey = (at: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit" }).format(at);

/** The IST day, e.g. "2026-12-10". */
export const dayKey = (at: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(at);

/** Midnight IST at the start of the day containing `at`. */
export function istDayStart(at: Date) {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
  return new Date(`${day}T00:00:00+05:30`);
}
