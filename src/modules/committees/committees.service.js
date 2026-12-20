import { getPrisma } from '../../config/prisma.js';
import { ConflictError, ForbiddenError, NotFoundError } from '../../utils/app-error.js';
import { getPagination, buildPaginationMeta, buildOrderBy } from '../../utils/pagination.js';
import { recordAudit } from '../audit-logs/audit.service.js';
import { notifyEventAssignment } from '../notifications/notifications.service.js';

const SORTABLE_TASKS = ['createdAt', 'dueAt', 'status', 'title'];

/**
 * Committee access model (least privilege).
 *
 * Per the permission catalog, committee powers are granted at EVENT scope
 * (e.g. `committee:read_assigned`). That is necessary but NOT sufficient:
 * a committee member must only touch *their own* committee, and only task
 * fields they are allowed to change. This module is the committee-level
 * authorization layer on top of the event-scoped grants.
 */

/** Load committee + event context. */
async function loadCommittee(prisma, id) {
  const committee = await prisma.committee.findUnique({
    where: { id },
    select: {
      id: true,
      eventId: true,
      type: true,
      name: true,
      description: true,
      createdAt: true,
      event: { select: { id: true, departmentId: true, title: true } },
    },
  });
  if (!committee) throw new NotFoundError('Committee not found');
  return committee;
}

function hasDeptGrant(principal, departmentId, key) {
  const g = principal.departmentPermissions.get(departmentId);
  return Boolean(g && (g.has(key) || g.has('*')));
}

function hasEventGrant(principal, eventId, key) {
  const g = principal.eventPermissions.get(eventId);
  return Boolean(g && (g.has(key) || g.has('*')));
}

/**
 * Can the caller MANAGE (create/edit/delete committees, assign members) this
 * event? Requires an event- or department-level manage grant — committee
 * membership alone never qualifies.
 */
function canManageEvent(principal, event) {
  if (principal.isSuperAdmin) return true;
  if (principal.globalPermissions.has('committee:manage') || principal.globalPermissions.has('*')) return true;
  return (
    hasEventGrant(principal, event.id, 'committee:manage') ||
    hasDeptGrant(principal, event.departmentId, 'committee:manage')
  );
}

/** Can the caller manage tasks across the event? */
function canManageTasks(principal, event) {
  if (principal.isSuperAdmin) return true;
  if (principal.globalPermissions.has('committee:manage_tasks') || principal.globalPermissions.has('*')) return true;
  return (
    hasEventGrant(principal, event.id, 'committee:manage_tasks') ||
    hasDeptGrant(principal, event.departmentId, 'committee:manage_tasks')
  );
}

/**
 * Membership lookup + role for this committee. Returns null when not a member.
 * This is what keeps a whole-event `committee:read_assigned` grant from turning
 * into access to every committee in the event.
 */
async function membershipFor(prisma, committeeId, userId) {
  return prisma.committeeMember.findUnique({
    where: { committeeId_userId: { committeeId, userId } },
    select: { roleInCommittee: true },
  });
}

function assertCanRead(principal, committee, membership) {
  if (principal.isSuperAdmin) return;
  if (canManageEvent(principal, committee.event)) return;
  // Committee members/leads read only their own committee.
  if (membership) return;
  throw new NotFoundError('Committee not found');
}

async function assertCanManage(principal, committee) {
  if (principal.isSuperAdmin) return;
  if (canManageEvent(principal, committee.event)) return;
  throw new NotFoundError('Committee not found');
}

// ---------------------------------------------------------------------------
// Committees
// ---------------------------------------------------------------------------

const COMMITTEE_SELECT = {
  id: true,
  eventId: true,
  type: true,
  name: true,
  description: true,
  createdAt: true,
  _count: { select: { members: true, tasks: true } },
};

function serializeCommittee(c) {
  const { _count, ...rest } = c;
  return { ...rest, memberCount: _count?.members ?? 0, taskCount: _count?.tasks ?? 0 };
}

