import { SECTIONS, type Section } from '../../../components/ui/icons';

/**
 * The navigation (D-127): quiet grey icons on the white chrome; the current page's icon sits in a
 * tangerine pill. It never shows by colour alone: its label is bold, an edge bar marks it (above
 * on phones, at the left from 1024 px), and it carries aria-current.
 */
export const entryClass = (current: boolean) =>
  `relative flex min-h-14 flex-col items-center justify-center gap-1 rounded-card px-1 text-xs lg:min-h-12 lg:flex-row lg:justify-start lg:gap-3 lg:rounded-full lg:px-2 lg:text-[15px] ${
    current
      ? 'font-extrabold text-on-chrome lg:bg-surface-sunken'
      : 'font-semibold text-on-chrome-muted hover:bg-surface-sunken hover:text-on-chrome'
  }`;

/** The current entry's edge bar, in tangerine. */
export function EdgeBar({ section }: { section: Section }) {
  return (
    <span
      aria-hidden="true"
      data-edge-bar=""
      className={`absolute inset-x-5 -top-2 h-1 rounded-b-full lg:inset-x-auto lg:inset-y-3 lg:-left-3.5 lg:h-auto lg:w-1 lg:rounded-r-full lg:rounded-b-none ${SECTIONS[section].bar}`}
    />
  );
}
