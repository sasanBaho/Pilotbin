'use client';

import { CONFIRM_AUDIENCE_MAX, type MemberDoc } from '@pilotbin/shared';
import { useId, useState } from 'react';

import type { MembersState } from '../../members/queries/use-members';
import { CONFIRM_MESSAGES } from '../confirm-messages';

export type AudienceMode = 'everyone' | 'people';

const ROLE_LABELS: Record<MemberDoc['role'], string> = {
  manager: 'Manager',
  employee: 'Employee',
};

/** Everyone whose name or email holds the search, ignoring case (D-111). */
export function matchingMembers(active: readonly MemberDoc[], search: string): MemberDoc[] {
  const needle = search.trim().toLowerCase();
  if (needle === '') return [...active];
  return active.filter(
    (m) => m.displayName.toLowerCase().includes(needle) || m.email.toLowerCase().includes(needle),
  );
}

/**
 * "Send to" in the stock count request sheet (D-111): Everyone, or Choose people. Choose people has a
 * search (name or email) and a checklist of the active members, of any role, each with their
 * role and email; nobody is ticked to begin with. At 20 the other boxes turn off and say why. A
 * remembered audience (this device, the last send) is offered as "Same people as last time (N)",
 * counting only those still active; it ticks them in one tap. Radios move with the arrow keys
 * and boxes tick with Space (native controls); the list is labelled "People to ask". The "N
 * selected" counter, the 20 limit's words (`limitId`) and the nobody-ticked refusal live in the
 * sheet's footer, so they stay in view while the list scrolls.
 */
export function AudiencePicker({
  mode,
  onMode,
  members,
  selected,
  onSelected,
  remembered,
  invalid,
  limitId,
}: {
  mode: AudienceMode;
  onMode: (mode: AudienceMode) => void;
  members: MembersState;
  selected: readonly string[];
  onSelected: (uids: string[]) => void;
  /** The last people sent to that are still active members, in the order they were chosen. */
  remembered: readonly string[];
  /** Nobody ticked on Send: the list is outlined (the words are in the footer). */
  invalid: boolean;
  /** The footer's "You can choose up to 20 people.", describing each box turned off. */
  limitId: string;
}) {
  const id = useId();
  const [search, setSearch] = useState('');
  const full = selected.length >= CONFIRM_AUDIENCE_MAX;

  function toggle(uid: string, on: boolean) {
    if (on) {
      if (!selected.includes(uid) && !full) onSelected([...selected, uid]);
    } else {
      onSelected(selected.filter((s) => s !== uid));
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <fieldset className="flex flex-col gap-1">
        <legend className="mb-1 text-sm font-semibold text-fg">Send to</legend>
        {(['everyone', 'people'] as const).map((value) => (
          <label
            key={value}
            className="flex min-h-11 cursor-pointer items-center gap-3 rounded-control px-1 text-fg"
          >
            <input
              type="radio"
              name={`${id}-mode`}
              value={value}
              checked={mode === value}
              onChange={() => {
                onMode(value);
              }}
              className="size-5 accent-primary"
            />
            {value === 'everyone' ? 'Everyone' : 'Choose people'}
          </label>
        ))}
      </fieldset>

      {mode === 'people' ? (
        <div className="flex flex-col gap-2">
          <label htmlFor={`${id}-search`} className="text-sm font-semibold text-fg">
            Find people
          </label>
          <input
            id={`${id}-search`}
            type="search"
            autoComplete="off"
            placeholder="Name or email"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
            }}
            className="min-h-12 w-full min-w-0 rounded-control border border-control-border bg-surface p-3 text-base text-fg"
          />
          {remembered.length > 0 ? (
            <button
              type="button"
              onClick={() => {
                onSelected(remembered.slice(0, CONFIRM_AUDIENCE_MAX));
              }}
              className="inline-flex min-h-11 items-center self-start rounded-control px-1 font-semibold text-link underline underline-offset-2 hover:bg-surface-sunken"
            >
              {`Same people as last time (${String(remembered.length)})`}
            </button>
          ) : null}
          <PeopleList
            limitId={limitId}
            members={members}
            search={search}
            selected={selected}
            full={full}
            invalid={invalid}
            onToggle={toggle}
          />
        </div>
      ) : null}
    </div>
  );
}

function PeopleList({
  limitId,
  members,
  search,
  selected,
  full,
  invalid,
  onToggle,
}: {
  limitId: string;
  members: MembersState;
  search: string;
  selected: readonly string[];
  full: boolean;
  invalid: boolean;
  onToggle: (uid: string, on: boolean) => void;
}) {
  if (members.state === 'loading') return <p className="text-fg-muted">Loading people…</p>;
  if (members.state === 'error') {
    return <p className="text-danger-fg">{CONFIRM_MESSAGES.peopleFailed}</p>;
  }
  const shown = matchingMembers(members.active, search);
  if (shown.length === 0) {
    return <p className="text-fg-muted">{`No one matches “${search.trim()}”.`}</p>;
  }
  return (
    // It scrolls inside the sheet: on a phone up to 38% of the screen, on a desktop up to about
    // eight rows (or half the window, if that's less).
    <ul
      aria-label="People to ask"
      className={`max-h-[38dvh] overflow-y-auto rounded-control border sm:max-h-[min(30rem,50dvh)] ${invalid ? 'border-2 border-danger' : 'border-border'}`}
    >
      {shown.map((member) => {
        const ticked = selected.includes(member.uid);
        const off = full && !ticked;
        return (
          <li key={member.uid} className="border-b border-border last:border-b-0">
            <label
              className={`flex min-h-11 items-center gap-3 px-3 py-2 ${off ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-surface-sunken'}`}
            >
              {/* The box sits in a 44 px target; the whole row ticks it too. */}
              <span className="grid size-11 shrink-0 place-items-center">
                <input
                  type="checkbox"
                  checked={ticked}
                  disabled={off}
                  aria-describedby={off ? limitId : undefined}
                  onChange={(event) => {
                    onToggle(member.uid, event.target.checked);
                  }}
                  className="size-5 accent-primary"
                />
              </span>
              <span className="flex min-w-0 flex-col">
                <span className={`font-medium break-words ${off ? 'text-disabled-fg' : 'text-fg'}`}>
                  {member.displayName}
                  <span className="font-normal text-fg-muted"> · {ROLE_LABELS[member.role]}</span>
                </span>
                <span className="text-sm break-all text-fg-muted">{member.email}</span>
              </span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}
