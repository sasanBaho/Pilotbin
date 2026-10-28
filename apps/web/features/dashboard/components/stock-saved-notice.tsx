/**
 * The Update dialog's result on the dashboard (D-117): "Used 1 box. Now 3 box.", in a status
 * region that is always present, so it is announced; empty, it takes no room.
 */
export function StockSavedNotice({ text }: { text: string }) {
  return (
    <div role="status" aria-live="polite" className="empty:hidden">
      {text !== '' ? (
        <p className="rounded-control border-l-4 border-current bg-success-bg px-4 py-3 text-base text-success-fg">
          {text}
        </p>
      ) : null}
    </div>
  );
}
