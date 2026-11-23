import {
  SITE_BOOKING_MEETINGS,
  SITE_BOOKING_PERIODS,
  SITE_BOOKING_TOPICS,
  SITE_IMPORT_METHODS,
  SITE_INDUSTRIES,
  SITE_ITEM_COUNTS,
  SITE_LOCATION_COUNTS,
  SITE_TEAM_SIZES,
  type SiteBookingRequestDoc,
} from '@pilotbin/shared';

import { cleanName, escapeHtml } from '../../notifications/email/alert-email';

/**
 * The email to hello@ for a booking request (D-203): every answer, as text, so the owner can
 * confirm a time by replying (Reply-To is the person who asked). Everything the person typed is
 * escaped and never turned into a link; the subject carries only our own words and their name.
 */

/** Our inbox, and who the email comes from (the domain Resend already sends alerts from). */
export const BOOKING_NOTIFY_TO = 'hello@pilotbin.com';
export const BOOKING_FROM = 'Pilotbin website <alerts@pilotbin.com>';

export interface BookingEmail {
  subject: string;
  html: string;
  text: string;
}

const DAY = new Intl.DateTimeFormat('en-CA', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

/** "Tue, Nov 24, 2026" for "2026-11-24", the calendar day itself (no zone shift). */
export function bookingDayText(key: string): string {
  const [y, m, d] = key.split('-').map(Number);
  return DAY.format(new Date(Date.UTC(y ?? 0, (m ?? 1) - 1, d ?? 1)));
}

export function buildBookingEmail(request: SiteBookingRequestDoc, requestId: string): BookingEmail {
  const rows: Array<[string, string]> = [
    ['About', SITE_BOOKING_TOPICS[request.topic]],
    ...(request.importMethod === undefined
      ? []
      : ([['Import', SITE_IMPORT_METHODS[request.importMethod]]] as Array<[string, string]>)),
    ...(request.itemCount === undefined
      ? []
      : ([['Items', SITE_ITEM_COUNTS[request.itemCount]]] as Array<[string, string]>)),
    ['Meeting', SITE_BOOKING_MEETINGS[request.meeting]],
    ...(request.city === undefined ? [] : ([['City', request.city]] as Array<[string, string]>)),
    ...request.times.map((t, i): [string, string] => [
      `Time ${String(i + 1)}`,
      `${bookingDayText(t.date)} · ${SITE_BOOKING_PERIODS[t.period]}, Toronto time`,
    ]),
    ['Name', request.name],
    ['Email', request.email],
    ['Business', request.business],
    ...(request.phone === undefined ? [] : ([['Phone', request.phone]] as Array<[string, string]>)),
    ['Industry', SITE_INDUSTRIES[request.industry]],
    ['Locations', SITE_LOCATION_COUNTS[request.locations]],
    ['People using the app', SITE_TEAM_SIZES[request.teamSize]],
  ];
  const meeting = request.meeting === 'zoom' ? 'Zoom call' : 'In-person visit';
  const subject = `Booking request: ${meeting} with ${cleanName(request.name)}`;
  const note = request.note ?? '';
  const footer = `Request ${requestId}. Reply to this email to answer them. We said we'd confirm within 1 business day.`;

  const text = [
    subject,
    '',
    ...rows.map(([label, value]) => `${label}: ${value}`),
    ...(note === '' ? [] : ['', 'Note:', note]),
    '',
    footer,
  ].join('\n');

  const e = escapeHtml;
  const html = [
    '<!doctype html><html><body style="font-family:Arial,Helvetica,sans-serif;color:#1e2530">',
    `<h1 style="font-size:18px">${e(subject)}</h1>`,
    '<table style="border-collapse:collapse">',
    ...rows.map(
      ([label, value]) =>
        `<tr><th style="text-align:left;padding:4px 12px 4px 0;vertical-align:top">${e(label)}</th><td style="padding:4px 0">${e(value)}</td></tr>`,
    ),
    '</table>',
    note === ''
      ? ''
      : `<h2 style="font-size:15px">Note</h2><p style="white-space:pre-wrap">${e(note)}</p>`,
    `<p style="color:#666b71;font-size:13px">${e(footer)}</p>`,
    '</body></html>',
  ].join('');
  return { subject, html, text };
}
