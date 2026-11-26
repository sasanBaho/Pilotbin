/**
 * The person's analytics choice (D-209): Keep on or Turn off, kept in this browser's storage
 * (none stored: on), and the account menu's request to show it. Nothing here talks to Google.
 */
export type AnalyticsChoice = 'granted' | 'denied';

export const CONSENT_KEY = 'pilotbin.analytics';

type Listener = () => void;
const listeners = new Set<Listener>();
let asking = false;

export function readChoice(): AnalyticsChoice | undefined {
  try {
    const value = window.localStorage.getItem(CONSENT_KEY);
    return value === 'granted' || value === 'denied' ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Saves the answer (or, with storage blocked, keeps it for this page) and closes the question. */
export function saveChoice(choice: AnalyticsChoice): void {
  try {
    window.localStorage.setItem(CONSENT_KEY, choice);
  } catch {
    memory = choice;
  }
  asking = false;
  emit();
}

let memory: AnalyticsChoice | undefined;

/** The answer in force: the stored one, else one given on this page with storage blocked. */
export function currentChoice(): AnalyticsChoice | undefined {
  return readChoice() ?? memory;
}

/** The account menu's "Analytics": shows the question again. */
export function askAgain(): void {
  asking = true;
  emit();
}

/** Whether the choice shows: only when the account menu asks (no question by default). */
export function questionOpen(): boolean {
  return asking;
}

export function subscribeConsent(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emit() {
  for (const listener of listeners) listener();
}

/** Tests only. */
export function resetConsentForTests(): void {
  asking = false;
  memory = undefined;
  listeners.clear();
}
