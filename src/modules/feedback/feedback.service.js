import { getPrisma } from '../../config/prisma.js';
import { ConflictError, NotFoundError, UnprocessableError } from '../../utils/app-error.js';
import { recordAudit } from '../audit-logs/audit.service.js';
import { can } from '../access-control/access-control.service.js';

/**
 * Event feedback (PROJECT_CONTEXT §5.15).
 *
 * - Forms are configured per event by staff with `event:update`.
 * - Only participants with a CONFIRMED registration may submit.
 * - One submission per registration (unique index).
 * - Anonymous feedback is intentionally NOT offered (product approval pending);
 *   the organizer summary aggregates answers and never exposes identities.
 */

async function assertEventPermission(principal, eventId, keys) {
  const prisma = getPrisma();
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, title: true, departmentId: true, status: true, visibility: true },
  });
  if (!event) throw new NotFoundError('Event not found');

  const allowed =
    principal.isSuperAdmin ||
    keys.some((key) => can(principal, key, { eventId, departmentId: event.departmentId }));
  if (!allowed) throw new NotFoundError('Event not found');
  return event;
}

async function assertCanReadForm(principal, eventId) {
  const prisma = getPrisma();
  const event = await prisma.event.findUnique({
    where: { id: eventId },
    select: { id: true, title: true, departmentId: true, status: true, visibility: true },
  });
  if (!event) throw new NotFoundError('Event not found');

  const isPublic = event.status === 'PUBLISHED' && event.visibility === 'PUBLIC';
  if (isPublic) return event;
  if (principal?.isSuperAdmin) return event;

  const staffRead =
    Boolean(principal) &&
    ['event:read_assigned', 'event:read_dept', 'feedback:read_summary'].some((key) =>
      can(principal, key, { eventId, departmentId: event.departmentId }),
    );
  if (staffRead) return event;

  if (principal?.userId) {
    const registration = await prisma.registration.findFirst({
      where: {
        eventId,
        userId: principal.userId,
        status: { in: ['PENDING', 'APPROVED', 'CONFIRMED'] },
      },
      select: { id: true },
    });
    if (registration) return event;
  }

  throw new NotFoundError('Event not found');
}

export async function getForm(principal, eventId) {
  await assertCanReadForm(principal, eventId);
  const prisma = getPrisma();
  const form = await prisma.eventFeedbackForm.findUnique({
    where: { eventId },
    select: {
      id: true,
      eventId: true,
      isEnabled: true,
      questions: {
        orderBy: [{ orderIndex: 'asc' }, { createdAt: 'asc' }],
        select: { id: true, label: true, questionType: true, options: true, isRequired: true, orderIndex: true },
      },
    },
  });
  return form ?? { eventId, isEnabled: false, questions: [] };
}

/** True when `next` describes exactly the stored questions, in the same order. */
function sameQuestions(stored, next) {
  const shape = (q) =>
    JSON.stringify([q.label, q.questionType, q.options?.length ? q.options : null, Boolean(q.isRequired)]);
  const ordered = [...next].sort((a, b) => a.orderIndex - b.orderIndex);
  return stored.length === ordered.length && stored.every((q, i) => shape(q) === shape(ordered[i]));
}

