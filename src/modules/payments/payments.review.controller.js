import { success, created } from '../../utils/response.js';
import * as review from './payments.review.service.js';

export async function verify(req, res) {
  const data = await review.verifyPayment(req.principal, req.validated.params.id, {
    note: req.validated.body?.note ?? null,
    ip: req.ip,
  });
  return success(res, { message: 'Payment verified', data });
}

export async function reject(req, res) {
  const data = await review.rejectPayment(req.principal, req.validated.params.id, {
    reason: req.validated.body.reason,
    ip: req.ip,
  });
  return success(res, { message: 'Payment rejected', data });
}

export async function requestResubmission(req, res) {
  const data = await review.requestResubmission(req.principal, req.validated.params.id, {
    reason: req.validated.body.reason,
    ip: req.ip,
  });
  return success(res, { message: 'Resubmission requested', data });
}

export async function addNote(req, res) {
  const data = await review.addReviewNote(req.principal, req.validated.params.id, {
    note: req.validated.body.note,
    ip: req.ip,
  });
  return created(res, { message: 'Review note added', data });
}

export async function openReview(req, res) {
  const data = await review.openReview(req.principal, req.validated.params.id, { ip: req.ip });
  return success(res, { message: 'Payment moved to under review', data });
}

export async function listReviews(req, res) {
  const data = await review.listReviews(req.principal, req.validated.params.id);
  return success(res, { message: 'OK', data });
}

export async function recordRefund(req, res) {
  const data = await review.recordRefund(req.principal, req.validated.params.id, req.validated.body, { ip: req.ip });
  return created(res, { message: 'Refund recorded (money is sent outside the platform)', data });
}

export async function listRefunds(req, res) {
  const data = await review.listRefunds(req.principal, req.validated.params.id);
  return success(res, { message: 'OK', data });
}
