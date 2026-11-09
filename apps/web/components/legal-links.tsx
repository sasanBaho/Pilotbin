import { PRIVACY_URL, TERMS_URL } from '@pilotbin/shared';
import type { ReactNode } from 'react';

const linkClass = 'text-link underline underline-offset-2';

/** A link to a page of www.pilotbin.com, in a new tab so the form or screen behind keeps its state. */
function SiteLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a className={linkClass} href={href} target="_blank" rel="noopener noreferrer">
      {children}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
}

export function TermsLink({ children = 'Terms' }: { children?: ReactNode }) {
  return <SiteLink href={TERMS_URL}>{children}</SiteLink>;
}

export function PrivacyLink({ children = 'Privacy Policy' }: { children?: ReactNode }) {
  return <SiteLink href={PRIVACY_URL}>{children}</SiteLink>;
}

/** The Terms and Privacy links under every app screen (D-171). */
export function LegalFooter() {
  return (
    <footer className="flex min-h-11 flex-wrap items-center justify-center gap-x-4 px-4 py-3 text-sm text-fg-muted">
      <TermsLink />
      <PrivacyLink />
    </footer>
  );
}
