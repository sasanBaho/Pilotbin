'use client';

import { Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';

import { Icon } from '../../../components/ui/icons';
import { HEADER_SLOT_ID } from '../../company/components/company-shell';

/** How long typing must pause before the list searches (D-079). */
export const SEARCH_DELAY_MS = 300;

/**
 * The item search, in the shell's header (D-078 mock-ups, D-126): one field, put into the shell's header
 * slot once it exists, inline otherwise. It reports a search after typing pauses.
 */
export function ItemSearch({
  value,
  onSearch,
}: {
  value: string;
  onSearch: (text: string) => void;
}) {
  const [text, setText] = useState(value);
  const [slot, setSlot] = useState<HTMLElement | null>(null);

  useEffect(() => {
    setSlot(document.getElementById(HEADER_SLOT_ID));
  }, []);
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
    <label className="flex min-h-12 w-full items-center gap-2.5 rounded-full border border-control-border bg-surface px-4 text-fg-muted focus-within:outline-3 focus-within:outline-offset-2 focus-within:outline-[var(--color-focus-outer)]">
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
  return slot === null ? field : createPortal(field, slot);
}
