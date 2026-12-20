import { Router } from 'express';
import { authenticate } from '../../middlewares/authenticate.js';
import { policy } from '../../middlewares/access-policy.js';
import { validate } from '../../middlewares/validate.js';
import {
  qrCheckinSchema,
  manualCheckinSchema,
  correctionSchema,
  listAttendanceQuerySchema,
  eventIdParamsSchema,
  attendanceIdParamsSchema,
  attendanceLookupQuerySchema,
} from './attendance.validation.js';
import * as controller from './attendance.controller.js';

// Event-scoped routes (mounted under /events). The service independently
// verifies the caller is assigned to *this* event.
export const eventAttendanceRouter = Router();
eventAttendanceRouter.use(authenticate());

// AT-01 — QR check-in
eventAttendanceRouter.post(
  '/:eventId/attendance/check-in',
  validate({ params: eventIdParamsSchema, body: qrCheckinSchema }),
  policy('attendance:checkin', { scope: 'any' }),
  controller.qrCheckin,
);

// AT-02 — manual check-in
eventAttendanceRouter.post(
  '/:eventId/attendance/manual',
  validate({ params: eventIdParamsSchema, body: manualCheckinSchema }),
  policy('attendance:manual_checkin', { scope: 'any' }),
  controller.manualCheckin,
);

// AT-03a — minimal participant lookup for manual check-in
eventAttendanceRouter.get(
  '/:eventId/attendance/lookup',
  validate({ params: eventIdParamsSchema, query: attendanceLookupQuerySchema }),
  policy('attendance:manual_checkin', { scope: 'any' }),
  controller.lookupParticipants,
);

// AT-03 — attendance list
eventAttendanceRouter.get(
  '/:eventId/attendance',
  validate({ params: eventIdParamsSchema, query: listAttendanceQuerySchema }),
  policy('attendance:read_assigned', { scope: 'any' }),
  controller.listAttendance,
);

// Attendance correction (mounted at top level)
export const attendanceRouter = Router();
attendanceRouter.use(authenticate());

// AT-04 — correct attendance
attendanceRouter.post(
  '/:id/corrections',
  validate({ params: attendanceIdParamsSchema, body: correctionSchema }),
  policy('attendance:correct', { scope: 'any' }),
  controller.correct,
);

// AT-05 — my attendance history
attendanceRouter.get(
  '/me',
  validate({ query: listAttendanceQuerySchema }),
  controller.myAttendance,
);
