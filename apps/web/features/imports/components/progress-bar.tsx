/**
 * A progress bar in the app's colours (D-159): tangerine on the border grey, as the step line's.
 * A native <progress> takes the browser's own colour in some themes (green in dark), so this is a
 * div with the progressbar role, its value and its name.
 */
export function ProgressBar({ percent, label }: { percent: number; label: string }) {
  const value = Math.max(0, Math.min(100, Math.round(percent)));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
      className="h-2 w-full overflow-hidden rounded-full bg-border"
    >
      <div className="h-full rounded-full bg-attention" style={{ width: `${String(value)}%` }} />
    </div>
  );
}
