import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AcademicCycleCategory,
  AcademicCycleType,
  AcademicCycleStatus,
  CyclePaymentType,
  PreuniversityDueRule,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { cyclePeriods, institutionToday } from '../payments/obligations';
import { cycleInstallmentSchedule } from './preuniversity';

function bodyObject(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new BadRequestException();
  return body as Record<string, unknown>;
}
function name(value: unknown, max = 100): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max)
    throw new BadRequestException();
  return value.trim();
}
function money(value: unknown): Prisma.Decimal {
  if (
    (typeof value !== 'string' && typeof value !== 'number') ||
    !/^\d{1,10}(\.\d{1,2})?$/.test(String(value))
  )
    throw new BadRequestException('Invalid amount');
  return new Prisma.Decimal(value);
}
function date(value: unknown): Date {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new BadRequestException('Invalid date');
  const result = new Date(`${value}T00:00:00.000Z`);
  if (
    !Number.isFinite(result.getTime()) ||
    result.toISOString().slice(0, 10) !== value
  )
    throw new BadRequestException('Invalid date');
  return result;
}
function id(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0)
    throw new BadRequestException('Invalid id');
  return value;
}
const cycleInclude = {
  fee: true,
  branches: { include: { branch: true } },
  _count: { select: { enrollments: true, groups: true } },
} as const;
const enrollmentInclude = {
  student: { select: { id: true, fullName: true, dni: true } },
  group: { include: { reusableGroup: true } },
  branch: true,
  transfers: {
    include: {
      previousBranch: true,
      newBranch: true,
      previousGroup: { include: { reusableGroup: true } },
      newGroup: { include: { reusableGroup: true } },
    },
    orderBy: { transferDate: 'asc' as const },
  },
  fee: true,
} as const;

