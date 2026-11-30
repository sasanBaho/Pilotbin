'use client';

import { Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { Icon } from '../../../components/ui/icons';

/** How long typing must pause before the list searches (D-079). */
export const SEARCH_DELAY_MS = 300;

/**
 * The item search, first in the list's toolbar (D-132; in the shell's header before): one field.
 * It reports a search after typing pauses. No focus ring (owner, 2026-11-23, an exception to
 * D-114's ring on every field): focused, the pill turns white with a darker edge instead.
 */
export function ItemSearch({
  value,
  onSearch,
}: {
  value: string;
  onSearch: (text: string) => void;
}) {
  const [text, setText] = useState(value);
  // What this field last reported. The address catches up to it a moment later, while the user
  // may still be typing, so that echo must not reset the field (it dropped the letters typed
  // since). Any other change (Back, a cleared filter) is taken as the new text.
  const sent = useRef(value);
  useEffect(() => {
    if (value === sent.current) return;
    sent.current = value;
    setText(value);
  }, [value]);
  useEffect(() => {
    if (text === value) return;
    const timer = setTimeout(() => {
      sent.current = text;
      onSearch(text);
    }, SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [text, value, onSearch]);

  const field = (
    // Focused (owner, 2026-11-23): no ring around the field or the box inside it; the field turns
    // white with a thin darker edge, so focus still shows without the heavy outline.
    <label className="flex min-h-12 w-full items-center gap-2.5 rounded-full border border-control-border bg-surface px-4 text-fg-muted transition-colors focus-within:border-fg-muted motion-reduce:transition-none lg:min-h-11 lg:border-transparent lg:bg-surface-sunken lg:focus-within:border-fg-muted lg:focus-within:bg-surface">
      <Icon icon={Search} />
      <span className="sr-only">Search items by name or SKU</span>
      <input
        type="search"
        value={text}
        maxLength={200}
        placeholder="Search name or SKU"
        autoComplete="off"
        onChange={(event) => {
          setText(event.target.value);
        }}
        className="min-w-0 flex-1 bg-transparent text-base text-fg shadow-none! outline-none! placeholder:text-fg-muted"
      />
    </label>
  );
  return field;
}
