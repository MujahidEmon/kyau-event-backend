import { getPrisma } from '../../config/prisma.js';
import { NotFoundError } from '../../utils/app-error.js';
import { can } from '../access-control/access-control.service.js';
import { renderReportPdf } from './report-pdf.js';
import {
  attendanceSummary,
  committeeTaskSummary,
  paymentSummary,
  registrationSummary,
} from './reports.service.js';

/** Keeps one download within a small server's memory. A cut list says so in the PDF. */
export const PDF_ROW_CAP = 3000;

/**
 * Who may download each report, for the event itself or its department.
 * Payment rows follow the same rule as the payments screen (SEC-1).
 */
export const PDF_REPORTS = Object.freeze({
  summary: { permissions: ['report:export'], build: buildSummary },
  attendance: { permissions: ['report:export'], build: buildAttendance },
  participants: { permissions: ['report:export', 'registration:export'], build: buildParticipants },
  payments: { permissions: ['payment:read_assigned'], build: buildPayments },
});

const words = (value) =>
  value ? value.charAt(0) + value.slice(1).toLowerCase().replace(/_/g, ' ') : '-';

function formatter(timeZone) {
  const make = (options) => {
    const format = new Intl.DateTimeFormat('en-GB', { timeZone, ...options });
    return (value) => (value ? format.format(new Date(value)).replace(/\b(am|pm)\b/, (x) => x.toUpperCase()) : '-');
  };
  const day = { day: 'numeric', month: 'short', year: 'numeric' };
  const time = { hour: 'numeric', minute: '2-digit', hour12: true };
  return { dateTime: make({ ...day, ...time }), time: make({ ...time, second: '2-digit' }), date: make(day) };
}

/** Build one report PDF, or 404 when the caller may not export this event. */
export async function buildReportPdf(principal, eventId, kind) {
  const prisma = getPrisma();
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: {
      id: true, title: true, slug: true, departmentId: true, startAt: true, endAt: true, timezone: true, venue: true,
      venueRef: { select: { name: true } },
      department: { select: { name: true } },
    },
  });
  const report = PDF_REPORTS[kind];
  if (!event || !can(principal, report.permissions, { mode: 'any', eventId, departmentId: event.departmentId })) {
    throw new NotFoundError('Event not found');
  }

  const [user, content] = await Promise.all([
    prisma.user.findUnique({ where: { id: principal.userId }, select: { fullName: true } }),
    report.build(prisma, event, principal, formatter(event.timezone)),
  ]);
  const format = formatter(event.timezone);
  const rows = content.total === undefined ? 0 : content.tables[0].rows.length;
  const total = content.total ?? rows;
  const pdf = await renderReportPdf({
    ...content,
    eventTitle: event.title,
    details: [
      `${format.dateTime(event.startAt)} to ${format.dateTime(event.endAt)}`,
      [event.venueRef?.name ?? event.venue ?? 'Venue to be announced', event.department?.name ?? 'University event'].join('  ·  '),
      ...(total > rows ? [`Showing the first ${rows} of ${total} rows.`] : []),
    ],
    generated: `Generated ${format.dateTime(new Date())} by ${user?.fullName ?? 'staff'}`,
  });
  return { pdf, filename: `${kind}-${event.slug}`.slice(0, 90), rows, total };
}

async function buildAttendance(prisma, event, principal, format) {
  // Everyone who was expected, plus anyone checked in whose status changed since.
  const where = { eventId: event.id, OR: [{ status: 'CONFIRMED' }, { attendance: { isNot: null } }] };
  const [total, present, registrations] = await Promise.all([
    prisma.registration.count({ where }),
    prisma.attendanceRecord.count({ where: { eventId: event.id } }),
    prisma.registration.findMany({
      where,
      // Present first in check-in order, then the absent (PostgreSQL sorts nulls last).
      orderBy: [{ attendance: { checkedInAt: 'asc' } }, { registeredAt: 'asc' }],
      take: PDF_ROW_CAP,
      select: {
        user: { select: { fullName: true, studentId: true } },
        attendance: { select: { checkedInAt: true, method: true, checkedInBy: { select: { fullName: true } } } },
      },
    }),
  ]);
  return {
    title: 'Attendance report',
    total,
    stats: [
      ['Expected', total],
      ['Present', present],
      ['Absent', total - present],
      ['Attendance', `${total ? Math.round((present / total) * 1000) / 10 : 0}%`],
    ],
    tables: [{
      empty: 'No confirmed participants yet.',
      columns: [
        { label: '#', width: 5 },
        { label: 'Name', width: 23 },
        { label: 'Student ID', width: 15 },
        { label: 'Status', width: 9 },
        { label: 'Date', width: 12 },
        { label: 'Check-in time', width: 12 },
        { label: 'Method', width: 8 },
        { label: 'Checked in by', width: 16 },
      ],
      rows: registrations.map(({ user, attendance }, index) => [
        index + 1,
        user.fullName,
        user.studentId,
        attendance ? 'Present' : 'Absent',
        attendance && format.date(attendance.checkedInAt),
        attendance && format.time(attendance.checkedInAt),
        attendance && (attendance.method === 'QR' ? 'QR' : 'Manual'),
        attendance?.checkedInBy.fullName,
      ]),
    }],
  };
}

