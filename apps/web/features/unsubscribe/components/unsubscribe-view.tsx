'use client';

import { unsubscribeTokenSchema } from '@pilotbin/shared';
import { useSearchParams } from 'next/navigation';
import { useState } from 'react';

import { Button } from '../../../components/ui/button';
import { FormAlert } from '../../../components/ui/form-alert';
import { PageFrame } from '../../../components/ui/page-frame';
import { callableErrorCode } from '../../../lib/errors/callable-error';
import { unsubscribeEmail } from '../unsubscribe-client';

export const UNSUBSCRIBE_MESSAGES = {
  title: 'Stop low-stock emails?',
  body: 'You’ll stop getting low-stock emails from Pilotbin for this company. You can turn them back on in Settings → My notifications.',
  confirm: 'Stop these emails',
  done: 'Done. You won’t get low-stock emails for this company any more.',
  doneTitle: 'You’re unsubscribed',
  bad: 'This link doesn’t work. You can manage notifications in Pilotbin: Settings → My notifications.',
  badTitle: 'This link doesn’t work',
  failed: "We couldn't do that just now. Check your connection and try again.",
} as const;

type State = 'ready' | 'busy' | 'done' | 'bad' | 'failed';

/**
 * /u/?t=… (D-180 §8): the unsubscribe link in every alert email. No sign-in; one button. It never
 * says whose account or which company: a bad link and someone else's look the same.
 */
export function UnsubscribeView() {
  const raw = useSearchParams().get('t') ?? '';
  const token = unsubscribeTokenSchema.safeParse(raw);
  const [state, setState] = useState<State>(token.success ? 'ready' : 'bad');
  const M = UNSUBSCRIBE_MESSAGES;

  if (state === 'bad') {
    return (
      <PageFrame title={M.badTitle}>
        <p className="text-fg">{M.bad}</p>
      </PageFrame>
    );
  }
  if (state === 'done') {
    return (
      <PageFrame title={M.doneTitle}>
        <p role="status" className="text-fg">
          {M.done}
        </p>
      </PageFrame>
    );
  }
  return (
    <PageFrame title={M.title}>
      <p className="text-fg">{M.body}</p>
      {state === 'failed' ? <FormAlert tone="error">{M.failed}</FormAlert> : null}
      <Button
        busy={state === 'busy'}
        onClick={() => {
          if (!token.success) return;
          setState('busy');
          unsubscribeEmail(token.data).then(
            () => {
              setState('done');
            },
            (error: unknown) => {
              setState(callableErrorCode(error) === 'INVALID_INPUT' ? 'bad' : 'failed');
            },
          );
        }}
      >
        {M.confirm}
      </Button>
    </PageFrame>
  );
}
