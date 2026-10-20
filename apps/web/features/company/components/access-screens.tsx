import { PageFrame } from '../../../components/ui/page-frame';
import { Spinner } from '../../../components/ui/spinner';

/**
 * Shown for every reason a user cannot open a company: malformed link, not a member, removed,
 * or no such company. Deliberately identical for all of them and never echoes the URL value.
 */
export function NoAccessScreen() {
  return (
    <PageFrame title="You don't have access to this page">
      <p className="text-fg">
        The link may be wrong, or your account may not have access. If you need access, ask a
        manager to invite you.
      </p>
      <a
        className="inline-flex min-h-11 items-center self-start text-link underline underline-offset-2"
        href="/"
      >
        Go to the home page
      </a>
    </PageFrame>
  );
}

export function LoadingScreen({ label = 'Loading…' }: { label?: string }) {
  return (
    <main aria-busy="true" className="flex min-h-screen items-center justify-center px-4">
      <p role="status" className="flex items-center gap-2 text-fg-muted">
        <Spinner />
        {label}
      </p>
    </main>
  );
}

export function LoadErrorScreen() {
  return (
    <PageFrame title="Something went wrong">
      <p className="text-fg">
        We couldn&apos;t load this page. Check your connection and try again.
      </p>
      <button
        type="button"
        className="inline-flex min-h-12 w-full items-center justify-center rounded-control bg-primary px-4 py-3 font-semibold text-on-primary hover:bg-primary-hover"
        onClick={() => {
          window.location.reload();
        }}
      >
        Try again
      </button>
    </PageFrame>
  );
}
