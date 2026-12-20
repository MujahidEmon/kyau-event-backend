import { getPrisma } from '../../config/prisma.js';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnprocessableError,
} from '../../utils/app-error.js';
import {
  getPagination,
  buildPaginationMeta,
  buildOrderBy,
} from '../../utils/pagination.js';
import { recordAudit } from '../audit-logs/audit.service.js';

const SORTABLE = ['name', 'code', 'createdAt'];

export async function listDepartments(query, principal = null, { actorId, ip } = {}) {
  const prisma = getPrisma();
  const { page, limit, skip, take } = getPagination(query);
  const orderBy = buildOrderBy(query.sort, SORTABLE, { defaultSort: 'name' }) ?? [{ name: 'asc' }];

  const where = {};
  if (principal && !principal.isSuperAdmin) {
    const globalRead = principal.globalPermissions.has('department:read') || principal.globalPermissions.has('*');
    if (!globalRead) {
      const deptIds = [...principal.departmentPermissions.entries()]
        .filter(([, granted]) => granted.has('department:read') || granted.has('*'))
        .map(([id]) => id);
      if (deptIds.length === 0) throw new ForbiddenError();
      where.id = { in: deptIds };
    }
  }
  if (query.status) where.status = query.status;
  if (query.q) {
    where.OR = [
      { name: { contains: query.q, mode: 'insensitive' } },
      { code: { contains: query.q, mode: 'insensitive' } },
    ];
  }

  const [total, rows] = await prisma.$transaction([
    prisma.department.count({ where }),
    prisma.department.findMany({
      where,
      orderBy,
      skip,
      take,
      select: {
        id: true,
        name: true,
        code: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        _count: { select: { users: true, events: true } },
      },
    }),
  ]);

  void actorId;
  void ip;

  return {
    data: rows.map(({ _count, ...dept }) => ({
      ...dept,
      userCount: _count.users,
      eventCount: _count.events,
    })),
    meta: buildPaginationMeta({ page, limit, total }),
  };
}

export async function getDepartment(id, principal) {
  const prisma = getPrisma();
  const dept = await prisma.department.findUnique({
    where: { id },
    select: { id: true, name: true, code: true, status: true, createdAt: true, updatedAt: true },
  });
  if (!dept) throw new NotFoundError('Department not found');

  // Department-scoped callers may only read departments they are bound to.
  // Return 404 rather than 403 so existence is not disclosed.
  if (principal && !principal.isSuperAdmin) {
    if (principal.globalPermissions.has('department:read') || principal.globalPermissions.has('*')) {
      return dept;
    }
    const scope = [...principal.departmentPermissions.keys()];
    if (!scope.includes(id)) {
      throw new NotFoundError('Department not found');
    }
  }

  return dept;
}

export async function createDepartment(input, { actorId, ip } = {}) {
  const prisma = getPrisma();

  const existing = await prisma.department.findFirst({
    where: { OR: [{ name: input.name }, { code: input.code }] },
    select: { id: true, name: true, code: true },
  });
  if (existing) {
    throw new ConflictError(
      existing.code === input.code ? 'Department code already exists' : 'Department name already exists',
      'department_exists',
    );
  }

  return prisma.$transaction(async (tx) => {
    const dept = await tx.department.create({ data: { name: input.name, code: input.code } });
    await recordAudit(
      { actorId, action: 'department.create', targetType: 'department', targetId: dept.id, after: dept, ip },
      tx,
    );
    return dept;
  });
}

export async function updateDepartment(id, input, { actorId, ip } = {}) {
  const prisma = getPrisma();

  const before = await prisma.department.findUnique({ where: { id } });
  if (!before) throw new NotFoundError('Department not found');

  if (input.code && input.code !== before.code) {
    const clash = await prisma.department.findUnique({ where: { code: input.code }, select: { id: true } });
    if (clash) throw new ConflictError('Department code already exists', 'department_exists');
  }
  if (input.name && input.name !== before.name) {
    const clash = await prisma.department.findFirst({ where: { name: input.name }, select: { id: true } });
    if (clash) throw new ConflictError('Department name already exists', 'department_exists');
  }

  return prisma.$transaction(async (tx) => {
    const after = await tx.department.update({ where: { id }, data: input });
    await recordAudit(
      { actorId, action: 'department.update', targetType: 'department', targetId: id, before, after, ip },
      tx,
    );
    return after;
  });
}

export async function updateDepartmentStatus(id, status, { actorId, ip } = {}) {
  const prisma = getPrisma();

  const before = await prisma.department.findUnique({ where: { id } });
  if (!before) throw new NotFoundError('Department not found');
  if (before.status === status) return before;

  // Deactivating a department with active events or users is blocked (U-12).
  if (status === 'INACTIVE') {
    const [activeUsers, activeEvents] = await prisma.$transaction([
      prisma.user.count({ where: { departmentId: id, status: 'ACTIVE' } }),
      prisma.event.count({ where: { departmentId: id, status: { in: ['DRAFT', 'SUBMITTED', 'PENDING_HOD_APPROVAL', 'PENDING_SUPER_ADMIN_APPROVAL', 'APPROVED', 'PUBLISHED', 'COMPLETED'] } } }),
    ]);
    if (activeUsers > 0 || activeEvents > 0) {
      throw new UnprocessableError(
        'Cannot deactivate a department with active users or ongoing events',
        'department_in_use',
      );
    }
  }

  return prisma.$transaction(async (tx) => {
    const after = await tx.department.update({ where: { id }, data: { status } });
    await recordAudit(
      { actorId, action: 'department.status', targetType: 'department', targetId: id, before: { status: before.status }, after: { status }, ip },
      tx,
    );
    return after;
  });
}
