/**
 * The HTTP functions src/index.ts exports besides the callables, the scheduled jobs and the task
 * functions (D-178). Each is **public**: a provider calls it without a Firebase token or App
 * Check, so it proves itself another way (Stripe: the signature on the raw body). Settings are
 * fixed here so a test can pin them.
 */
export const HTTP_FUNCTIONS = {
  stripeWebhook: {
    invoker: 'public',
    maxInstances: 10,
    concurrency: 20,
    timeoutSeconds: 60,
    memory: '256MiB',
  },
  /** D-180: Resend's bounces and complaints; the Svix signature on the raw body. */
  resendWebhook: {
    invoker: 'public',
    maxInstances: 5,
    concurrency: 20,
    timeoutSeconds: 60,
    memory: '256MiB',
  },
  /** D-180 §12: Twilio's incoming texts (STOP, START, HELP); its signature on the form body. */
  twilioInbound: {
    invoker: 'public',
    maxInstances: 5,
    concurrency: 20,
    timeoutSeconds: 30,
    memory: '256MiB',
  },
} as const;
