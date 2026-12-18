import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  AcademicCycleCategory,
  AcademicCycleStatus,
  AcademicCycleType,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { DashboardDto } from './dashboard.types';
import {
  accountStatus,
  institutionToday,
  obligations,
} from '../payments/obligations';
import { aggregateAdminDashboard, paginate } from './admin-dashboard';
import { overdueStudentsWorkbook } from './dashboard-overdue-export';
import {
  paymentControlWorkbook,
  type PaymentControlExportColumn,
  type PaymentControlExportRow,
} from './payment-control-export';

@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  private async filters(input: {
    branchId?: number;
    cycleId?: number;
    groupId?: number;
  }) {
    const cycles = await this.prisma.academicCycle.findMany({
      orderBy: [{ startDate: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        name: true,
        status: true,
        category: true,
        cycleType: true,
        startDate: true,
        endDate: true,
      },
    });
    if (input.cycleId !== undefined && !cycles.some((cycle) => cycle.id === input.cycleId))
      throw new NotFoundException('Cycle not found');
    const selectedCycleId =
      input.cycleId ??
      cycles.find((cycle) => cycle.status === AcademicCycleStatus.ACTIVE)?.id ??
      cycles[0]?.id;
    const cycleIds = selectedCycleId === undefined ? [] : [selectedCycleId];
    const branches = cycleIds.length
      ? await this.prisma.branch.findMany({
          where: { cycles: { some: { academicCycleId: cycleIds[0] } } },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          select: { id: true, name: true },
        })
      : [];
    const branch =
      input.branchId === undefined
        ? null
        : branches.find((item) => item.id === input.branchId);
    if (input.branchId !== undefined && !branch)
      throw new NotFoundException('Branch not found for cycle');
    const cycleGroups = cycleIds.length
      ? await this.prisma.cycleGroup.findMany({
          where: {
            academicCycleId: { in: cycleIds },
            ...(branch ? { branchId: branch.id } : {}),
          },
          orderBy: { reusableGroup: { name: 'asc' } },
          select: {
            reusableGroup: { select: { id: true, name: true } },
            branch: { select: { id: true, name: true } },
          },
        })
      : [];
    const groupOptions = [
      ...new Map(
        cycleGroups.map((item) => [item.reusableGroup.id, item.reusableGroup]),
      ).values(),
    ];
    if (
      input.groupId !== undefined &&
      !groupOptions.some((group) => group.id === input.groupId)
    )
      throw new NotFoundException('Group not found for selection');
    return {
      branches,
      branch,
      cycles,
      selectedCycleId,
      cycleIds,
      groups: groupOptions,
      groupId: input.groupId,
      assignments: cycleGroups,
    };
  }

  private enrollmentWhere(
    filters: Awaited<ReturnType<DashboardService['filters']>>,
  ) {
    return {
      academicCycleId: { in: filters.cycleIds },
      ...(filters.branch ? { branchId: filters.branch.id } : {}),
      ...(filters.groupId === undefined
        ? {}
        : { group: { reusableGroupId: filters.groupId } }),
    };
  }

  private enrollmentFinancialSelect() {
    return {
      id: true,
      finalAmount: true,
      enrollmentFeeName: true,
      pensionName: true,
      baseAmount: true,
      discountAmount: true,
      pensionStartDate: true,
      pensionEndDate: true,
      pensionBaseAmount: true,
      pensionDiscountAmount: true,
      pensionAmount: true,
      pensionDueDay: true,
      academicCycle: {
        select: {
          id: true,
          name: true,
          category: true,
          cycleType: true,
          startDate: true,
          endDate: true,
        },
      },
      pensionObligations: { orderBy: { period: 'asc' } },
      payments: {
        select: {
          id: true,
          amount: true,
          paymentType: true,
          period: true,
          paymentDate: true,
          paymentMethod: true,
        },
      },
    } as const;
  }

  async getAdminDashboard(
    input: { branchId?: number; cycleId?: number; groupId?: number } = {},
  ) {
    const today = institutionToday();
    const filters = await this.filters(input);
    const metadata = {
      branches: filters.branches,
      selectedBranchId: filters.branch?.id ?? null,
      cycles: filters.cycles.map(({ id, name, status }) => ({
        id,
        name,
        status,
      })),
      selectedCycleId: filters.selectedCycleId ?? null,
      groups: filters.groups,
      selectedGroupId: input.groupId ?? null,
    };
    if (!filters.cycleIds.length)
      return { ...metadata, dashboard: null };
    const enrollments = await this.prisma.enrollment.findMany({
      where: this.enrollmentWhere(filters),
      select: {
        ...this.enrollmentFinancialSelect(),
        studentId: true,
        branch: { select: { id: true, name: true } },
        group: {
          select: { reusableGroup: { select: { id: true, name: true } } },
        },
      },
    });
    const selectedCycles = filters.cycles.filter((cycle) =>
      filters.cycleIds.includes(cycle.id),
    );
    const startDate = new Date(
      Math.min(...selectedCycles.map((cycle) => cycle.startDate.getTime())),
    );
    const endDate = new Date(
      Math.max(...selectedCycles.map((cycle) => cycle.endDate.getTime())),
    );
    const aggregate = aggregateAdminDashboard(
      {
        id: selectedCycles[0].id,
        name: selectedCycles[0].name,
        category: selectedCycles[0].category,
        startDate,
        endDate,
        enrollments,
        branches: filters.branch ? [filters.branch] : filters.branches,
        groupAssignments: filters.assignments
          .filter(
            (assignment) =>
              filters.groupId === undefined ||
              assignment.reusableGroup.id === filters.groupId,
          )
          .map((assignment) => ({
            branch: assignment.branch,
            group: assignment.reusableGroup,
          })),
      },
      today,
    );
    return { ...metadata, dashboard: aggregate };
  }

  async payments(input: {
    branchId?: number;
    cycleId?: number;
    groupId?: number;
    page: number;
    search: string;
  }) {
    return this.studentFinancialRows(input, { status: 'PAID' });
  }

  async debtors(input: {
    branchId?: number;
    cycleId?: number;
    groupId?: number;
    page: number;
    search: string;
  }) {
    return this.studentFinancialRows(input, { status: 'OVERDUE' });
  }

  async pending(input: {
    branchId?: number;
    cycleId?: number;
    groupId?: number;
    page: number;
    search: string;
  }) {
    return this.studentFinancialRows(input, { status: 'PENDING' });
  }

  async pensionControl(input: {
    branchId?: number;
    cycleId?: number;
    groupId?: number;
    page: number;
  }) {
    if (input.page < 1) throw new BadRequestException('Invalid page');
    const filters = await this.filters(input);
    const cycle = filters.cycles.find(
      (item) => item.id === filters.selectedCycleId,
    );
    if (!cycle || !filters.cycleIds.length)
      return {
        columns: [],
        items: [],
        page: 1,
        pageSize: 10,
        total: 0,
        totalPages: 0,
      };
    const enrollments = await this.prisma.enrollment.findMany({
      where: this.enrollmentWhere(filters),
      select: {
        ...this.enrollmentFinancialSelect(),
        student: { select: { id: true, fullName: true, dni: true } },
      },
      orderBy: [{ student: { fullName: 'asc' } }, { studentId: 'asc' }],
    });
    const annualPeriods = new Set<string>();
    let summerInstallments = 0;
    const rows = enrollments.map((enrollment) => {
      const charges = obligations(enrollment);
      const displayed = charges.filter(
        (charge) =>
          charge.paymentType === 'PENSION' ||
          cycle.category === AcademicCycleCategory.SCHOOL,
      );
      const pensions = displayed.filter(
        (charge) => charge.paymentType === 'PENSION',
      );
      if (cycle.cycleType === AcademicCycleType.ANNUAL)
        pensions.forEach((charge) => {
          if (charge.period) annualPeriods.add(charge.period);
        });
      else summerInstallments = Math.max(summerInstallments, pensions.length);
      const cells = displayed.map((charge) => ({
        key:
          charge.paymentType === 'ENROLLMENT'
            ? 'MODULE'
            : cycle.cycleType === AcademicCycleType.SUMMER
              ? `INSTALLMENT:${pensions.indexOf(charge) + 1}`
              : `PENSION:${charge.period}`,
        amountDue: charge.amountDue.toFixed(2),
        amountPaid: charge.amountPaid.toFixed(2),
        balance: charge.balance.toFixed(2),
        status: charge.status,
      }));
      const totalDue = charges.reduce(
        (sum, charge) => sum.plus(charge.amountDue),
        new Prisma.Decimal(0),
      );
      const totalPaid = charges.reduce(
        (sum, charge) => sum.plus(charge.amountPaid),
        new Prisma.Decimal(0),
      );
      return {
        enrollmentId: enrollment.id,
        student: enrollment.student,
        cells,
        totalDue: totalDue.toFixed(2),
        totalPaid: totalPaid.toFixed(2),
        balance: totalDue.minus(totalPaid).toFixed(2),
      };
    });
    const columns = [
      ...(cycle.category === AcademicCycleCategory.SCHOOL
        ? [{ key: 'MODULE', type: 'MODULE' as const, period: null }]
        : []),
      ...(cycle.cycleType === AcademicCycleType.ANNUAL
        ? [...annualPeriods].sort().map((period) => ({
            key: `PENSION:${period}`,
            type: 'PENSION' as const,
            period,
          }))
        : Array.from({ length: summerInstallments }, (_, index) => ({
            key: `INSTALLMENT:${index + 1}`,
            type: 'INSTALLMENT' as const,
            period: null,
            number: index + 1,
          }))),
    ];
    const pageSize = 10;
    return {
      columns,
      items: paginate(rows, input.page, pageSize),
      page: input.page,
      pageSize,
      total: rows.length,
      totalPages: Math.ceil(rows.length / pageSize),
    };
  }

  async pensionControlExport(input: {
    branchId?: number;
    cycleId?: number;
    groupId?: number;
  }) {
    const filters = await this.filters(input);
    const cycle = filters.cycles.find(
      (item) => item.id === filters.selectedCycleId,
    );
    if (!cycle || !filters.cycleIds.length)
      return paymentControlWorkbook(this.exportTextColumns(), []);
    const enrollments = await this.prisma.enrollment.findMany({
      where: this.enrollmentWhere(filters),
      select: {
        ...this.enrollmentFinancialSelect(),
        student: {
          select: {
            id: true,
            dni: true,
            firstName: true,
            lastName: true,
            birthDate: true,
            gender: true,
            representativeName: true,
            relationship: true,
            relationshipOther: true,
            representativeDocumentType: true,
            representativeDocumentNumber: true,
            primaryPhone: true,
            secondaryPhone: true,
          },
        },
        branch: { select: { name: true } },
        group: { select: { reusableGroup: { select: { name: true } } } },
      },
      orderBy: [{ student: { fullName: 'asc' } }, { studentId: 'asc' }],
    });
    const pensionColumns = new Map<
      string,
      { key: string; label: string; order: number }
    >();
    const prepared = enrollments.map((enrollment) => {
      const charges = obligations(enrollment);
      const pensions = charges.filter(
        (charge) => charge.paymentType === 'PENSION',
      );
      pensions.forEach((charge, index) => {
        const key =
          cycle.cycleType === AcademicCycleType.SUMMER
            ? `installment_${index + 1}`
            : `pension_${charge.period}`;
        pensionColumns.set(key, {
          key,
          label:
            cycle.cycleType === AcademicCycleType.SUMMER
              ? `Cuota ${index + 1}`
              : this.periodLabel(charge.period ?? ''),
          order:
            cycle.cycleType === AcademicCycleType.SUMMER
              ? index
              : Number((charge.period ?? '').replace('-', '')),
        });
      });
      return { enrollment, charges, pensions };
    });
    const dynamic = [...pensionColumns.values()].sort(
      (left, right) => left.order - right.order,
    );
    const columns: PaymentControlExportColumn[] = [
      ...this.exportTextColumns(),
      ...this.obligationExportColumns('module', 'Módulo'),
      ...dynamic.flatMap((column) =>
        this.obligationExportColumns(column.key, column.label, true),
      ),
      { key: 'cycleTotal', group: 'Resumen financiero', label: 'Total del ciclo', width: 18, kind: 'money' },
      { key: 'totalPaid', group: 'Resumen financiero', label: 'Total pagado', width: 18, kind: 'money' },
      { key: 'balance', group: 'Resumen financiero', label: 'Saldo restante', width: 18, kind: 'money' },
      { key: 'overdueBalance', group: 'Resumen financiero', label: 'Saldo vencido', width: 18, kind: 'money' },
      { key: 'financialStatus', group: 'Resumen financiero', label: 'Estado financiero', width: 20, kind: 'text' },
    ];
    const today = institutionToday();
    const rows: PaymentControlExportRow[] = prepared.map(
      ({ enrollment, charges, pensions }) => {
        const student = enrollment.student;
        const row: PaymentControlExportRow = {
          dni: student.dni,
          firstName: student.firstName,
          lastName: student.lastName,
          birthDate: student.birthDate,
          gender: this.genderLabel(student.gender),
          representativeName: student.representativeName,
          relationship: this.relationshipLabel(student.relationship),
          relationshipOther: student.relationshipOther,
          representativeDocumentType: student.representativeDocumentType,
          representativeDocumentNumber: student.representativeDocumentNumber,
          primaryPhone: student.primaryPhone,
          secondaryPhone: student.secondaryPhone,
          cycle: enrollment.academicCycle.name,
          cycleType:
            cycle.cycleType === AcademicCycleType.ANNUAL ? 'Anual' : 'Verano',
          category:
            cycle.category === AcademicCycleCategory.SCHOOL
              ? 'Escolar'
              : 'Preuniversitario',
          branch: enrollment.branch.name,
          group: enrollment.group.reusableGroup.name,
        };
        if (cycle.category === AcademicCycleCategory.SCHOOL)
          this.assignExportObligation(row, 'module', charges[0]);
        pensions.forEach((charge, index) => {
          const key =
            cycle.cycleType === AcademicCycleType.SUMMER
              ? `installment_${index + 1}`
              : `pension_${charge.period}`;
          this.assignExportObligation(row, key, charge, true);
        });
        const totalDue = charges.reduce(
          (sum, charge) => sum.plus(charge.amountDue),
          new Prisma.Decimal(0),
        );
        const totalPaid = charges.reduce(
          (sum, charge) => sum.plus(charge.amountPaid),
          new Prisma.Decimal(0),
        );
        const overdueBalance = charges
          .filter(
            (charge) =>
              charge.balance.greaterThan(0) &&
              charge.dueDate !== null &&
              charge.dueDate < today,
          )
          .reduce(
            (sum, charge) => sum.plus(charge.balance),
            new Prisma.Decimal(0),
          );
        row.cycleTotal = Number(totalDue.toFixed(2));
        row.totalPaid = Number(totalPaid.toFixed(2));
        row.balance = Number(totalDue.minus(totalPaid).toFixed(2));
        row.overdueBalance = Number(overdueBalance.toFixed(2));
        row.financialStatus = this.financialStatusLabel(
          accountStatus(charges, today) ?? 'PAID',
        );
        return row;
      },
    );
    return paymentControlWorkbook(columns, rows);
  }

  private exportTextColumns(): PaymentControlExportColumn[] {
    return [
      { key: 'dni', group: 'Estudiante', label: 'DNI', width: 14, kind: 'text' },
      { key: 'firstName', group: 'Estudiante', label: 'Nombres', width: 24, kind: 'text' },
      { key: 'lastName', group: 'Estudiante', label: 'Apellidos', width: 24, kind: 'text' },
      { key: 'birthDate', group: 'Estudiante', label: 'Fecha de nacimiento', width: 18, kind: 'date' },
      { key: 'gender', group: 'Estudiante', label: 'Género', width: 14, kind: 'text' },
      { key: 'representativeName', group: 'Apoderado', label: 'Nombre completo', width: 28, kind: 'text' },
      { key: 'relationship', group: 'Apoderado', label: 'Parentesco', width: 16, kind: 'text' },
      { key: 'relationshipOther', group: 'Apoderado', label: 'Parentesco personalizado', width: 22, kind: 'text' },
      { key: 'representativeDocumentType', group: 'Apoderado', label: 'Tipo de documento', width: 18, kind: 'text' },
      { key: 'representativeDocumentNumber', group: 'Apoderado', label: 'Número de documento', width: 20, kind: 'text' },
      { key: 'primaryPhone', group: 'Apoderado', label: 'Teléfono principal (WhatsApp)', width: 24, kind: 'text' },
      { key: 'secondaryPhone', group: 'Apoderado', label: 'Teléfono secundario', width: 20, kind: 'text' },
      { key: 'cycle', group: 'Información académica', label: 'Ciclo académico', width: 24, kind: 'text' },
      { key: 'cycleType', group: 'Información académica', label: 'Tipo de proyecto', width: 16, kind: 'text' },
      { key: 'category', group: 'Información académica', label: 'Categoría académica', width: 20, kind: 'text' },
      { key: 'branch', group: 'Información académica', label: 'Sede', width: 20, kind: 'text' },
      { key: 'group', group: 'Información académica', label: 'Grupo', width: 20, kind: 'text' },
    ];
  }

  private obligationExportColumns(
    key: string,
    label: string,
    includeDetails = false,
  ): PaymentControlExportColumn[] {
    return [
      { key: `${key}_original`, group: label, label: 'Monto', width: 16, kind: 'money' },
      { key: `${key}_discount`, group: label, label: 'Descuento', width: 16, kind: 'money' },
      { key: `${key}_total`, group: label, label: 'Total', width: 16, kind: 'money' },
      { key: `${key}_paid`, group: label, label: 'Pagado', width: 16, kind: 'money' },
      { key: `${key}_balance`, group: label, label: 'Saldo', width: 16, kind: 'money' },
      ...(includeDetails
        ? [
            { key: `${key}_dueDate`, group: label, label: 'Vencimiento', width: 17, kind: 'date' as const },
            { key: `${key}_status`, group: label, label: 'Estado', width: 16, kind: 'text' as const },
          ]
        : []),
    ];
  }

  private assignExportObligation(
    row: PaymentControlExportRow,
    key: string,
    charge: ReturnType<typeof obligations>[number],
    includeDetails = false,
  ) {
    row[`${key}_original`] = Number(charge.originalAmount.toFixed(2));
    row[`${key}_discount`] = Number(charge.discountAmount.toFixed(2));
    row[`${key}_total`] = Number(charge.amountDue.toFixed(2));
    row[`${key}_paid`] = Number(charge.amountPaid.toFixed(2));
    row[`${key}_balance`] = Number(charge.balance.toFixed(2));
    if (includeDetails) {
      row[`${key}_dueDate`] = charge.dueDate
        ? new Date(`${charge.dueDate}T00:00:00.000Z`)
        : null;
      row[`${key}_status`] = this.obligationStatusLabel(charge.status);
    }
  }

  private periodLabel(period: string) {
    const [year, month] = period.split('-').map(Number);
    const label = new Intl.DateTimeFormat('es-PE', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(Date.UTC(year, month - 1, 1)));
    return label.charAt(0).toLocaleUpperCase('es') + label.slice(1);
  }

  private genderLabel(value: string) {
    const labels: Record<string, string> = {
      MALE: 'Masculino',
      FEMALE: 'Femenino',
      OTHER: 'Otro',
    };
    return labels[value] ?? value;
  }

  private relationshipLabel(value: string) {
    const labels: Record<string, string> = {
      FATHER: 'Padre',
      MOTHER: 'Madre',
      OTHER: 'Otro',
    };
    return labels[value] ?? value;
  }

  private obligationStatusLabel(value: string) {
    const labels: Record<string, string> = {
      PAID: 'Pagado',
      PARTIAL: 'Parcial',
      PENDING: 'Pendiente',
      OVERDUE: 'Moroso',
    };
    return labels[value] ?? value;
  }

  private financialStatusLabel(value: string) {
    const labels: Record<string, string> = {
      PAID: 'Al día',
      PENDING: 'Pendiente',
      OVERDUE: 'Moroso',
    };
    return labels[value] ?? value;
  }

  async overdueExport(input: {
    branchId?: number;
    cycleId?: number;
    groupId?: number;
    search: string;
  }) {
    const filters = await this.filters(input);
    if (!filters.cycleIds.length)
      return overdueStudentsWorkbook([]);
    const search = input.search.trim();
    const enrollments = await this.prisma.enrollment.findMany({
      where: {
        ...this.enrollmentWhere(filters),
        ...(search
          ? {
              student: {
                OR: [
                  {
                    fullName: {
                      contains: search,
                      mode: 'insensitive' as const,
                    },
                  },
                  { dni: { contains: search } },
                ],
              },
            }
          : {}),
      },
      select: {
        ...this.enrollmentFinancialSelect(),
        studentId: true,
        student: {
          select: {
            fullName: true,
            dni: true,
            representativeName: true,
            relationship: true,
            relationshipOther: true,
            primaryPhone: true,
          },
        },
        branch: { select: { name: true } },
        group: { select: { reusableGroup: { select: { name: true } } } },
      },
    });
    const today = institutionToday();
    const relationship = (value: string, other: string | null) =>
      value === 'OTHER'
        ? (other ?? '')
        : ({ FATHER: 'Padre', MOTHER: 'Madre', GUARDIAN: 'Apoderado' }[value] ??
          value);
    const unique = new Map<
      number,
      Parameters<typeof overdueStudentsWorkbook>[0][number]
    >();
    for (const enrollment of enrollments) {
      const charges = obligations(enrollment, today);
      if (accountStatus(charges, today) !== 'OVERDUE') continue;
      const unpaid = charges.filter((charge) => charge.balance.greaterThan(0));
      const overdue = unpaid.filter(
        (charge) => charge.dueDate !== null && charge.dueDate < today,
      );
      const nextDueDate =
        unpaid
          .flatMap((charge) => (charge.dueDate ? [charge.dueDate] : []))
          .sort()[0] ?? null;
      unique.set(enrollment.studentId, {
        studentId: enrollment.studentId,
        studentName: enrollment.student.fullName,
        dni: enrollment.student.dni,
        branch: enrollment.branch.name,
        cycle: enrollment.academicCycle.name,
        group: enrollment.group.reusableGroup.name,
        representativeName: enrollment.student.representativeName ?? '',
        relationship: relationship(
          enrollment.student.relationship,
          enrollment.student.relationshipOther,
        ),
        whatsapp: enrollment.student.primaryPhone?.trim() || '',
        outstandingBalance: Number(
          unpaid
            .reduce(
              (sum, charge) => sum.plus(charge.balance),
              new Prisma.Decimal(0),
            )
            .toFixed(2),
        ),
        overdueBalance: Number(
          overdue
            .reduce(
              (sum, charge) => sum.plus(charge.balance),
              new Prisma.Decimal(0),
            )
            .toFixed(2),
        ),
        overdueInstallments: overdue.length,
        nextDueDate,
      });
    }
    return overdueStudentsWorkbook([...unique.values()]);
  }

  private async studentFinancialRows(
    input: {
      branchId?: number;
      cycleId?: number;
      groupId?: number;
      page: number;
      search: string;
    },
    selection: { status: 'PAID' | 'PENDING' | 'OVERDUE' },
  ) {
    if (input.page < 1) throw new BadRequestException('Invalid page');
    const filters = await this.filters(input);
    if (!filters.cycleIds.length)
      return { items: [], page: 1, pageSize: 20, total: 0, totalPages: 0 };
    const search = input.search.trim();
    const enrollments = await this.prisma.enrollment.findMany({
      where: {
        ...this.enrollmentWhere(filters),
        ...(search
          ? {
              student: {
                OR: [
                  {
                    fullName: {
                      contains: search,
                      mode: 'insensitive' as const,
                    },
                  },
                  { dni: { contains: search } },
                ],
              },
            }
          : {}),
      },
      select: {
        ...this.enrollmentFinancialSelect(),
        student: { select: { id: true, fullName: true, dni: true } },
        group: { select: { reusableGroup: { select: { name: true } } } },
      },
    });
    const today = institutionToday();
    const rows = enrollments
      .flatMap((enrollment) => {
        const charges = obligations(enrollment, today);
        const status = accountStatus(charges, today) ?? 'PAID';
        const matchesSelection = status === selection.status;
        if (!matchesSelection) return [];
        const totalPaid = charges.reduce(
          (sum, charge) => sum.plus(charge.amountPaid),
          new Prisma.Decimal(0),
        );
        const outstandingBalance = charges.reduce(
          (sum, charge) => sum.plus(charge.balance),
          new Prisma.Decimal(0),
        );
        return [
          {
            enrollmentId: enrollment.id,
            studentId: enrollment.student.id,
            student: enrollment.student,
            group: enrollment.group.reusableGroup.name,
            totalPaid: totalPaid.toFixed(2),
            outstandingBalance: outstandingBalance.toFixed(2),
            status,
          },
        ];
      })
      .sort(
        (left, right) =>
          Number(right.outstandingBalance) - Number(left.outstandingBalance),
      );
    const pageSize = 20,
      total = rows.length;
    return {
      items: paginate(rows, input.page, pageSize),
      page: input.page,
      pageSize,
      total,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  async debtorDetail(
    enrollmentId: number,
    input: { branchId?: number; cycleId?: number; groupId?: number },
  ) {
    const filters = await this.filters(input);
    if (!filters.cycleIds.length)
      throw new NotFoundException();
    const enrollment = await this.prisma.enrollment.findFirst({
      where: { id: enrollmentId, ...this.enrollmentWhere(filters) },
      select: {
        ...this.enrollmentFinancialSelect(),
        branch: { select: { name: true } },
        group: { select: { reusableGroup: { select: { name: true } } } },
        student: {
          select: {
            fullName: true,
            dni: true,
            representativeName: true,
            relationship: true,
            relationshipOther: true,
            primaryPhone: true,
          },
        },
      },
    });
    if (!enrollment) throw new NotFoundException();
    const today = institutionToday();
    const charges = obligations(enrollment, today);
    const unpaid = charges.filter((charge) => charge.balance.greaterThan(0));
    const total = unpaid.reduce(
      (sum, charge) => sum.plus(charge.balance),
      new Prisma.Decimal(0),
    );
    const overdue = unpaid.filter(
      (charge) => charge.dueDate !== null && charge.dueDate < today,
    );
    const overdueTotal = overdue.reduce(
      (sum, charge) => sum.plus(charge.balance),
      new Prisma.Decimal(0),
    );
    const totalPaid = charges.reduce(
      (sum, charge) => sum.plus(charge.amountPaid),
      new Prisma.Decimal(0),
    );
    return {
      enrollmentId: enrollment.id,
      student: enrollment.student,
      branch: enrollment.branch.name,
      cycle: enrollment.academicCycle.name,
      group: enrollment.group.reusableGroup.name,
      totalPaid: totalPaid.toFixed(2),
      totalOwed: total.toFixed(2),
      overdueBalance: overdueTotal.toFixed(2),
      status: accountStatus(charges, today) ?? 'PAID',
      asOfDate: today,
      installments: charges.map((charge) => ({
        paymentType: charge.paymentType,
        period: charge.period,
        name:
          charge.name ??
          (charge.paymentType === 'ENROLLMENT'
            ? enrollment.enrollmentFeeName
            : enrollment.pensionName),
        dueDate: charge.dueDate,
        amountDue: charge.amountDue.toFixed(2),
        amountPaid: charge.amountPaid.toFixed(2),
        balance: charge.balance.toFixed(2),
        status: charge.status,
        overdue:
          charge.balance.greaterThan(0) &&
          charge.dueDate !== null &&
          charge.dueDate < today,
      })),
      payments: enrollment.payments
        .sort((a, b) => b.paymentDate.getTime() - a.paymentDate.getTime())
        .map((payment) => ({
          id: payment.id,
          date: payment.paymentDate.toISOString().slice(0, 10),
          amount: payment.amount.toFixed(2),
          paymentType: payment.paymentType,
          period: payment.period,
          method: payment.paymentMethod,
        })),
    };
  }

  async studentFinancialDetail(
    studentId: number,
    input: { cycleId: number; branchId?: number; groupId?: number },
  ) {
    const enrollment = await this.prisma.enrollment.findFirst({
      where: {
        studentId,
        academicCycleId: input.cycleId,
        ...(input.branchId === undefined ? {} : { branchId: input.branchId }),
        ...(input.groupId === undefined
          ? {}
          : { group: { reusableGroupId: input.groupId } }),
      },
      select: { id: true, branchId: true },
    });
    if (!enrollment) throw new NotFoundException();
    return this.debtorDetail(enrollment.id, {
      cycleId: input.cycleId,
      branchId: input.branchId ?? enrollment.branchId,
      groupId: input.groupId,
    });
  }

  async getDashboard(): Promise<DashboardDto> {
    const student = await this.prisma.student.findFirst({
      where: { fullName: 'Carlos Sánchez' },
      include: {
        enrollments: {
          include: {
            course: true,
          },
        },
      },
    });

    if (!student) {
      throw new Error('Student not found');
    }

    const courses = student.enrollments.map((enrollment) => ({
      id: enrollment.course.id,
      name: enrollment.course.name,
      teacher: enrollment.course.teacher,
      progress: enrollment.progress,
      image: enrollment.course.image,
    }));

    const pendingTasks = await this.prisma.task.findMany({
      where: { status: 'pending' },
      orderBy: { dueAt: 'asc' },
      include: { course: true },
      take: 4,
    });

    const nextClass = courses[0] ?? {
      name: 'Sin clases',
      teacher: '',
      progress: 0,
      image: '',
      id: 0,
    };
    const nextClassDate = pendingTasks[0]?.dueAt ?? new Date();

    const recentActivity = await this.prisma.activity.findMany({
      where: { studentId: student.id },
      orderBy: { createdAt: 'desc' },
      include: { course: true },
      take: 4,
    });

    return {
      student: {
        id: student.id,
        name: student.fullName,
        initials: student.initials,
      },
      summary: {
        activeCourses: courses.length,
        pendingTasks: pendingTasks.length,
        nextClass: {
          course: nextClass.name,
          startsAt: nextClassDate.toISOString(),
        },
      },
      courses,
      upcomingTasks: pendingTasks.map((task) => ({
        id: task.id,
        title: task.title,
        course: task.course.name,
        dueAt: task.dueAt.toISOString(),
      })),
      recentActivity: recentActivity.map((item) => ({
        id: item.id,
        title: item.title,
        course: item.course?.name ?? 'General',
        createdAt: item.createdAt.toISOString(),
      })),
    };
  }
}