export async function listCommittees(principal, eventId) {
  const prisma = getPrisma();
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true, departmentId: true } });
  if (!event) throw new NotFoundError('Event not found');

  const manage = canManageEvent(principal, event);
  if (!manage && !principal.isSuperAdmin) {
    // Non-managers see only committees they belong to.
    const memberships = await prisma.committeeMember.findMany({
      where: { userId: principal.userId, committee: { eventId } },
      select: { committeeId: true },
    });
    const ids = memberships.map((m) => m.committeeId);
    if (ids.length === 0) return { data: [], meta: { page: 1, limit: 0, total: 0, totalPages: 0 } };
    const rows = await prisma.committee.findMany({
      where: { id: { in: ids }, eventId },
      orderBy: [{ type: 'asc' }],
      select: COMMITTEE_SELECT,
    });
    return { data: rows.map(serializeCommittee), meta: buildPaginationMeta({ page: 1, limit: rows.length, total: rows.length }) };
  }

  const rows = await prisma.committee.findMany({ where: { eventId }, orderBy: [{ type: 'asc' }], select: COMMITTEE_SELECT });
  return { data: rows.map(serializeCommittee), meta: buildPaginationMeta({ page: 1, limit: rows.length, total: rows.length }) };
}

export async function getCommittee(principal, id) {
  const prisma = getPrisma();
  const committee = await loadCommittee(prisma, id);
  const membership = await membershipFor(prisma, id, principal.userId);
  assertCanRead(principal, committee, membership);

  const [members, tasks] = await Promise.all([
    prisma.committeeMember.findMany({
      where: { committeeId: id },
      select: { id: true, roleInCommittee: true, user: { select: { id: true, fullName: true, email: true } } },
    }),
    prisma.committeeTask.count({ where: { committeeId: id } }),
  ]);

  return { ...committee, members, taskCount: tasks };
}

export async function createCommittee(principal, eventId, input, { ip = null } = {}) {
  const prisma = getPrisma();
  const event = await prisma.event.findUnique({ where: { id: eventId }, select: { id: true, departmentId: true } });
  if (!event) throw new NotFoundError('Event not found');
  if (!canManageEvent(principal, event)) throw new ForbiddenError('You cannot create committees for this event');

  return prisma.$transaction(async (tx) => {
    const committee = await tx.committee.create({
      data: { eventId, type: input.type, name: input.name ?? null, description: input.description ?? null },
      select: { id: true, eventId: true, type: true, name: true, description: true, createdAt: true },
    });
    await recordAudit(
      { actorId: principal.userId, action: 'committee.create', targetType: 'event', targetId: eventId, after: { committeeId: committee.id, type: committee.type }, ip },
      tx,
    );
    return committee;
  });
}

export async function updateCommittee(principal, id, input, { ip = null } = {}) {
  const prisma = getPrisma();
  const committee = await loadCommittee(prisma, id);
  await assertCanManage(principal, committee);

  return prisma.$transaction(async (tx) => {
    const updated = await tx.committee.update({ where: { id }, data: input });
    await recordAudit(
      { actorId: principal.userId, action: 'committee.update', targetType: 'event', targetId: committee.eventId, after: { committeeId: id, ...input }, ip },
      tx,
    );
    return updated;
  });
}

export async function deleteCommittee(principal, id, { ip = null } = {}) {
  const prisma = getPrisma();
  const committee = await loadCommittee(prisma, id);
  await assertCanManage(principal, committee);

  await prisma.$transaction(async (tx) => {
    await tx.committee.delete({ where: { id } });
    await recordAudit(
      { actorId: principal.userId, action: 'committee.delete', targetType: 'event', targetId: committee.eventId, before: { committeeId: id, type: committee.type }, ip },
      tx,
    );
  });
}

// ---------------------------------------------------------------------------
// Membership (audited)
// ---------------------------------------------------------------------------

export async function addMember(principal, committeeId, input, { ip = null } = {}) {
  const prisma = getPrisma();
  const committee = await loadCommittee(prisma, committeeId);
  await assertCanManage(principal, committee);

  const user = await prisma.user.findUnique({ where: { id: input.userId }, select: { id: true, fullName: true } });
  if (!user) throw new NotFoundError('User not found');

  const existing = await prisma.committeeMember.findUnique({
    where: { committeeId_userId: { committeeId, userId: input.userId } },
    select: { id: true },
  });
  if (existing) throw new ConflictError('User is already a member of this committee', 'member_exists');

  const member = await prisma.$transaction(async (tx) => {
    const created = await tx.committeeMember.create({
      data: { committeeId, userId: input.userId, roleInCommittee: input.roleInCommittee },
      select: { id: true, roleInCommittee: true, user: { select: { id: true, fullName: true } } },
    });
    await recordAudit(
      {
        actorId: principal.userId,
        action: 'committee.member.add',
        targetType: 'event',
        targetId: committee.eventId,
        after: { committeeId, userId: input.userId, roleInCommittee: input.roleInCommittee },
        ip,
      },
      tx,
    );
    return created;
  });

  if (input.userId !== principal.userId) {
    notifyEventAssignment(input.userId, {
      eventId: committee.eventId,
      eventTitle: committee.event.title,
      roleLabel: `${committee.name ?? committee.type} committee (${input.roleInCommittee})`,
    }).catch(() => {});
  }
  return member;
}

