import {
  BOOKING_TIME_ZONE,
  bookingDateAllowed,
  type requestBookingInputSchema,
  SITE_BOOKING_RETENTION_MS,
  siteBookingRequestDocSchema,
  siteConsentText,
  siteEmailKey,
  zonedDayKey,
  type SiteBookingRequestDoc,
  type SiteFormResult,
} from '@pilotbin/shared';
import { Timestamp } from 'firebase-admin/firestore';
import type { z } from 'zod';

import { db } from '../../../core/admin';
import { AppError } from '../../../core/errors';
import { logInfo } from '../../../core/logger';
import type { EmailSender } from '../../notifications/email-sender';
import { BOOKING_FROM, BOOKING_NOTIFY_TO, buildBookingEmail } from './booking-email';
import { caughtByHoneypot, OK, submit, type SiteFormDeps, type SiteFormMeta } from './site-forms';

/**
 * The Book page's form (D-203), apart from the other two site forms: it is the only one that
 * sends anything, and only to our own inbox (BOOKING_NOTIFY_TO); it never reads the waitlist.
 */

type BookingInput = z.output<typeof requestBookingInputSchema>;

export interface BookingDeps extends SiteFormDeps {
  /** Resend, with RESEND_API_KEY validated; throws when the key is missing (the emulators). */
  sender: () => EmailSender;
}

/**
 * The Book page (D-203): the request is stored like a contact message (kept 12 months), then
 * emailed to hello@ with Reply-To the person who asked. The days asked for must be tomorrow to
 * 30 days on in Toronto, never a Sunday (INVALID_INPUT otherwise; the page checks first). The email
 * is sent after the transaction (never inside one, as it may re-run); if it fails, the request is
 * still kept, marked `emailStatus: 'failed'`, and the person still gets the same success.
 */
export async function requestBooking(
  input: BookingInput,
  meta: SiteFormMeta,
  deps: BookingDeps,
): Promise<SiteFormResult> {
  if (caughtByHoneypot('requestBooking', input.companyWebsite, meta)) return OK;
  const today = zonedDayKey(deps.clock.now().getTime(), BOOKING_TIME_ZONE);
  if (!input.times.every((t) => bookingDateAllowed(t.date, today))) {
    throw new AppError('INVALID_INPUT', 'booking_date_out_of_range');
  }
  const ref = db().collection('siteBookingRequests').doc();
  let stored: SiteBookingRequestDoc | undefined;
  await submit(
    meta,
    deps,
    () => Promise.resolve(undefined),
    (tx, _existing, now) => {
      const optional = <K extends 'importMethod' | 'itemCount' | 'city' | 'phone' | 'note'>(
        key: K,
      ) => (input[key] === undefined || input[key] === '' ? {} : { [key]: input[key] });
      stored = siteBookingRequestDocSchema.parse({
        topic: input.topic,
        ...optional('importMethod'),
        ...optional('itemCount'),
        meeting: input.meeting,
        ...optional('city'),
        times: input.times,
        name: input.name,
        email: siteEmailKey(input.email),
        business: input.business,
        ...optional('phone'),
        industry: input.industry,
        locations: input.locations,
        teamSize: input.teamSize,
        ...optional('note'),
        consentVersion: input.consentVersion,
        consentText: siteConsentText(input.consentVersion),
        page: input.page,
        status: 'new',
        emailStatus: 'pending',
        createdAt: now,
        // Removed by the TTL policy on deleteAt (firestore.indexes.json), 12 months on.
        deleteAt: Timestamp.fromMillis(now.toMillis() + SITE_BOOKING_RETENTION_MS),
      });
      tx.create(ref, stored);
    },
  );
  if (stored !== undefined) await notifyOwner(ref.id, stored, meta, deps);
  return OK;
}

/** The email to hello@; its outcome goes on the request and in the log, never the answers. */
async function notifyOwner(
  requestId: string,
  request: SiteBookingRequestDoc,
  meta: SiteFormMeta,
  deps: BookingDeps,
): Promise<void> {
  let outcome: 'sent' | 'failed' = 'failed';
  try {
    const email = buildBookingEmail(request, requestId);
    const result = await deps.sender().send(
      {
        from: BOOKING_FROM,
        replyTo: request.email,
        to: BOOKING_NOTIFY_TO,
        subject: email.subject,
        html: email.html,
        text: email.text,
        headers: {},
        tags: [{ name: 'booking', value: requestId }],
      },
      `booking-${requestId}`,
    );
    outcome = result.kind === 'sent' ? 'sent' : 'failed';
  } catch {
    outcome = 'failed';
  }
  logInfo('site booking email', {
    requestId: meta.requestId,
    operation: 'requestBooking',
    uid: null,
    outcome: outcome === 'sent' ? 'booking_emailed' : 'booking_email_failed',
  });
  try {
    const ref = db().collection('siteBookingRequests').doc(requestId);
    await db().runTransaction((tx) => {
      tx.update(ref, { emailStatus: outcome });
      return Promise.resolve();
    });
  } catch {
    // The request is kept either way; the log above already says what happened.
  }
}