/** Replace an event's feedback form (only open/close once submissions exist). */
export async function upsertForm(principal, eventId, input, { ip } = {}) {
  const prisma = getPrisma();
  await assertEventPermission(principal, eventId, ['event:update']);

  const existing = await prisma.eventFeedbackForm.findUnique({
    where: { eventId },
    select: {
      id: true,
      questions: { orderBy: [{ orderIndex: 'asc' }, { createdAt: 'asc' }] },
      _count: { select: { submissions: true } },
    },
  });
  if (existing && existing._count.submissions > 0) {
    // Answers belong to the current questions, so those are frozen, but staff can
    // still open or close the form.
    if (sameQuestions(existing.questions, input.questions)) {
      await prisma.$transaction(async (tx) => {
        await tx.eventFeedbackForm.update({ where: { eventId }, data: { isEnabled: input.isEnabled } });
        await recordAudit(
          { actorId: principal.userId, action: 'feedback.form.toggle', targetType: 'event', targetId: eventId, after: { isEnabled: input.isEnabled }, ip },
          tx,
        );
      });
      return getForm(principal, eventId);
    }
    throw new ConflictError('Cannot change the feedback form after submissions exist', 'feedback_has_submissions');
  }

  return prisma.$transaction(async (tx) => {
    const form = await tx.eventFeedbackForm.upsert({
      where: { eventId },
      create: { eventId, isEnabled: input.isEnabled },
      update: { isEnabled: input.isEnabled },
      select: { id: true },
    });

    await tx.feedbackQuestion.deleteMany({ where: { formId: form.id } });
    await tx.feedbackQuestion.createMany({
      data: input.questions.map((q) => ({
        formId: form.id,
        label: q.label,
        questionType: q.questionType,
        options: q.options ?? null,
        isRequired: q.isRequired,
        orderIndex: q.orderIndex,
      })),
    });

    await recordAudit(
      { actorId: principal.userId, action: 'feedback.form.upsert', targetType: 'event', targetId: eventId, after: { questions: input.questions.length, isEnabled: input.isEnabled }, ip },
      tx,
    );

    const questions = await tx.feedbackQuestion.findMany({
      where: { formId: form.id },
      orderBy: [{ orderIndex: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, label: true, questionType: true, options: true, isRequired: true, orderIndex: true },
    });
    return { id: form.id, eventId, isEnabled: input.isEnabled, questions };
  });
}

function validateAnswers(questions, answers) {
  const byId = new Map(questions.map((q) => [q.id, q]));
  const seen = new Set();
  const errors = [];

  for (const answer of answers) {
    if (!byId.has(answer.questionId)) {
      errors.push({ field: 'answers', code: 'unknown_question', message: `Unknown question ${answer.questionId}` });
      continue;
    }
    if (seen.has(answer.questionId)) {
      errors.push({ field: 'answers', code: 'duplicate_question', message: 'Duplicate answer for the same question' });
    }
    seen.add(answer.questionId);
  }

  for (const question of questions) {
    const answer = answers.find((a) => a.questionId === question.id);
    const provided = answer && (answer.rating !== undefined || answer.value !== undefined || answer.valueJson !== undefined);

    if (question.isRequired && !provided) {
      errors.push({ field: question.label, code: 'required', message: `"${question.label}" is required` });
      continue;
    }
    if (!provided) continue;

    const options = Array.isArray(question.options) ? question.options : [];
    if (question.questionType === 'RATING') {
      if (answer.rating === undefined || answer.rating < 1 || answer.rating > 5) {
        errors.push({ field: question.label, code: 'invalid_rating', message: `"${question.label}" must be a rating from 1 to 5` });
      }
    }
    if (question.questionType === 'TEXT' && answer.value && answer.value.length > 5000) {
      errors.push({ field: question.label, code: 'too_long', message: `"${question.label}" is too long` });
    }
    if (question.questionType === 'SINGLE_CHOICE' && options.length && !options.includes(answer.value)) {
      errors.push({ field: question.label, code: 'invalid_option', message: `"${question.label}" has an invalid option` });
    }
    if (question.questionType === 'MULTI_CHOICE') {
      if (!Array.isArray(answer.valueJson)) {
        errors.push({ field: question.label, code: 'invalid_option', message: `"${question.label}" must be a list of options` });
      } else {
        const values = answer.valueJson;
        if (options.length && values.some((v) => !options.includes(v))) {
          errors.push({ field: question.label, code: 'invalid_option', message: `"${question.label}" has an invalid option` });
        }
      }
    }
  }

  if (errors.length > 0) {
    throw new UnprocessableError('Feedback is invalid', 'invalid_feedback');
  }
}

export async function submitFeedback(userId, eventId, input) {
  const prisma = getPrisma();

  const form = await prisma.eventFeedbackForm.findUnique({
    where: { eventId },
    select: {
      id: true,
      isEnabled: true,
      questions: { select: { id: true, label: true, questionType: true, options: true, isRequired: true } },
      event: { select: { title: true, status: true } },
    },
  });
  if (!form || !form.isEnabled || form.questions.length === 0) {
    throw new UnprocessableError('Feedback is not open for this event', 'feedback_closed');
  }

  const registration = await prisma.registration.findFirst({
    where: { eventId, userId, status: 'CONFIRMED' },
    select: { id: true },
  });
  if (!registration) {
    throw new UnprocessableError('Only confirmed participants may submit feedback', 'not_eligible');
  }

  validateAnswers(form.questions, input.answers);

  const existing = await prisma.feedbackSubmission.findUnique({ where: { registrationId: registration.id }, select: { id: true } });
  if (existing) {
    throw new ConflictError('Feedback has already been submitted', 'feedback_already_submitted');
  }

  try {
    return await prisma.$transaction(async (tx) => {
      const submission = await tx.feedbackSubmission.create({
        data: {
          formId: form.id,
          eventId,
          registrationId: registration.id,
          userId,
          answers: {
            create: input.answers.map((a) => ({
              questionId: a.questionId,
              rating: a.rating ?? null,
              value: a.value ?? null,
              valueJson: a.valueJson ?? null,
            })),
          },
        },
        select: { id: true, eventId: true, createdAt: true },
      });
      await recordAudit(
        { actorId: userId, action: 'feedback.submit', targetType: 'event', targetId: eventId, after: { submissionId: submission.id, answers: input.answers.length } },
        tx,
      );
      return submission;
    });
  } catch (err) {
    if (err?.code === 'P2002') {
      throw new ConflictError('Feedback has already been submitted', 'feedback_already_submitted');
    }
    throw err;
  }
}

/** Organizer summary: aggregates and anonymous comments, no participant identities. */
export async function summary(principal, eventId) {
  const prisma = getPrisma();
  await assertEventPermission(principal, eventId, ['feedback:read_summary']);

  const form = await prisma.eventFeedbackForm.findUnique({
    where: { eventId },
    select: {
      id: true,
      isEnabled: true,
      questions: {
        orderBy: [{ orderIndex: 'asc' }, { createdAt: 'asc' }],
        select: { id: true, label: true, questionType: true, options: true, answers: { select: { rating: true, value: true, valueJson: true } } },
      },
      _count: { select: { submissions: true } },
    },
  });

  if (!form) {
    return { eventId, submissions: 0, questions: [] };
  }

  const questions = form.questions.map((q) => {
    const base = { id: q.id, label: q.label, questionType: q.questionType, responses: q.answers.length };
    if (q.questionType === 'RATING') {
      const ratings = q.answers.map((a) => a.rating).filter((r) => typeof r === 'number');
      const distribution = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
      for (const r of ratings) distribution[r] = (distribution[r] ?? 0) + 1;
      return {
        ...base,
        average: ratings.length ? Math.round((ratings.reduce((s, r) => s + r, 0) / ratings.length) * 100) / 100 : null,
        distribution,
      };
    }
    if (q.questionType === 'SINGLE_CHOICE' || q.questionType === 'MULTI_CHOICE') {
      const counts = {};
      for (const a of q.answers) {
        const values = q.questionType === 'MULTI_CHOICE'
          ? (Array.isArray(a.valueJson) ? a.valueJson : [])
          : (a.value ? [a.value] : []);
        for (const v of values) counts[v] = (counts[v] ?? 0) + 1;
      }
      return { ...base, counts };
    }
    // TEXT: the comments themselves, without names. Sorted by content so the
    // order does not hint at who wrote what.
    const comments = q.answers.map((a) => a.value?.trim()).filter(Boolean).sort();
    return { ...base, comments };
  });

  return { eventId, submissions: form._count.submissions, questions };
}