export async function removeMember(principal, committeeId, userId, { ip = null } = {}) {
  const prisma = getPrisma();
  const committee = await loadCommittee(prisma, committeeId);
  await assertCanManage(principal, committee);

  const member = await prisma.committeeMember.findUnique({
    where: { committeeId_userId: { committeeId, userId } },
    select: { id: true, roleInCommittee: true },
  });
  if (!member) throw new NotFoundError('Member not found');

  await prisma.$transaction(async (tx) => {
    await tx.committeeMember.delete({ where: { id: member.id } });
    await recordAudit(
      { actorId: principal.userId, action: 'committee.member.remove', targetType: 'event', targetId: committee.eventId, before: { committeeId, userId, roleInCommittee: member.roleInCommittee }, ip },
      tx,
    );
  });
}

export async function listMyCommittees(principal, query = {}) {
  const prisma = getPrisma();
  const { page, limit, skip, take } = getPagination(query);
  const where = { members: { some: { userId: principal.userId } } };

  const [total, rows] = await prisma.$transaction([
    prisma.committee.count({ where }),
    prisma.committee.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }],
      skip,
      take,
      select: {
        id: true,
        type: true,
        name: true,
        event: { select: { id: true, title: true, startAt: true, status: true } },
        members: { where: { userId: principal.userId }, select: { roleInCommittee: true } },
        _count: { select: { tasks: true } },
      },
    }),
  ]);

  return {
    data: rows.map(({ _count, members, ...c }) => ({
      ...c,
      myRole: members[0]?.roleInCommittee ?? 'MEMBER',
      taskCount: _count.tasks,
    })),
    meta: buildPaginationMeta({ page, limit, total }),
  };
}

// ---------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------

const TASK_SELECT = {
  id: true,
  committeeId: true,
  title: true,
  description: true,
  assigneeId: true,
  dueAt: true,
  status: true,
  notes: true,
  createdAt: true,
  updatedAt: true,
  assignee: { select: { id: true, fullName: true } },
};

export async function listTasks(principal, committeeId, query) {
  const prisma = getPrisma();
  const committee = await loadCommittee(prisma, committeeId);
  const membership = await membershipFor(prisma, committeeId, principal.userId);
  assertCanRead(principal, committee, membership);

  const { page, limit, skip, take } = getPagination(query);
  const where = { committeeId };
  if (query.status) where.status = query.status;
  if (query.assigneeId) where.assigneeId = query.assigneeId;
  if (query.q) where.title = { contains: query.q, mode: 'insensitive' };

  const [total, rows] = await prisma.$transaction([
    prisma.committeeTask.count({ where }),
    prisma.committeeTask.findMany({
      where,
      orderBy: buildOrderBy(query.sort, SORTABLE_TASKS, { defaultSort: '-createdAt' }) ?? [{ createdAt: 'desc' }],
      skip,
      take,
      select: TASK_SELECT,
    }),
  ]);
  return { data: rows, meta: buildPaginationMeta({ page, limit, total }) };
}

