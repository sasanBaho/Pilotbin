import type { ImportJobDoc } from '@pilotbin/shared';

import { importStatusLabel, type ImportPillTone } from '../import-steps';

const TONES: Record<ImportPillTone, { pill: string; dot: string }> = {
  plain: { pill: 'bg-tint text-tint-fg', dot: 'bg-fg-muted' },
  progress: { pill: 'bg-attention-tint text-attention-tint-fg', dot: 'bg-attention' },
  attention: { pill: 'bg-low-bg text-low-fg', dot: 'bg-low-border' },
  done: { pill: 'bg-success-bg text-success-fg', dot: 'bg-success-fg' },
};

/** An import's status on Past imports (D-159 §3): a dot and the words, never colour alone. */
export function ImportPill({ job }: { job: ImportJobDoc }) {
  const { text, tone } = importStatusLabel(job);
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-extrabold whitespace-nowrap ${TONES[tone].pill}`}
    >
      <span aria-hidden="true" className={`size-2 flex-none rounded-full ${TONES[tone].dot}`} />
      {text}
    </span>
  );
}
