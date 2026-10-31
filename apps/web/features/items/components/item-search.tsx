'use client';

import { Search } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Icon } from '../../../components/ui/icons';

/** How long typing must pause before the list searches (D-079). */
export const SEARCH_DELAY_MS = 300;

/**
 * The item search, first in the list's toolbar (D-132; in the shell's header before): one field.
 * It reports a search after typing pauses.
 */
export function ItemSearch({
  value,
  onSearch,
}: {
  value: string;
  onSearch: (text: string) => void;
}) {
  const [text, setText] = useState(value);
  useEffect(() => {
    setText(value);
  }, [value]);
  useEffect(() => {
    if (text === value) return;
    const timer = setTimeout(() => {
      onSearch(text);
    }, SEARCH_DELAY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [text, value, onSearch]);

  const field = (
    <label className="flex min-h-12 w-full items-center gap-2.5 rounded-full border border-control-border bg-surface px-4 lg:min-h-11 lg:border-transparent lg:bg-surface-sunken text-fg-muted focus-within:outline-3 focus-within:outline-offset-2 focus-within:outline-[var(--color-focus-outer)]">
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
        className="min-w-0 flex-1 bg-transparent text-base text-fg outline-none placeholder:text-fg-muted"
      />
    </label>
  );
  return field;
}