export async function createTask(principal, committeeId, input, { ip = null } = {}) {
  const prisma = getPrisma();
  const committee = await loadCommittee(prisma, committeeId);
  const membership = await membershipFor(prisma, committeeId, principal.userId);

  // Leads of THIS committee, or event/task managers, may create tasks.
  const isLead = membership?.roleInCommittee === 'LEAD';
  if (!principal.isSuperAdmin && !canManageTasks(principal, committee.event) && !isLead) {
    throw new ForbiddenError('You cannot create tasks for this committee');
  }

  // An assignee must be a member of the same committee (least privilege).
  if (input.assigneeId) {
    const isMember = await prisma.committeeMember.findUnique({
      where: { committeeId_userId: { committeeId, userId: input.assigneeId } },
      select: { id: true },
    });
    if (!isMember) throw new ConflictError('Assignee must be a member of this committee', 'assignee_not_member');
  }

  return prisma.$transaction(async (tx) => {
    const task = await tx.committeeTask.create({
      data: {
        committeeId,
        title: input.title,
        description: input.description ?? null,
        assigneeId: input.assigneeId ?? null,
        dueAt: input.dueAt ?? null,
        status: input.status,
      },
      select: TASK_SELECT,
    });
    await recordAudit(
      { actorId: principal.userId, action: 'committee.task.create', targetType: 'event', targetId: committee.eventId, after: { committeeId, taskId: task.id, assigneeId: task.assigneeId }, ip },
      tx,
    );
    return task;
  });
}

/** Load task + committee context. */
async function loadTask(prisma, taskId) {
  const task = await prisma.committeeTask.findUnique({
    where: { id: taskId },
    select: {
      id: true,
      committeeId: true,
      assigneeId: true,
      status: true,
      title: true,
      committee: { select: { id: true, eventId: true, event: { select: { id: true, departmentId: true } } } },
    },
  });
  if (!task) throw new NotFoundError('Task not found');
  return task;
}

/**
 * Update a task.
 *
 * - Managers (event/dept `committee:manage_tasks`) may change any field.
 * - The committee LEAD may change any field of this committee's tasks.
 * - A plain member/assignee may change ONLY `status` and `notes` on a task
 *   assigned to them — and may not reassign, retitle, or change due dates.
 */
export async function updateTask(principal, taskId, input, { ip = null } = {}) {
  const prisma = getPrisma();
  const task = await loadTask(prisma, taskId);

  const event = task.committee.event;
  const membership = await membershipFor(prisma, task.committeeId, principal.userId);
  const isManager = principal.isSuperAdmin || canManageTasks(principal, event);
  const isLead = membership?.roleInCommittee === 'LEAD';
  const isAssignee = task.assigneeId === principal.userId;

  if (!isManager && !isLead) {
    if (!isAssignee || !membership) {
      // Not this committee's task for them.
      throw new NotFoundError('Task not found');
    }
    // Least privilege: own task, limited fields only.
    const allowed = ['status', 'notes'];
    const attempted = Object.keys(input);
    const disallowed = attempted.filter((k) => !allowed.includes(k));
    if (disallowed.length > 0) {
      throw new ForbiddenError(`You may only update ${allowed.join(', ')} on your own task`);
    }
  }

  // Reassignment must stay within the committee.
  if (input.assigneeId) {
    const isMember = await prisma.committeeMember.findUnique({
      where: { committeeId_userId: { committeeId: task.committeeId, userId: input.assigneeId } },
      select: { id: true },
    });
    if (!isMember) throw new ConflictError('Assignee must be a member of this committee', 'assignee_not_member');
  }

  return prisma.$transaction(async (tx) => {
    const updated = await tx.committeeTask.update({
      where: { id: taskId },
      data: input,
      select: TASK_SELECT,
    });
    await recordAudit(
      {
        actorId: principal.userId,
        action: 'committee.task.update',
        targetType: 'event',
        targetId: event.id,
        before: { taskId, status: task.status, assigneeId: task.assigneeId },
        after: { changed: Object.keys(input), status: updated.status, assigneeId: updated.assigneeId },
        ip,
      },
      tx,
    );
    return updated;
  });
}

export async function deleteTask(principal, taskId, { ip = null } = {}) {
  const prisma = getPrisma();
  const task = await loadTask(prisma, taskId);
  const event = task.committee.event;

  const membership = await membershipFor(prisma, task.committeeId, principal.userId);
  const isLead = membership?.roleInCommittee === 'LEAD';
  if (!principal.isSuperAdmin && !canManageTasks(principal, event) && !isLead) {
    throw new ForbiddenError('You cannot delete tasks for this committee');
  }

  await prisma.$transaction(async (tx) => {
    await tx.committeeTask.delete({ where: { id: taskId } });
    await recordAudit(
      { actorId: principal.userId, action: 'committee.task.delete', targetType: 'event', targetId: event.id, before: { taskId, title: task.title }, ip },
      tx,
    );
  });
}
