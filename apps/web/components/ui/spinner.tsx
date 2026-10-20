/** Decorative spinner; the busy state is announced by the surrounding text, not by this. */
export function Spinner() {
  return (
    <span
      aria-hidden="true"
      className="size-[18px] flex-none animate-spin rounded-full border-2 border-current border-r-transparent"
    />
  );
}