async function buildParticipants(prisma, event, principal, format) {
  const where = { eventId: event.id };
  const [total, confirmed, pending, registrations] = await Promise.all([
    prisma.registration.count({ where }),
    prisma.registration.count({ where: { ...where, status: 'CONFIRMED' } }),
    prisma.registration.count({ where: { ...where, status: 'PENDING' } }),
    prisma.registration.findMany({
      where,
      orderBy: { registeredAt: 'asc' },
      take: PDF_ROW_CAP,
      select: {
        status: true, paymentStatus: true, registeredAt: true,
        user: { select: { fullName: true, studentId: true } },
      },
    }),
  ]);
  return {
    title: 'Participants report',
    total,
    stats: [['Registrations', total], ['Confirmed', confirmed], ['Pending', pending]],
    tables: [{
      empty: 'No registrations yet.',
      columns: [
        { label: '#', width: 6 },
        { label: 'Name', width: 30 },
        { label: 'Student ID', width: 17 },
        { label: 'Status', width: 13 },
        { label: 'Payment', width: 13 },
        { label: 'Registered', width: 21 },
      ],
      rows: registrations.map((r, index) => [
        index + 1, r.user.fullName, r.user.studentId, words(r.status), words(r.paymentStatus), format.dateTime(r.registeredAt),
      ]),
    }],
  };
}

async function buildPayments(prisma, event, principal, format) {
  const where = { registration: { eventId: event.id } };
  const [total, verified, submissions] = await Promise.all([
    prisma.paymentSubmission.count({ where }),
    prisma.paymentSubmission.aggregate({ where: { ...where, status: 'VERIFIED' }, _sum: { amount: true }, _count: { _all: true } }),
    prisma.paymentSubmission.findMany({
      where,
      orderBy: { submittedAt: 'asc' },
      take: PDF_ROW_CAP,
      select: {
        method: true, amount: true, referenceRaw: true, status: true, submittedAt: true,
        registration: { select: { user: { select: { fullName: true, studentId: true } } } },
      },
    }),
  ]);
  return {
    title: 'Payments report',
    total,
    stats: [
      ['Submissions', total],
      ['Verified', verified._count._all],
      ['Verified amount', `BDT ${(verified._sum.amount ?? 0).toString()}`],
    ],
    tables: [{
      empty: 'No payments submitted yet.',
      columns: [
        { label: '#', width: 5 },
        { label: 'Name', width: 22 },
        { label: 'Student ID', width: 13 },
        { label: 'Method', width: 9 },
        { label: 'Amount', width: 10 },
        { label: 'Transaction ID', width: 16 },
        { label: 'Status', width: 11 },
        { label: 'Submitted', width: 14 },
      ],
      rows: submissions.map((s, index) => [
        index + 1, s.registration.user.fullName, s.registration.user.studentId, words(s.method),
        s.amount.toString(), s.referenceRaw, words(s.status), format.dateTime(s.submittedAt),
      ]),
    }],
  };
}

async function buildSummary(prisma, event, principal) {
  const [registrations, attendance, payments, tasks] = await Promise.all([
    registrationSummary(principal, event.id),
    attendanceSummary(principal, event.id),
    paymentSummary(principal, event.id),
    committeeTaskSummary(principal, event.id),
  ]);
  const columns = [{ label: 'Item', width: 70 }, { label: 'Count', width: 30 }];
  // There is no waiting list in this version; an old row still shows.
  const counts = (byStatus) =>
    Object.entries(byStatus).filter(([key, n]) => key !== 'WAITLISTED' || n > 0).map(([key, n]) => [words(key), n]);
  const paymentRows = [
    ...counts(payments.submissions),
    ...(payments.verifiedAmount === null ? [] : [['Verified amount (BDT)', payments.verifiedAmount]]),
  ];
  return {
    title: 'Event summary report',
    stats: [
      ['Registrations', registrations.total],
      ['Capacity', registrations.capacity ?? '-'],
      ['Present', attendance.attended],
      ['Attendance', `${attendance.attendancePercentage}%`],
    ],
    tables: [
      { heading: 'Registrations', columns, rows: counts(registrations.byStatus) },
      {
        heading: 'Attendance',
        columns,
        rows: [
          ['Confirmed registrations', attendance.confirmedRegistrations],
          ['Checked in by QR', attendance.byMethod.QR],
          ['Checked in manually', attendance.byMethod.MANUAL],
        ],
      },
      { heading: 'Payments', columns, rows: paymentRows.length ? paymentRows : [['Submissions', 0]] },
      { heading: 'Committee tasks', columns, rows: [['Committees', tasks.committees], ...counts(tasks.byStatus)] },
    ],
  };
}
