/** Form-level message, announced by screen readers when it appears. */
export function FormAlert({ tone, children }: { tone: 'error' | 'success'; children: string }) {
  const styles =
    tone === 'error'
      ? 'border-red-700 bg-red-50 text-red-900'
      : 'border-green-700 bg-green-50 text-green-900';
  return (
    <p
      role={tone === 'error' ? 'alert' : 'status'}
      className={`rounded-md border p-3 text-sm ${styles}`}
    >
      {children}
    </p>
  );
}