@Injectable()
export class CyclesService {
  constructor(private readonly prisma: PrismaService) {}
  async branches(activeOnly = false) {
    const branches = await this.prisma.branch.findMany({
      where: activeOnly ? { isActive: true } : {},
      include: {
        cycleGroups: { select: { reusableGroupId: true } },
        _count: { select: { cycles: true } },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return branches.map(({ cycleGroups, _count, ...branch }) => ({
      ...branch,
      _count: {
        cycles: _count.cycles,
        groups: new Set(cycleGroups.map((group) => group.reusableGroupId)).size,
      },
    }));
  }
  async saveBranch(body: unknown, branchId?: number) {
    const input = bodyObject(body);
    const data = {
      name: name(input.name),
      address: input.address ? name(input.address, 250) : null,
      details: input.details ? name(input.details, 500) : null,
      isActive: typeof input.isActive === 'boolean' ? input.isActive : true,
    };
    try {
      if (branchId === undefined)
        return await this.prisma.branch.create({ data });
      if (!(await this.prisma.branch.findUnique({ where: { id: branchId } })))
        throw new NotFoundException();
      return await this.prisma.branch.update({ where: { id: branchId }, data });
    } catch (error) {
      this.rethrowConflict(error);
    }
  }
  list() {
    return this.prisma.academicCycle.findMany({
      include: cycleInclude,
      orderBy: { startDate: 'asc' },
    });
  }
  async transition(cycleId: number, target: AcademicCycleStatus) {
    if (
      target !== AcademicCycleStatus.ACTIVE &&
      target !== AcademicCycleStatus.CLOSED
    )
      throw new BadRequestException('Invalid cycle transition');
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ status: AcademicCycleStatus }[]>`
        SELECT "status" FROM "AcademicCycle" WHERE "id" = ${cycleId} FOR UPDATE
      `;
      if (!rows.length) throw new NotFoundException();
      const current = rows[0].status;
      const valid =
        (current === AcademicCycleStatus.UPCOMING &&
          target === AcademicCycleStatus.ACTIVE) ||
        (current === AcademicCycleStatus.ACTIVE &&
          target === AcademicCycleStatus.CLOSED);
      if (!valid)
        throw new ConflictException(
          `Cannot transition cycle from ${current} to ${target}`,
        );
      return tx.academicCycle.update({
        where: { id: cycleId },
        data: { status: target },
        include: cycleInclude,
      });
    });
  }
  async detail(cycleId: number) {
    const cycle = await this.prisma.academicCycle.findUnique({
      where: { id: cycleId },
      include: cycleInclude,
    });
    if (!cycle) throw new NotFoundException();
    return cycle;
  }
  async updateDetails(cycleId: number, body: unknown) {
    const input = bodyObject(body);
    const startDate = date(input.startDate);
    const endDate = date(input.endDate);
    if (endDate < startDate)
      throw new BadRequestException('Invalid date range');
    const cycle = await this.prisma.academicCycle.findUnique({
      where: { id: cycleId },
    });
    if (!cycle) throw new NotFoundException();
    const school = cycle.category === AcademicCycleCategory.SCHOOL;
    const feeId = school ? id(input.feeId) : null;
    if (
      school &&
      !(await this.prisma.enrollmentFee.findUnique({ where: { id: feeId! } }))
    )
      throw new BadRequestException('Unknown enrollment fee');
    return this.prisma.academicCycle.update({
      where: { id: cycleId },
      data: { name: name(input.name), startDate, endDate, feeId },
      include: cycleInclude,
    });
  }
  async deleteCycle(cycleId: number) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<{ id: number }[]>`
          SELECT "id" FROM "AcademicCycle" WHERE "id" = ${cycleId} FOR UPDATE
        `;
        if (!rows.length) throw new NotFoundException();
        const enrollments = await tx.enrollment.findMany({
          where: { academicCycleId: cycleId },
          select: { id: true },
        });
        const enrollmentIds = enrollments.map(({ id }) => id);
        if (enrollmentIds.length) {
          await tx.notificationLog.deleteMany({
            where: { obligation: { enrollmentId: { in: enrollmentIds } } },
          });
          await tx.payment.deleteMany({
            where: { enrollmentId: { in: enrollmentIds } },
          });
          await tx.pensionObligation.deleteMany({
            where: { enrollmentId: { in: enrollmentIds } },
          });
          await tx.enrollmentTransfer.deleteMany({
            where: { enrollmentId: { in: enrollmentIds } },
          });
          await tx.enrollment.deleteMany({ where: { id: { in: enrollmentIds } } });
        }
        await tx.voucherCounter.deleteMany({ where: { academicCycleId: cycleId } });
        await tx.cycleGroup.deleteMany({ where: { academicCycleId: cycleId } });
        await tx.academicCycle.delete({ where: { id: cycleId } });
        return { id: cycleId };
      });
    } catch (error) {
      this.rethrowConflict(error);
    }
  }
  async create(body: unknown, cycleId?: number) {
    const input = bodyObject(body);
    const startDate = date(input.startDate),
      endDate = date(input.endDate);
    const cycleName = name(input.name);
    if (endDate < startDate)
      throw new BadRequestException('Invalid date range');
    if (!Array.isArray(input.groups) || !input.groups.length)
      throw new BadRequestException('Groups required');
    const requestedCategory = input.category ?? AcademicCycleCategory.SCHOOL;
    if (
      !Object.values(AcademicCycleCategory).includes(
        requestedCategory as AcademicCycleCategory,
      )
    )
      throw new BadRequestException('Invalid cycle category');
    const category = requestedCategory as AcademicCycleCategory;
    const requestedCycleType = input.cycleType ?? AcademicCycleType.ANNUAL;
    if (
      !Object.values(AcademicCycleType).includes(
        requestedCycleType as AcademicCycleType,
      )
    )
      throw new BadRequestException('Invalid cycle type');
    const cycleType = requestedCycleType as AcademicCycleType;
    const paymentType =
      cycleType === AcademicCycleType.SUMMER
        ? CyclePaymentType.INSTALLMENTS
        : CyclePaymentType.MONTHLY;
    const pensionDueRule = input.pensionDueRule as PreuniversityDueRule;
    if (!Object.values(PreuniversityDueRule).includes(pensionDueRule))
      throw new BadRequestException('Invalid pension due rule');
    const school = category === AcademicCycleCategory.SCHOOL;
    const feeId = school ? id(input.feeId) : null;
    if (!Array.isArray(input.branchIds) || !input.branchIds.length)
      throw new BadRequestException('Branches required');
    const branchIds = input.branchIds.map(id);
    if (new Set(branchIds).size !== branchIds.length)
      throw new BadRequestException();
    const assignments = input.groups.map((value: unknown) => {
      const row = bodyObject(value);
      return {
        branchId: id(row.branchId),
        groupId: id(row.groupId),
        pensionId: id(row.pensionId),
      };
    });
    if (
      new Set(assignments.map((row) => `${row.branchId}:${row.groupId}`))
        .size !== assignments.length
    )
      throw new BadRequestException();
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          if (
            school &&
            !(await tx.enrollmentFee.findUnique({ where: { id: feeId! } }))
          )
            throw new BadRequestException('Unknown enrollment fee');
          if (
            (await tx.branch.count({
              where: { id: { in: branchIds }, isActive: true },
            })) !== branchIds.length
          )
            throw new BadRequestException('Unknown branch');
          for (const row of assignments) {
            const reusableGroup = await tx.group.findUnique({
              where: { id: row.groupId },
            });
            if (
              !reusableGroup ||
              !branchIds.includes(row.branchId) ||
              !(await tx.pension.findUnique({ where: { id: row.pensionId } }))
            )
              throw new BadRequestException('Unknown group or fee');
          }
          if (
            cycleId !== undefined &&
            !(await tx.academicCycle.findUnique({ where: { id: cycleId } }))
          )
            throw new NotFoundException();
          const existing =
            cycleId === undefined
              ? null
              : await tx.academicCycle.findUnique({ where: { id: cycleId } });
          if (cycleId !== undefined && !existing) throw new NotFoundException();
          if (existing && existing.category !== category)
            throw new BadRequestException('Cycle category cannot be changed');
          if (
            existing &&
            existing.cycleType !== cycleType &&
            (await tx.enrollment.count({
              where: { academicCycleId: existing.id },
            })) > 0
          )
            throw new ConflictException({
              code: 'CYCLE_TYPE_HAS_ENROLLMENTS',
            });
          const data = {
            name: cycleName,
            startDate,
            endDate,
            category,
            cycleType,
            paymentType,
            pensionDueRule,
            feeId,
            preuniversityFee: null,
            preuniversityInstallments: null,
            preuniversityDueRule: null,
          };
          const cycle =
            cycleId === undefined
              ? await tx.academicCycle.create({ data })
              : await tx.academicCycle.update({ where: { id: cycleId }, data });
          if (
            cycleId !== undefined &&
            (await tx.enrollment.count({
              where: {
                academicCycleId: cycle.id,
                branchId: { notIn: branchIds },
              },
            }))
          )
            throw new ConflictException('Branch has enrolled students');
          await tx.academicCycleBranch.deleteMany({
            where: {
              academicCycleId: cycle.id,
              branchId: { notIn: branchIds },
            },
          });
          await Promise.all(
            branchIds.map((branchId) =>
              tx.academicCycleBranch.upsert({
                where: {
                  academicCycleId_branchId: {
                    academicCycleId: cycle.id,
                    branchId,
                  },
                },
                create: { academicCycleId: cycle.id, branchId },
                update: {},
              }),
            ),
          );
          const currentGroups = await tx.cycleGroup.findMany({
            where: { academicCycleId: cycle.id },
            include: { _count: { select: { enrollments: true } } },
          });
          const assignmentKeys = new Set(
            assignments.map((row) => `${row.branchId}:${row.groupId}`),
          );
          const removed = currentGroups.filter(
            (group) =>
              !assignmentKeys.has(`${group.branchId}:${group.reusableGroupId}`),
          );
          if (removed.some((group) => group._count.enrollments > 0))
            throw new ConflictException('Group has enrolled students');
          await tx.cycleGroup.deleteMany({
            where: { id: { in: removed.map((group) => group.id) } },
          });
          for (const row of assignments) {
            const assignedGroup = await tx.cycleGroup.upsert({
              where: {
                academicCycleId_branchId_reusableGroupId: {
                  academicCycleId: cycle.id,
                  branchId: row.branchId,
                  reusableGroupId: row.groupId,
                },
              },
              create: {
                academicCycleId: cycle.id,
                branchId: row.branchId,
                reusableGroupId: row.groupId,
                pensionId: row.pensionId,
              },
              update: { pensionId: row.pensionId, fees: { set: [] } },
            });
            const pension = await tx.pension.findUniqueOrThrow({
              where: { id: row.pensionId },
            });
            if (school) {
              await tx.enrollment.updateMany({
                where: { groupId: assignedGroup.id, pensionAmount: null },
                data: {
                  pensionName: pension.name,
                  pensionBaseAmount: pension.amount,
                  pensionDiscountAmount: 0,
                  pensionAmount: pension.amount,
                  pensionDueDay: pension.dueDay,
                  pensionStartDate: cycle.startDate,
                  pensionEndDate: cycle.endDate,
                },
              });
            }
          }
          return tx.academicCycle.findUniqueOrThrow({
            where: { id: cycle.id },
            include: cycleInclude,
          });
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      this.rethrowConflict(error);
    }
  }
  reusablePensions() {
    return this.prisma.pension.findMany({
      include: { _count: { select: { cycleGroups: true } } },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
  }
  async savePension(body: unknown, pensionId?: number) {
    const input = bodyObject(body);
    if (
      typeof input.dueDay !== 'number' ||
      !Number.isInteger(input.dueDay) ||
      input.dueDay < 1 ||
      input.dueDay > 31 ||
      typeof input.isActive !== 'boolean'
    )
      throw new BadRequestException('Invalid pension');
    const data = {
      name: name(input.name),
      amount: money(input.amount),
      dueDay: input.dueDay,
      isActive: input.isActive,
    };
    if (pensionId === undefined) return this.prisma.pension.create({ data });
    if (!(await this.prisma.pension.findUnique({ where: { id: pensionId } })))
      throw new NotFoundException();
    return this.prisma.pension.update({ where: { id: pensionId }, data });
  }
  async deletePension(pensionId: number) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<
          { id: number }[]
        >`SELECT "id" FROM "Pension" WHERE "id" = ${pensionId} FOR UPDATE`;
        if (!rows.length) throw new NotFoundException();
        if (await tx.cycleGroup.count({ where: { pensionId } }))
          throw new ConflictException('Pension is in use');
        await tx.pension.delete({ where: { id: pensionId } });
        return { id: pensionId };
      });
    } catch (error) {
      this.rethrowConflict(error);
    }
  }
  reusableFees() {
    return this.prisma.enrollmentFee.findMany({
      include: {
        _count: {
          select: { cycles: true, cycleGroups: true, enrollments: true },
        },
      },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
  }
  async deleteFee(feeId: number) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        // Lock the referenced row so a concurrent assignment cannot be silently
        // removed by the join table's cascading foreign key during deletion.
        const rows = await tx.$queryRaw<{ id: number }[]>`
          SELECT "id" FROM "EnrollmentFee" WHERE "id" = ${feeId} FOR UPDATE
        `;
        if (!rows.length) throw new NotFoundException();
        const fee = await tx.enrollmentFee.findUniqueOrThrow({
          where: { id: feeId },
          include: {
            _count: {
              select: { cycles: true, cycleGroups: true, enrollments: true },
            },
          },
        });
        if (
          fee._count.cycles ||
          fee._count.cycleGroups ||
          fee._count.enrollments
        )
          throw new ConflictException('Fee is in use');
        await tx.enrollmentFee.delete({ where: { id: feeId } });
        return { id: feeId };
      });
    } catch (error) {
      this.rethrowConflict(error);
    }
  }
  async saveFee(body: unknown, feeId?: number) {
    const input = bodyObject(body);
    const validFrom = date(input.validFrom);
    const validUntil =
      input.validUntil === undefined ||
      input.validUntil === '' ||
      input.validUntil === null
        ? null
        : date(input.validUntil);
    if (validUntil && validUntil < validFrom) throw new BadRequestException();
    const data = {
      name: name(input.name),
      amount: money(input.amount),
      validFrom,
      validUntil,
    };
    if (feeId === undefined) return this.prisma.enrollmentFee.create({ data });
    if (!(await this.prisma.enrollmentFee.findUnique({ where: { id: feeId } })))
      throw new NotFoundException();
    return this.prisma.enrollmentFee.update({ where: { id: feeId }, data });
  }
  async groups(cycleId: number, branchId?: number) {
    const cycle = await this.detail(cycleId);
    if (
      branchId !== undefined &&
      !(await this.prisma.academicCycleBranch.findUnique({
        where: {
          academicCycleId_branchId: { academicCycleId: cycleId, branchId },
        },
      }))
    )
      throw new NotFoundException('Branch not assigned to cycle');
    const groups = await this.prisma.cycleGroup.findMany({
      where: {
        academicCycleId: cycleId,
        ...(branchId === undefined ? {} : { branchId }),
      },
      include: {
        reusableGroup: true,
        branch: true,
        pension: true,
        _count: { select: { enrollments: true } },
      },
      orderBy: { reusableGroup: { name: 'asc' } },
    });
    return groups.map((group) => ({
      ...group,
      name: group.reusableGroup.name,
      fees: cycle.fee ? [cycle.fee] : [],
    }));
  }
  async availableGroups(cycleId: number, branchId: number) {
    if (
      !(await this.prisma.academicCycleBranch.findUnique({
        where: {
          academicCycleId_branchId: { academicCycleId: cycleId, branchId },
        },
      }))
    )
      throw new NotFoundException('Branch not assigned to cycle');
    return this.prisma.group.findMany({
      where: {
        cycles: { none: { academicCycleId: cycleId, branchId } },
      },
      include: { _count: { select: { cycles: true } } },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
  }
  async addCycleGroup(cycleId: number, body: unknown) {
    const input = bodyObject(body);
    const groupId = id(input.groupId);
    const branchId = id(input.branchId);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const cycle = await tx.academicCycle.findUnique({
          where: { id: cycleId },
        });
        if (!cycle) throw new NotFoundException();
        const pensionId = id(input.pensionId);
        const reusableGroup = await tx.group.findUnique({
          where: { id: groupId },
        });
        if (!reusableGroup) throw new BadRequestException('Unknown group');
        if (
          !(await tx.academicCycleBranch.findUnique({
            where: {
              academicCycleId_branchId: { academicCycleId: cycleId, branchId },
            },
          }))
        )
          throw new BadRequestException('Branch unavailable for cycle');
        if (!(await tx.pension.findUnique({ where: { id: pensionId } })))
          throw new BadRequestException('Unknown pension');
        return tx.cycleGroup.create({
          data: {
            academicCycleId: cycleId,
            branchId,
            reusableGroupId: groupId,
            pensionId,
          },
          include: { reusableGroup: true, pension: true },
        });
      });
    } catch (error) {
      this.rethrowConflict(error);
    }
  }
  async addCycleBranch(cycleId: number, body: unknown) {
    const input = bodyObject(body);
    const branchId = id(input.branchId);
    try {
      return await this.prisma.$transaction(async (tx) => {
        if (!(await tx.academicCycle.findUnique({ where: { id: cycleId } })))
          throw new NotFoundException();
        const branch = await tx.branch.findUnique({ where: { id: branchId } });
        const existingBranch = branch
          ? await tx.academicCycleBranch.findUnique({
              where: {
                academicCycleId_branchId: {
                  academicCycleId: cycleId,
                  branchId,
                },
              },
            })
          : null;
        if (!branch || (!branch.isActive && !existingBranch))
          throw new BadRequestException('Unknown branch');
        return tx.academicCycleBranch.create({
          data: { academicCycleId: cycleId, branchId },
          include: { branch: true },
        });
      });
    } catch (error) {
      this.rethrowConflict(error);
    }
  }
  async configureCycleBranch(cycleId: number, body: unknown) {
    const input = bodyObject(body);
    const branchId = id(input.branchId);
    if (!Array.isArray(input.groups))
      throw new BadRequestException('Groups required');
    const assignments = input.groups.map((value: unknown) => {
      const row = bodyObject(value);
      return { groupId: id(row.groupId), pensionId: id(row.pensionId) };
    });
    if (
      new Set(assignments.map((row) => row.groupId)).size !== assignments.length
    )
      throw new BadRequestException('Duplicate group assignment');
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const cycles = await tx.$queryRaw<
            {
              id: number;
              category: AcademicCycleCategory;
              startDate: Date;
              endDate: Date;
            }[]
          >`
            SELECT "id", "category", "startDate", "endDate" FROM "AcademicCycle"
            WHERE "id" = ${cycleId} FOR UPDATE
          `;
          const cycle = cycles[0];
          if (!cycle) throw new NotFoundException();
          const branch = await tx.branch.findUnique({
            where: { id: branchId },
          });
          if (!branch || !branch.isActive)
            throw new BadRequestException('Unknown branch');
          const groupIds = assignments.map((row) => row.groupId);
          const pensionIds = assignments.map((row) => row.pensionId);
          if (
            (await tx.group.count({ where: { id: { in: groupIds } } })) !==
              groupIds.length ||
            (await tx.pension.count({ where: { id: { in: pensionIds } } })) !==
              new Set(pensionIds).size
          )
            throw new BadRequestException('Unknown group or pension');

          await tx.academicCycleBranch.upsert({
            where: {
              academicCycleId_branchId: { academicCycleId: cycleId, branchId },
            },
            create: { academicCycleId: cycleId, branchId },
            update: {},
          });
          const current = await tx.cycleGroup.findMany({
            where: { academicCycleId: cycleId, branchId },
            include: {
              _count: {
                select: {
                  enrollments: true,
                  transfersFrom: true,
                  transfersTo: true,
                },
              },
            },
          });
          const selected = new Set(groupIds);
          const removed = current.filter(
            (row) => !selected.has(row.reusableGroupId),
          );
          if (
            removed.some(
              (row) =>
                row._count.enrollments ||
                row._count.transfersFrom ||
                row._count.transfersTo,
            )
          )
            throw new ConflictException('Group has dependent records');
          if (removed.length)
            await tx.cycleGroup.deleteMany({
              where: { id: { in: removed.map((row) => row.id) } },
            });

          for (const assignment of assignments) {
            const assigned = await tx.cycleGroup.upsert({
              where: {
                academicCycleId_branchId_reusableGroupId: {
                  academicCycleId: cycleId,
                  branchId,
                  reusableGroupId: assignment.groupId,
                },
              },
              create: {
                academicCycleId: cycleId,
                branchId,
                reusableGroupId: assignment.groupId,
                pensionId: assignment.pensionId,
              },
              update: { pensionId: assignment.pensionId },
            });
            if (cycle.category === AcademicCycleCategory.SCHOOL) {
              const pension = await tx.pension.findUniqueOrThrow({
                where: { id: assignment.pensionId },
              });
              await tx.enrollment.updateMany({
                where: { groupId: assigned.id, pensionAmount: null },
                data: {
                  pensionName: pension.name,
                  pensionBaseAmount: pension.amount,
                  pensionDiscountAmount: 0,
                  pensionAmount: pension.amount,
                  pensionDueDay: pension.dueDay,
                  pensionStartDate: cycle.startDate,
                  pensionEndDate: cycle.endDate,
                },
              });
            }
          }
          return { branchId, groups: assignments };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      this.rethrowConflict(error);
    }
  }
  async deleteCycleBranch(cycleId: number, branchId: number) {
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const rows = await tx.$queryRaw<{ branchId: number }[]>`
            SELECT "branchId" FROM "AcademicCycleBranch"
            WHERE "academicCycleId" = ${cycleId} AND "branchId" = ${branchId} FOR UPDATE
          `;
          if (!rows.length) throw new NotFoundException();
          if (
            await tx.enrollment.count({
              where: { academicCycleId: cycleId, branchId },
            })
          )
            throw new ConflictException('Branch has enrolled students');
          const groups = await tx.cycleGroup.findMany({
            where: { academicCycleId: cycleId, branchId },
            include: {
              _count: {
                select: {
                  enrollments: true,
                  transfersFrom: true,
                  transfersTo: true,
                },
              },
            },
          });
          if (
            groups.some(
              (row) =>
                row._count.enrollments ||
                row._count.transfersFrom ||
                row._count.transfersTo,
            )
          )
            throw new ConflictException('Branch has historical records');
          await tx.cycleGroup.deleteMany({
            where: { academicCycleId: cycleId, branchId },
          });
          await tx.academicCycleBranch.delete({
            where: {
              academicCycleId_branchId: { academicCycleId: cycleId, branchId },
            },
          });
          return { branchId };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      this.rethrowConflict(error);
    }
  }
  async deleteBranch(branchId: number) {
    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const rows = await tx.$queryRaw<{ id: number }[]>`
            SELECT "id" FROM "Branch" WHERE "id" = ${branchId} FOR UPDATE
          `;
          if (!rows.length) throw new NotFoundException();
          const [enrollments, transfers] = await Promise.all([
            tx.enrollment.count({ where: { branchId } }),
            tx.enrollmentTransfer.count({
              where: { OR: [{ previousBranchId: branchId }, { newBranchId: branchId }] },
            }),
          ]);
          if (enrollments || transfers)
            throw new ConflictException({ code: 'BRANCH_HAS_HISTORICAL_RECORDS' });
          await tx.cycleGroup.deleteMany({ where: { branchId } });
          await tx.academicCycleBranch.deleteMany({ where: { branchId } });
          await tx.branch.delete({ where: { id: branchId } });
          return { id: branchId };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );
    } catch (error) {
      this.rethrowConflict(error);
    }
  }
  async deleteCycleGroup(cycleId: number, groupId: number) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<
          { id: number; reusableGroupId: number }[]
        >`
          SELECT "id", "reusableGroupId" FROM "Group"
          WHERE "id" = ${groupId} AND "academicCycleId" = ${cycleId}
          FOR UPDATE
        `;
        const group = rows[0];
        if (!group) throw new NotFoundException();
        if (await tx.enrollment.count({ where: { groupId } }))
          throw new ConflictException('Group has dependent records');
        await tx.cycleGroup.delete({ where: { id: groupId } });
        return { id: groupId };
      });
    } catch (error) {
      this.rethrowConflict(error);
    }
  }
  reusableGroups() {
    return this.prisma.group.findMany({
      orderBy: { name: 'asc' },
      include: { _count: { select: { cycles: true } } },
    });
  }
  async deleteGroup(groupId: number) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const rows = await tx.$queryRaw<{ id: number }[]>`
          SELECT "id" FROM "ReusableGroup" WHERE "id" = ${groupId} FOR UPDATE
        `;
        if (!rows.length) throw new NotFoundException();
        if (await tx.cycleGroup.count({ where: { reusableGroupId: groupId } }))
          throw new ConflictException('Group is in use');
        await tx.group.delete({ where: { id: groupId } });
        return { id: groupId };
      });
    } catch (error) {
      this.rethrowConflict(error);
    }
  }
  async saveGroup(body: unknown, groupId?: number) {
    const input = bodyObject(body);
    const data = { name: name(input.name) };
    try {
      if (groupId !== undefined) {
        if (!(await this.prisma.group.findUnique({ where: { id: groupId } })))
          throw new NotFoundException();
        return await this.prisma.group.update({ where: { id: groupId }, data });
      }
      return await this.prisma.group.create({ data });
    } catch (error) {
      this.rethrowConflict(error);
    }
  }
  async available(cycleId: number) {
    await this.detail(cycleId);
    return this.prisma.student.findMany({
      where: {
        isActive: true,
        academicEnrollments: {
          none: {
            academicCycle: { status: AcademicCycleStatus.ACTIVE },
          },
        },
      },
      select: {
        id: true,
        fullName: true,
        dni: true,
        representativeName: true,
        representativeDocumentType: true,
        representativeDocumentNumber: true,
        relationship: true,
        relationshipOther: true,
        primaryPhone: true,
      },
      orderBy: { fullName: 'asc' },
    });
  }
  async enrollments(cycleId: number) {
    await this.detail(cycleId);
    const enrollments = await this.prisma.enrollment.findMany({
      where: { academicCycleId: cycleId },
      include: enrollmentInclude,
      orderBy: { createdAt: 'desc' },
    });
    return enrollments.map((enrollment) => ({
      ...enrollment,
      group: {
        id: enrollment.group.id,
        name: enrollment.group.reusableGroup.name,
      },
    }));
  }
  async enroll(
    cycleId: number,
    body: unknown,
    transaction?: Prisma.TransactionClient,
  ) {
    if (!body || typeof body !== 'object' || Array.isArray(body))
      throw new BadRequestException({ code: 'ENROLLMENT_DATA_INVALID' });
    const input = body as Record<string, unknown>;
    if ('discountAmount' in input || 'feeId' in input)
      throw new BadRequestException({ code: 'ENROLLMENT_DATA_INVALID' });
    const enrollmentId = (value: unknown) => {
      if (
        typeof value !== 'number' ||
        !Number.isSafeInteger(value) ||
        value <= 0
      )
        throw new BadRequestException({ code: 'ENROLLMENT_DATA_INVALID' });
      return value;
    };
    const enrollmentMoney = (value: unknown) => {
      if (
        (typeof value !== 'string' && typeof value !== 'number') ||
        !/^\d{1,10}(\.\d{1,2})?$/.test(String(value))
      )
        throw new BadRequestException({
          code: 'ENROLLMENT_PENSION_DISCOUNT_INVALID',
        });
      return new Prisma.Decimal(value);
    };
    const studentId = enrollmentId(input.studentId),
      groupId = enrollmentId(input.groupId),
      branchId = enrollmentId(input.branchId);
    const discountPercent = enrollmentMoney(input.discountPercent ?? 0);
    const pensionDiscountPercent = enrollmentMoney(
      input.pensionDiscountPercent ?? 0,
    );
    const pensionDiscountAmount = enrollmentMoney(
      input.pensionDiscountAmount ?? 0,
    );
    const discountReason =
      input.discountReason === undefined || input.discountReason === ''
        ? null
        : (() => {
            if (
              typeof input.discountReason !== 'string' ||
              input.discountReason.trim().length > 500
            )
              throw new BadRequestException({
                code: 'ENROLLMENT_DISCOUNT_REASON_INVALID',
              });
            return input.discountReason.trim();
          })();
    const operation = async (tx: Prisma.TransactionClient) => {
      const cycle = await tx.academicCycle.findUnique({
        where: { id: cycleId },
        include: { fee: true },
      });
      if (!cycle) throw new NotFoundException();
      if (cycle.status !== AcademicCycleStatus.ACTIVE)
        throw new ConflictException({ code: 'CYCLE_NOT_ACTIVE' });
      const student = await tx.student.findUnique({
        where: { id: studentId },
        select: { isActive: true },
      });
      if (!student || !student.isActive)
        throw new BadRequestException({ code: 'ENROLLMENT_STUDENT_REQUIRED' });
      const activeEnrollment = await tx.enrollment.findFirst({
        where: {
          studentId,
          academicCycleId: { not: cycleId },
          academicCycle: { status: AcademicCycleStatus.ACTIVE },
        },
        select: { id: true },
      });
      if (activeEnrollment)
        throw new ConflictException({
          code: 'STUDENT_ACTIVE_CYCLE_ENROLLMENT',
        });
      const group = await tx.cycleGroup.findUnique({
        where: { id: groupId },
        include: { pension: true },
      });
      if (!group || group.academicCycleId !== cycleId)
        throw new BadRequestException({ code: 'ENROLLMENT_GROUP_INVALID' });
      if (
        group.branchId !== branchId ||
        !(await tx.academicCycleBranch.findUnique({
          where: {
            academicCycleId_branchId: { academicCycleId: cycleId, branchId },
          },
        }))
      )
        throw new BadRequestException({ code: 'ENROLLMENT_BRANCH_INVALID' });
      // Preuniversity enrollments have no module charge. A legacy fee
      // relation must not block registration or affect its final amount.
      const fee =
        cycle.category === AcademicCycleCategory.SCHOOL ? cycle.fee : null;
      // Validity is a calendar date in the institution's timezone.
      const today = date(institutionToday());
      if (
        cycle.category === AcademicCycleCategory.SCHOOL &&
        (!fee ||
          fee.validFrom > today ||
          (fee.validUntil !== null && fee.validUntil < today))
      )
        throw new BadRequestException({ code: 'ENROLLMENT_FEE_UNAVAILABLE' });
      const baseAmount = fee?.amount ?? new Prisma.Decimal(0);
      if (!discountPercent.isZero() || !pensionDiscountPercent.isZero())
        throw new BadRequestException({
          code: 'ENROLLMENT_PERCENTAGE_DISCOUNT_UNSUPPORTED',
        });
      if (!group.pension)
        throw new BadRequestException({ code: 'ENROLLMENT_PENSION_REQUIRED' });
      const pensionBaseAmount = group.pension.amount;
      if (
        pensionDiscountAmount.isNegative() ||
        pensionDiscountAmount.greaterThan(pensionBaseAmount)
      )
        throw new BadRequestException({
          code: 'ENROLLMENT_PENSION_DISCOUNT_INVALID',
        });
      const pensionAmount = pensionBaseAmount.minus(pensionDiscountAmount);
      let preuniversityInstallments: number | null = null;
      let preuniversityDueRule: PreuniversityDueRule | null = null;
      if (cycle.cycleType === AcademicCycleType.SUMMER) {
        if (
          typeof input.preuniversityInstallments !== 'number' ||
          !Number.isInteger(input.preuniversityInstallments) ||
          input.preuniversityInstallments < 1 ||
          input.preuniversityInstallments > 3
        )
          throw new BadRequestException({
            code: 'ENROLLMENT_INSTALLMENTS_INVALID',
          });
        preuniversityInstallments = input.preuniversityInstallments;
        preuniversityDueRule =
          cycle.pensionDueRule ?? cycle.preuniversityDueRule;
        if (!preuniversityDueRule)
          throw new BadRequestException({
            code: 'ENROLLMENT_DUE_RULE_REQUIRED',
          });
      }
      const obligations =
        cycle.cycleType === AcademicCycleType.SUMMER
          ? (() => {
              const count = preuniversityInstallments!;
              const baseSchedule = cycleInstallmentSchedule(
                pensionBaseAmount,
                count,
                cycle.startDate,
                cycle.endDate,
                preuniversityDueRule!,
              );
              const payableSchedule = cycleInstallmentSchedule(
                pensionAmount,
                count,
                cycle.startDate,
                cycle.endDate,
                preuniversityDueRule!,
              );
              return payableSchedule.map((installment, index) => ({
                period: installment.period,
                name: `Cuota ${installment.number} de ${count}`,
                baseAmount: baseSchedule[index].amount,
                discountAmount: baseSchedule[index].amount.minus(
                  installment.amount,
                ),
                amount: installment.amount,
                dueDate: installment.dueDate,
              }));
            })()
          : cyclePeriods(cycle.startDate, cycle.endDate).map((period) => {
              const [year, month] = period.split('-').map(Number);
              const day = Math.min(
                cycle.pensionDueRule === PreuniversityDueRule.LAST_DAY
                  ? 31
                  : cycle.pensionDueRule === PreuniversityDueRule.FIFTEENTH
                    ? 15
                    : group.pension!.dueDay,
                new Date(Date.UTC(year, month, 0)).getUTCDate(),
              );
              return {
                period,
                name: group.pension!.name,
                baseAmount: pensionBaseAmount,
                discountAmount: pensionDiscountAmount,
                amount: pensionAmount,
                dueDate: new Date(
                  `${period}-${String(day).padStart(2, '0')}T00:00:00.000Z`,
                ),
              };
            });
      return tx.enrollment.create({
        data: {
          studentId,
          academicCycleId: cycleId,
          branchId,
          groupId,
          feeId: fee?.id ?? null,
          baseAmount,
          discountPercent: null,
          discountAmount: 0,
          discountReason,
          finalAmount: baseAmount,
          enrollmentFeeName: fee?.name ?? null,
          pensionName: group.pension.name,
          pensionStartDate: cycle.startDate,
          pensionEndDate: cycle.endDate,
          pensionBaseAmount,
          pensionDiscountPercent: null,
          pensionDiscountAmount,
          pensionAmount,
          pensionDueDay:
            cycle.cycleType === AcademicCycleType.ANNUAL
              ? cycle.pensionDueRule === PreuniversityDueRule.LAST_DAY
                ? 31
                : cycle.pensionDueRule === PreuniversityDueRule.FIFTEENTH
                  ? 15
                  : group.pension.dueDay
              : null,
          pensionObligations: { create: obligations },
        },
        include: enrollmentInclude,
      });
    };
    try {
      return transaction
        ? await operation(transaction)
        : await this.prisma.$transaction(operation, {
            isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
          });
    } catch (error) {
      this.rethrowConflict(error);
    }
  }
  async transfer(enrollmentId: number, body: unknown) {
    const input = bodyObject(body);
    const branchId = id(input.branchId),
      groupId = id(input.groupId);
    const reason = input.reason ? name(input.reason, 500) : null;
    const transferDate = input.transferDate
      ? date(input.transferDate)
      : date(institutionToday());
    return this.prisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<
          { id: number }[]
        >`SELECT "id" FROM "AcademicEnrollment" WHERE "id"=${enrollmentId} FOR UPDATE`;
        if (!rows.length) throw new NotFoundException();
        const enrollment = await tx.enrollment.findUniqueOrThrow({
          where: { id: enrollmentId },
          include: { payments: true },
        });
        const destination = await tx.cycleGroup.findUnique({
          where: { id: groupId },
          include: { reusableGroup: true, pension: true },
        });
        if (
          !destination ||
          destination.academicCycleId !== enrollment.academicCycleId ||
          destination.branchId !== branchId
        )
          throw new BadRequestException(
            'Group must belong to branch and cycle',
          );
        if (
          !(await tx.academicCycleBranch.findUnique({
            where: {
              academicCycleId_branchId: {
                academicCycleId: enrollment.academicCycleId,
                branchId,
              },
            },
          }))
        )
          throw new BadRequestException('Branch unavailable for cycle');
        if (enrollment.branchId === branchId && enrollment.groupId === groupId)
          throw new BadRequestException('Enrollment location unchanged');
        if (!destination.pension)
          throw new BadRequestException('Group pension required');
        const discountAmount = enrollment.pensionDiscountPercent
          ? destination.pension.amount
              .mul(enrollment.pensionDiscountPercent)
              .div(100)
              .toDecimalPlaces(2)
          : (enrollment.pensionDiscountAmount ?? new Prisma.Decimal(0));
        if (discountAmount.greaterThan(destination.pension.amount))
          throw new BadRequestException(
            'Pension discount exceeds destination pension',
          );
        const currentPeriod = transferDate.toISOString().slice(0, 7);
        const paidPeriods = new Set(
          enrollment.payments
            .filter((p) => p.paymentType === 'PENSION')
            .map((p) => p.period),
        );
        const changeable = await tx.pensionObligation.findMany({
          where: {
            enrollmentId,
            period: {
              gte: currentPeriod,
              notIn: [...paidPeriods].filter((p): p is string => !!p),
            },
          },
        });
        for (const obligation of changeable) {
          const [year, month] = obligation.period.split('-').map(Number);
          const day = Math.min(
            destination.pension.dueDay,
            new Date(Date.UTC(year, month, 0)).getUTCDate(),
          );
          await tx.pensionObligation.update({
            where: { id: obligation.id },
            data: {
              name: destination.pension.name,
              baseAmount: destination.pension.amount,
              discountAmount,
              amount: destination.pension.amount.minus(discountAmount),
              dueDate: new Date(
                `${obligation.period}-${String(day).padStart(2, '0')}T00:00:00.000Z`,
              ),
            },
          });
        }
        await tx.enrollmentTransfer.create({
          data: {
            enrollmentId,
            previousBranchId: enrollment.branchId,
            previousGroupId: enrollment.groupId,
            newBranchId: branchId,
            newGroupId: groupId,
            transferDate,
            reason,
          },
        });
        return tx.enrollment.update({
          where: { id: enrollmentId },
          data: {
            branchId,
            groupId,
            pensionName: destination.pension.name,
            pensionBaseAmount: destination.pension.amount,
            pensionDiscountAmount: discountAmount,
            pensionAmount: destination.pension.amount.minus(discountAmount),
            pensionDueDay: destination.pension.dueDay,
          },
          include: enrollmentInclude,
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }
  private rethrowConflict(error: unknown): never {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      ['P2002', 'P2003', 'P2034'].includes(error.code)
    )
      throw new ConflictException({ code: 'ENROLLMENT_ALREADY_EXISTS' });
    throw error;
  }
}
