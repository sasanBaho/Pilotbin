/**
 * Shown for every reason a user cannot open a company: malformed link, not a member, removed,
 * or no such company. Deliberately identical for all of them and never echoes the URL value.
 */
export function NoAccessScreen() {
  return (
    <main>
      <h1>You don&apos;t have access to this page</h1>
      <p>
        The link may be wrong, or your account may not have access. If you need access, ask a
        manager to invite you.
      </p>
      <a href="/">Go to the home page</a>
    </main>
  );
}

export function LoadingScreen() {
  return (
    <main aria-busy="true">
      <p role="status">Loading…</p>
    </main>
  );
}

export function LoadErrorScreen() {
  return (
    <main>
      <h1>Something went wrong</h1>
      <p>We couldn&apos;t load this page. Check your connection and try again.</p>
      <button
        type="button"
        onClick={() => {
          window.location.reload();
        }}
      >
        Try again
      </button>
    </main>
  );
}
