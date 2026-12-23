import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { type Model, type PipelineStage, Types } from 'mongoose';
import { generatePublicReference } from '../../common/security/public-reference';
import { AppConfigService } from '../../config/app-config.service';
import { containsText, inValues, trusted } from '../../database/query-operators';
import { actorOf, type AuthenticatedUser } from '../../security/auth.types';
import { pageOf, type Paged } from '../admin/admin.dto';
import { AuditService } from '../audit/audit.service';
import { AuditLog } from '../audit/schemas/audit-log.schema';
import { Client } from '../clients/schemas/client.schema';
import { DigitalGift } from '../digital/schemas/digital-gift.schema';
import { NfcCard } from '../digital/schemas/nfc-card.schema';
import { Invitation } from '../invitations/schemas/invitation.schema';
import { Lead } from '../leads/schemas/lead.schema';
import { NotificationsService } from '../notifications/notifications.service';
import { addDays, chargesUntil, daysBetween, DUE_SOON_DAYS, isValidDay, lastMonths, localHour, localToday, monthOf, nextDueWithin, parseDay, toDay } from './billing-dates';
import type { ContractListQuery, CreateContractDto, PaymentReportQuery, RegisterPaymentDto, UpdateContractDto } from './billing.dto';
import { balanceOf, type ContractListItem, toContractListItem } from './contract-view';
import { Contract, CONTRACT_PRODUCTS, type ContractProduct, type ContractStatus } from './schemas/contract.schema';
import { ContractPayment } from './schemas/contract-payment.schema';

type Doc<T> = T & { _id: Types.ObjectId };

/** Ventana de "próximos cobros" del reporte. */
const UPCOMING_DAYS = 30;
/** Máximo de pagos que devuelve un informe (los totales siempre cuentan todos). */
const REPORT_LIMIT = 5_000;

function day(value: string, label: string): Date {
  if (!isValidDay(value)) throw new BadRequestException(`${label}: la fecha no existe.`);
  return parseDay(value);
}

/** Un registro cancelado deja libre su pedido o invitación para otro. */
const CURRENT_STATUSES: ContractStatus[] = ['active', 'paused', 'completed'];

/** Mensualidad que sigue entrando: una renta ya pagada hasta su término no suma. */
const recurringOf = (c: Contract) => (c.type === 'rental' && (!c.endDate || c.nextDueDate) ? (c.monthlyCents ?? 0) : 0);

/** Lo que se renta o se vendió: su página en el sitio y si abre. */
export interface ContractContent {
  kind: Exclude<ContractProduct, 'package'>;
  /** null = todavía no se publica. */
  path: string | null;
  live: boolean;
}

@Injectable()
export class BillingService {
  private readonly logger = new Logger(BillingService.name);

  constructor(
    @InjectModel(Contract.name) private readonly contracts: Model<Contract>,
    @InjectModel(ContractPayment.name) private readonly payments: Model<ContractPayment>,
    @InjectModel(Client.name) private readonly clients: Model<Client>,
    @InjectModel(Lead.name) private readonly leads: Model<Lead>,
    @InjectModel(Invitation.name) private readonly invitations: Model<Invitation>,
    @InjectModel(NfcCard.name) private readonly cards: Model<NfcCard>,
    @InjectModel(DigitalGift.name) private readonly gifts: Model<DigitalGift>,
    @InjectModel(AuditLog.name) private readonly auditLogs: Model<AuditLog>,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
    private readonly config: AppConfigService,
  ) {}

  // ------------------------------------------------------------------ consultas

  async list(query: ContractListQuery): Promise<Paged<ContractListItem>> {
    const { page, pageSize, skip } = pageOf(query);
    const filter: Record<string, unknown> = {};
    if (query.status) filter.status = query.status;
    if (query.type) filter.type = query.type;
    if (query.product) filter.product = query.product;
    if (query.due) {
      const today = localToday();
      filter.status = 'active';
      filter.nextDueDate =
        query.due === 'overdue'
          ? trusted({ $ne: null, $lt: parseDay(today) })
          : trusted({ $gte: parseDay(today), $lte: parseDay(addDays(today, DUE_SOON_DAYS)) });
    }
    if (query.q) {
      const matching = await this.clients
        .find({ $or: [{ name: containsText(query.q) }, { email: containsText(query.q) }, { company: containsText(query.q) }] })
        .select({ _id: 1 })
        .limit(200)
        .lean<{ _id: Types.ObjectId }[]>();
      filter.$or = [{ reference: containsText(query.q) }, { packageName: containsText(query.q) }, { client: inValues(matching.map((c) => c._id)) }];
    }

    // Próximo cobro primero; los contratos sin cobro pendiente, al final.
    const pipeline: PipelineStage[] = [
      { $match: filter },
      { $addFields: { noDue: { $cond: [{ $eq: [{ $ifNull: ['$nextDueDate', null] }, null] }, 1, 0] } } },
      { $sort: { noDue: 1, nextDueDate: 1, createdAt: -1 } },
      { $skip: skip },
      { $limit: pageSize },
    ];
    const [items, total] = await Promise.all([this.contracts.aggregate<Doc<Contract>>(pipeline), this.contracts.countDocuments(filter)]);
    return { page, pageSize, total, items: await this.withClients(items) };
  }

  async detail(id: string) {
    const contract = await this.contracts.findById(id).lean<Doc<Contract>>();
    if (!contract) throw new NotFoundException('Contrato no encontrado.');
    const [client, payments, reminders, history, content] = await Promise.all([
      this.clients.findById(contract.client).lean<Doc<Client>>(),
      this.payments.find({ contract: contract._id }).sort({ paidAt: -1, createdAt: -1 }).lean<Doc<ContractPayment>[]>(),
      this.notifications.listForContract(contract._id),
      this.auditLogs.find({ entityType: 'contract', entityId: contract._id }).sort({ createdAt: -1 }).limit(100).lean<Doc<AuditLog>[]>(),
      this.contentOf(contract),
    ]);
    return {
      ...toContractListItem(contract, client),
      client: client
        ? { id: client._id.toString(), name: client.name, company: client.company, email: client.email, phone: client.phone }
        : null,
      content,
      packageId: contract.package?.toString() ?? null,
      quoteId: contract.quote?.toString() ?? null,
      termMonths: contract.termMonths,
      remindersEnabled: contract.remindersEnabled,
      notes: contract.notes,
      payments: payments.map((p) => ({
        id: p._id.toString(),
        amountCents: p.amountCents,
        paidAt: p.paidAt,
        method: p.method,
        reference: p.reference,
        note: p.note,
        periods: p.periods,
        coveredDueDate: p.coveredDueDate,
        voided: p.voided,
        voidReason: p.voidReason,
        recordedBy: p.recordedBy,
        createdAt: p.createdAt,
      })),
      reminders,
      history: history.map((h) => ({ action: h.action, actor: h.actor.label, at: h.createdAt, after: h.after })),
      emailSimulated: this.notifications.emailSimulated,
    };
  }

  // ------------------------------------------------------------------ altas y cambios

  async create(user: AuthenticatedUser, dto: CreateContractDto) {
    const startDate = day(dto.startDate, 'Fecha de inicio');
    const source = await this.resolveSource(dto);
    const product = source.product;
    const wantedEnd = dto.endDate ?? source.endDate;
    if (dto.type === 'purchase' && dto.endDate) throw new BadRequestException('La fecha de término solo aplica a rentas.');
    const endDate = dto.type === 'rental' && wantedEnd ? day(wantedEnd, 'Fecha del evento') : null;
    if (dto.type === 'rental' && product === 'invitation' && !endDate) throw new BadRequestException('Indica la fecha del evento: la renta de la invitación termina ese día.');
    if (endDate && endDate < startDate) throw new BadRequestException('La fecha del evento no puede ser anterior al inicio de la renta.');
    if (endDate && dto.firstDueDate && day(dto.firstDueDate, 'Primer vencimiento') > endDate) throw new BadRequestException('El primer cobro no puede ser posterior al evento.');
    const client = await this.resolveClient(dto);
    const base = {
      reference: generatePublicReference('CT'),
      type: dto.type,
      status: 'active' as ContractStatus,
      product,
      order: dto.orderId ? new Types.ObjectId(dto.orderId) : undefined,
      invitation: dto.invitationId ? new Types.ObjectId(dto.invitationId) : undefined,
      client: client._id,
      package: dto.packageId ? new Types.ObjectId(dto.packageId) : undefined,
      packageName: dto.packageName,
      quote: dto.quoteId ? new Types.ObjectId(dto.quoteId) : undefined,
      startDate,
      remindersEnabled: dto.remindersEnabled ?? true,
      notes: dto.notes,
      createdBy: user.email,
    };

    let doc;
    if (dto.type === 'rental') {
      const firstDue = dto.firstDueDate ? day(dto.firstDueDate, 'Primer vencimiento') : startDate;
      doc = await this.contracts.create({
        ...base,
        monthlyCents: dto.monthlyCents,
        billingMonths: dto.billingMonths ?? 1,
        billingDay: firstDue.getUTCDate(),
        termMonths: dto.termMonths ?? 0,
        endDate,
        nextDueDate: firstDue,
      });
    } else {
      const balanceDue = dto.balanceDueDate ? day(dto.balanceDueDate, 'Fecha límite del saldo') : null;
      doc = await this.contracts.create({ ...base, totalCents: dto.totalCents, billingMonths: 1, balanceDueDate: balanceDue, nextDueDate: balanceDue });
    }

    await this.audit.record({
      action: 'contract.created',
      entityType: 'contract',
      entityId: doc._id,
      actor: actorOf(user),
      after: { reference: doc.reference, type: doc.type, product, client: client.email, packageName: doc.packageName, monthlyCents: doc.monthlyCents, totalCents: doc.totalCents },
    });
    return this.detail(doc._id.toString());
  }

  async update(user: AuthenticatedUser, id: string, dto: UpdateContractDto) {
    const contract = await this.contracts.findById(id).lean<Doc<Contract>>();
    if (!contract) throw new NotFoundException('Contrato no encontrado.');
    const isRental = contract.type === 'rental';
    if (!isRental && (dto.monthlyCents !== undefined || dto.billingMonths !== undefined)) {
      throw new BadRequestException('La mensualidad y la periodicidad solo aplican a rentas.');
    }
    if (!isRental && dto.endDate) throw new BadRequestException('La fecha de término solo aplica a rentas.');
    if (isRental && dto.totalCents !== undefined) throw new BadRequestException('El precio total solo aplica a compras.');

    const set: Record<string, unknown> = {};
    for (const key of ['status', 'packageName', 'monthlyCents', 'billingMonths', 'totalCents', 'termMonths', 'remindersEnabled', 'notes'] as const) {
      if (dto[key] !== undefined) set[key] = dto[key];
    }
    if (dto.nextDueDate !== undefined) {
      const next = dto.nextDueDate === null ? null : day(dto.nextDueDate, 'Próximo cobro');
      set.nextDueDate = next;
      if (next && isRental) set.billingDay = next.getUTCDate();
      if (!isRental) set.balanceDueDate = next;
    }
    if (isRental && dto.endDate !== undefined) {
      const end = dto.endDate === null ? null : day(dto.endDate, 'Fecha del evento');
      if (end === null && contract.product === 'invitation') throw new BadRequestException('La renta de una invitación necesita la fecha del evento.');
      if (end && end < contract.startDate) throw new BadRequestException('La fecha del evento no puede ser anterior al inicio de la renta.');
      set.endDate = end;
      // Al mover el evento cambian los cobros que faltan (si no se indicó otro próximo cobro).
      if (dto.nextDueDate === undefined) {
        const next = await this.dueForEnd(contract, end);
        set.nextDueDate = next;
        if (next && contract.status === 'completed' && dto.status === undefined) set.status = 'active';
      }
    }
    // Compra: cambiar el total puede liquidarla o reabrirla.
    if (!isRental && dto.totalCents !== undefined && dto.status === undefined) {
      const balance = dto.totalCents - contract.paidCents;
      if (balance <= 0 && contract.status === 'active') Object.assign(set, { status: 'completed', nextDueDate: null });
      if (balance > 0 && contract.status === 'completed') Object.assign(set, { status: 'active', nextDueDate: contract.balanceDueDate });
    }
    if (Object.keys(set).length === 0) return this.detail(id);

    await this.contracts.updateOne({ _id: contract._id }, { $set: set });
    // El cambio de estado se audita por separado (contract.status_changed) del resto de los campos.
    const current = contract as unknown as Record<string, unknown>;
    const { status, ...fields } = set;
    if (status !== undefined && status !== contract.status) {
      await this.audit.record({ action: 'contract.status_changed', entityType: 'contract', entityId: contract._id, actor: actorOf(user), before: { status: contract.status }, after: { status } });
    }
    if (Object.keys(fields).length > 0) {
      const before = Object.fromEntries(Object.keys(fields).map((k) => [k, current[k]]));
      await this.audit.record({ action: 'contract.updated', entityType: 'contract', entityId: contract._id, actor: actorOf(user), before, after: fields });
    }
    return this.detail(id);
  }

  // ------------------------------------------------------------------ pagos

  async registerPayment(user: AuthenticatedUser, id: string, dto: RegisterPaymentDto) {
    const contract = await this.contracts.findById(id).lean<Doc<Contract>>();
    if (!contract) throw new NotFoundException('Contrato no encontrado.');
    if (contract.status === 'cancelled') throw new BadRequestException('No se pueden registrar pagos en un contrato cancelado.');
    const paidAt = day(dto.paidAt, 'Fecha de pago');
    const isRental = contract.type === 'rental';
    const periods = isRental ? (dto.periods ?? 1) : 0;
    if (isRental && contract.endDate) {
      if (!contract.nextDueDate) throw new BadRequestException('Esta renta ya está pagada hasta el evento.');
      const left = chargesUntil(contract.nextDueDate, contract.endDate, contract.billingMonths, contract.billingDay);
      if (periods > left) throw new BadRequestException(left === 1 ? 'Solo falta un cobro hasta el evento.' : `Solo faltan ${left} cobros hasta el evento.`);
    }
    if (!isRental && dto.periods !== undefined) throw new BadRequestException('Los periodos solo aplican a rentas.');

    const payment = await this.payments.create({
      contract: contract._id,
      client: contract.client,
      contractType: contract.type,
      product: contract.product ?? 'package',
      amountCents: dto.amountCents,
      paidAt,
      method: dto.method,
      reference: dto.reference,
      note: dto.note,
      periods,
      coveredDueDate: isRental ? contract.nextDueDate : null,
      recordedBy: user.email,
    });

    const paidCents = await this.recalculatePaid(contract._id);
    const set: Record<string, unknown> = { paidCents };
    if (isRental && contract.nextDueDate) {
      set.nextDueDate = nextDueWithin(contract.nextDueDate, periods * contract.billingMonths, contract.billingDay, contract.endDate);
    }
    if (!isRental && (contract.totalCents ?? 0) - paidCents <= 0) Object.assign(set, { status: 'completed', nextDueDate: null });
    await this.contracts.updateOne({ _id: contract._id }, { $set: set });

    await this.audit.record({
      action: 'contract.payment_registered',
      entityType: 'contract',
      entityId: contract._id,
      actor: actorOf(user),
      after: { paymentId: payment._id.toString(), amountCents: dto.amountCents, paidAt: dto.paidAt, method: dto.method, periods, nextDueDate: 'nextDueDate' in set ? set.nextDueDate : contract.nextDueDate },
    });
    return this.detail(id);
  }

  /** Anula un pago. Si era el último de una renta, el vencimiento vuelve al que había cubierto. */
  async voidPayment(user: AuthenticatedUser, id: string, paymentId: string, reason: string) {
    const contract = await this.contracts.findById(id).lean<Doc<Contract>>();
    if (!contract) throw new NotFoundException('Contrato no encontrado.');
    const payment = await this.payments.findOneAndUpdate(
      { _id: paymentId, contract: contract._id, voided: false },
      { $set: { voided: true, voidReason: reason, voidedBy: user.email, voidedAt: new Date() } },
      { returnDocument: 'after' },
    );
    if (!payment) throw new BadRequestException('El pago no existe o ya estaba anulado.');

    const paidCents = await this.recalculatePaid(contract._id);
    const set: Record<string, unknown> = { paidCents };
    if (contract.type === 'rental' && payment.coveredDueDate) {
      const advanced = nextDueWithin(payment.coveredDueDate, payment.periods * contract.billingMonths, contract.billingDay, contract.endDate);
      // null = el pago había liquidado la renta hasta su término.
      if (advanced?.getTime() === contract.nextDueDate?.getTime()) {
        set.nextDueDate = payment.coveredDueDate;
        if (contract.status === 'completed') set.status = 'active';
      }
    }
    if (contract.type === 'purchase' && (contract.totalCents ?? 0) - paidCents > 0 && contract.status === 'completed') {
      Object.assign(set, { status: 'active', nextDueDate: contract.balanceDueDate });
    }
    await this.contracts.updateOne({ _id: contract._id }, { $set: set });
    await this.audit.record({
      action: 'contract.payment_voided',
      entityType: 'contract',
      entityId: contract._id,
      actor: actorOf(user),
      after: { paymentId, amountCents: payment.amountCents, reason },
    });
    return this.detail(id);
  }

  private async recalculatePaid(contractId: Types.ObjectId): Promise<number> {
    const [row] = await this.payments.aggregate<{ total: number }>([
      { $match: { contract: contractId, voided: false } },
      { $group: { _id: null, total: { $sum: '$amountCents' } } },
    ]);
    return row?.total ?? 0;
  }

  // ------------------------------------------------------------------ contenido y origen

  /** Activa o pausa la página de lo que se renta, sin tocar el contrato ni sus pagos. */
  async setContent(user: AuthenticatedUser, id: string, live: boolean) {
    const contract = await this.contracts.findById(id).lean<Doc<Contract>>();
    if (!contract) throw new NotFoundException('Contrato no encontrado.');
    let matched = 0;
    if (contract.product === 'nfc_card' && contract.order) {
      matched = (await this.cards.updateOne({ order: contract.order }, { $set: { status: live ? 'published' : 'paused' } })).matchedCount;
      if (!matched) throw new BadRequestException('La tarjeta todavía no se publica: publícala desde su pedido.');
    } else if (contract.product === 'invitation' && contract.invitation) {
      matched = (await this.invitations.updateOne({ _id: contract.invitation }, { $set: { status: live ? 'published' : 'draft' } })).matchedCount;
      if (!matched) throw new BadRequestException('La invitación ya no existe.');
    }
    if (!matched) throw new BadRequestException('Este registro no tiene una página que se pueda pausar.');
    await this.audit.record({ action: live ? 'contract.content_activated' : 'contract.content_paused', entityType: 'contract', entityId: contract._id, actor: actorOf(user) });
    return this.detail(id);
  }

  /** Renta o compra vigente (la más reciente no cancelada) de cada pedido o invitación, para sus listas. */
  async forSources(kind: 'order' | 'invitation', ids: Types.ObjectId[]): Promise<Map<string, ContractListItem>> {
    const list = await this.contracts.find({ [kind]: inValues(ids), status: inValues(CURRENT_STATUSES) }).sort({ createdAt: 1 }).lean<Doc<Contract>[]>();
    return new Map(list.map((c) => [c[kind]!.toString(), toContractListItem(c, null)]));
  }

  /** Cambió la fecha del evento de una invitación: su renta vigente termina ese nuevo día. */
  async moveEvent(user: AuthenticatedUser, invitationId: Types.ObjectId, eventDate: string): Promise<void> {
    const contract = (await this.forSources('invitation', [invitationId])).get(invitationId.toString());
    if (contract?.type === 'rental') await this.update(user, contract.id, { endDate: eventDate });
  }

  private async contentOf(contract: Doc<Contract>): Promise<ContractContent | null> {
    if (contract.product === 'invitation' && contract.invitation) {
      const found = await this.invitations.findById(contract.invitation).select({ slug: 1, status: 1 }).lean<Doc<Invitation>>();
      return found ? { kind: 'invitation', path: `/i/${found.slug}`, live: found.status === 'published' } : null;
    }
    if (contract.product === 'nfc_card' && contract.order) {
      const found = await this.cards.findOne({ order: contract.order }).select({ slug: 1, status: 1 }).lean<Doc<NfcCard>>();
      return { kind: 'nfc_card', path: found ? `/t/${found.slug}` : null, live: found?.status === 'published' };
    }
    if (contract.product === 'digital_gift' && contract.order) {
      const found = await this.gifts.findOne({ order: contract.order }).select({ slug: 1 }).lean<Doc<DigitalGift>>();
      return { kind: 'digital_gift', path: found ? `/d/${found.slug}` : null, live: Boolean(found) };
    }
    return null;
  }

  /** Producto y término según el pedido o la invitación; cada uno lleva un solo registro vigente. */
  private async resolveSource(dto: CreateContractDto): Promise<{ product: ContractProduct; endDate?: string }> {
    if (dto.orderId && dto.invitationId) throw new BadRequestException('Elige un pedido o una invitación, no ambos.');
    if (!dto.orderId && !dto.invitationId) return { product: dto.product ?? 'package' };
    let result: { product: ContractProduct; endDate?: string };
    if (dto.orderId) {
      const lead = await this.leads.findOne({ _id: dto.orderId, source: 'digital_order' }).lean<Doc<Lead>>();
      if (!lead?.digitalOrder) throw new BadRequestException('El pedido no existe.');
      result = { product: lead.digitalOrder.kind };
    } else {
      const invitation = await this.invitations.findById(dto.invitationId).lean<Doc<Invitation>>();
      if (!invitation) throw new BadRequestException('La invitación no existe.');
      result = { product: 'invitation', endDate: (invitation.gala ?? invitation.content)?.fecha };
    }
    const source = dto.orderId ? { order: new Types.ObjectId(dto.orderId) } : { invitation: new Types.ObjectId(dto.invitationId) };
    const current = await this.contracts.findOne({ ...source, status: inValues(CURRENT_STATUSES) }).lean<Doc<Contract>>();
    if (current) throw new ConflictException(`Ya tiene un registro vigente: ${current.reference}.`);
    return result;
  }

  /** Próximo cobro si la renta termina en `end`: sigue después de lo último pagado. */
  private async dueForEnd(contract: Doc<Contract>, end: Date | null): Promise<Date | null> {
    const last = await this.payments.findOne({ contract: contract._id, voided: false, coveredDueDate: trusted({ $ne: null }) }).sort({ coveredDueDate: -1 }).lean<Doc<ContractPayment>>();
    if (last?.coveredDueDate) return nextDueWithin(last.coveredDueDate, last.periods * contract.billingMonths, contract.billingDay, end);
    return contract.nextDueDate;
  }

  /** Rentas con término: al pasar su fecha y sin cobros pendientes, quedan completadas. Con adeudo siguen vencidas. */
  async completeEnded(now = new Date()): Promise<number> {
    const ended = await this.contracts
      .find({ type: 'rental', status: 'active', nextDueDate: null, endDate: trusted({ $ne: null, $lt: parseDay(localToday(now)) }) })
      .select({ _id: 1 })
      .lean<{ _id: Types.ObjectId }[]>();
    for (const { _id } of ended) {
      const done = await this.contracts.updateOne({ _id, status: 'active', nextDueDate: null }, { $set: { status: 'completed' } });
      if (done.modifiedCount) {
        await this.audit.record({ action: 'contract.status_changed', entityType: 'contract', entityId: _id, actor: { type: 'system', label: 'Sistema' }, before: { status: 'active' }, after: { status: 'completed' } });
      }
    }
    return ended.length;
  }

  // ------------------------------------------------------------------ recordatorios

  /** Recordatorio inmediato al cliente, solicitado desde el panel. */
  async remindNow(user: AuthenticatedUser, id: string) {
    const contract = await this.contracts.findById(id).lean<Doc<Contract>>();
    if (!contract) throw new NotFoundException('Contrato no encontrado.');
    if (contract.status !== 'active' || !contract.nextDueDate) throw new BadRequestException('El contrato no tiene un cobro pendiente.');
    const client = await this.clients.findById(contract.client).lean<Doc<Client>>();
    if (!client) throw new BadRequestException('El contrato no tiene un cliente válido.');
    // El envío manual se respeta aunque los recordatorios automáticos estén desactivados (no los reactiva).
    await this.notifications.enqueue({
      channel: 'email',
      kind: 'payment_reminder',
      recipient: client.email,
      contract: contract._id,
      dueDate: contract.nextDueDate,
      idempotencyKey: `manual:reminder:${randomUUID()}`,
      requestedBy: user.email,
    });
    await this.audit.record({ action: 'contract.reminder_requested', entityType: 'contract', entityId: contract._id, actor: actorOf(user), after: { dueDate: toDay(contract.nextDueDate) } });
    return this.detail(id);
  }

  /**
   * Encola los recordatorios del día (idempotente: se puede ejecutar cada hora). No hace nada antes
   * de BILLING_REMINDER_HOUR. Devuelve cuántos recordatorios a clientes encoló (incluye ya existentes).
   */
  async runReminders(now = new Date()): Promise<{ clientReminders: number; digest: boolean }> {
    if (localHour(now) < this.config.get('BILLING_REMINDER_HOUR')) return { clientReminders: 0, digest: false };
    const today = localToday(now);
    const before = this.config.get('BILLING_REMINDER_DAYS_BEFORE');
    const after = this.config.get('BILLING_REMINDER_DAYS_AFTER');
    const contracts = await this.contracts
      .find({ status: 'active', remindersEnabled: true, nextDueDate: trusted({ $ne: null }) })
      .lean<Doc<Contract>[]>();
    const clients = await this.clients.find({ _id: inValues(contracts.map((c) => c.client)) }).lean<Doc<Client>[]>();
    const clientById = new Map(clients.map((c) => [c._id.toString(), c]));

    let clientReminders = 0;
    let pendingForAdmin = false;
    for (const contract of contracts) {
      const dueDay = toDay(contract.nextDueDate!);
      const days = daysBetween(today, dueDay);
      if (days <= DUE_SOON_DAYS) pendingForAdmin = true;
      const applies = days >= 0 ? before.includes(days) : after.includes(-days);
      const client = clientById.get(contract.client.toString());
      if (!applies || !client) continue;
      await this.notifications.enqueue({
        channel: 'email',
        kind: 'payment_reminder',
        recipient: client.email,
        contract: contract._id,
        dueDate: contract.nextDueDate!,
        idempotencyKey: `reminder:${contract._id.toString()}:${dueDay}:${days}`,
        requestedBy: 'system',
      });
      clientReminders += 1;
    }

    const adminEmail = this.config.get('EMAIL_ADMIN_NOTIFY');
    const digest = Boolean(adminEmail && pendingForAdmin);
    if (digest) {
      await this.notifications.enqueue({ channel: 'email', kind: 'admin_billing_digest', recipient: adminEmail!, idempotencyKey: `billing-digest:${today}`, requestedBy: 'system' });
    }
    if (clientReminders > 0 || digest) this.logger.log(`Recordatorios de cobranza del ${today}: ${clientReminders} a clientes${digest ? ' + resumen al administrador' : ''}.`);
    return { clientReminders, digest };
  }

  // ------------------------------------------------------------------ reportes

  async summary(months = 12) {
    const now = new Date();
    await this.completeEnded(now);
    const today = localToday(now);
    const monthKeys = lastMonths(today, months);
    const thisMonth = monthKeys.at(-1)!;
    const lastMonth = lastMonths(today, 2)[0]!;
    const firstMonth = months >= 2 ? monthKeys[0]! : lastMonth;

    const [active, payments] = await Promise.all([
      this.contracts.find({ status: 'active' }).lean<Doc<Contract>[]>(),
      this.payments.find({ voided: false, paidAt: trusted({ $gte: parseDay(`${firstMonth}-01`) }) }).select({ amountCents: 1, paidAt: 1, contractType: 1, product: 1 }).lean<Doc<ContractPayment>[]>(),
    ]);
    const items = await this.withClients(active, now);

    const income = new Map(monthKeys.map((m) => [m, { month: m, rentalCents: 0, purchaseCents: 0 }]));
    const collected = new Map<string, number>();
    const products = new Map(
      CONTRACT_PRODUCTS.map((product) => [product, { product, active: 0, monthlyRecurringCents: 0, overdueCents: 0, collectedThisMonthCents: 0, collectedPeriodCents: 0 }]),
    );
    for (const p of payments) {
      const key = monthOf(p.paidAt);
      collected.set(key, (collected.get(key) ?? 0) + p.amountCents);
      const bucket = income.get(key);
      if (bucket) bucket[p.contractType === 'rental' ? 'rentalCents' : 'purchaseCents'] += p.amountCents;
      const row = products.get(p.product ?? 'package')!;
      if (bucket) row.collectedPeriodCents += p.amountCents;
      if (key === thisMonth) row.collectedThisMonthCents += p.amountCents;
    }
    for (const c of active) {
      const row = products.get(c.product ?? 'package')!;
      row.active += 1;
      row.monthlyRecurringCents += recurringOf(c);
    }
    for (const c of items) if (c.dueState === 'overdue') products.get(c.product)!.overdueCents += c.chargeCents ?? 0;

    const sum = (list: ContractListItem[]) => list.reduce((acc, c) => acc + (c.chargeCents ?? 0), 0);
    const overdue = items.filter((c) => c.dueState === 'overdue').sort((a, b) => a.daysUntilDue! - b.daysUntilDue!);
    const dueSoon = items.filter((c) => c.dueState === 'due_soon');
    const upcoming = items.filter((c) => c.daysUntilDue !== null && c.daysUntilDue >= 0 && c.daysUntilDue <= UPCOMING_DAYS).sort((a, b) => a.daysUntilDue! - b.daysUntilDue!);
    const rentals = active.filter((c) => c.type === 'rental');
    const purchases = active.filter((c) => c.type === 'purchase');

    return {
      activeRentals: rentals.length,
      monthlyRecurringCents: rentals.reduce((acc, c) => acc + recurringOf(c), 0),
      overdue: { count: overdue.length, amountCents: sum(overdue) },
      dueSoon: { count: dueSoon.length, amountCents: sum(dueSoon) },
      collectedThisMonthCents: collected.get(thisMonth) ?? 0,
      collectedLastMonthCents: collected.get(lastMonth) ?? 0,
      outstandingPurchasesCents: purchases.reduce((acc, c) => acc + (balanceOf(c) ?? 0), 0),
      activePurchases: purchases.length,
      expectedNext30DaysCents: sum(upcoming),
      incomeByMonth: [...income.values()],
      byProduct: [...products.values()],
      overdueContracts: overdue.slice(0, 10),
      upcomingContracts: upcoming.slice(0, 10),
    };
  }

  /** Pagos cobrados (no anulados) en un periodo; sin fechas, el mes en curso. */
  async paymentReport(query: PaymentReportQuery) {
    const today = localToday();
    const to = query.to ?? today;
    const from = query.from ?? `${to.slice(0, 7)}-01`;
    const range = { $gte: day(from, 'Desde'), $lte: day(to, 'Hasta') };
    if (range.$gte > range.$lte) throw new BadRequestException('La fecha inicial no puede ser posterior a la final.');
    const filter = { voided: false, paidAt: trusted(range), ...(query.product ? { product: query.product } : {}) };
    const match = { $match: { voided: false, paidAt: range, ...(query.product ? { product: query.product } : {}) } };
    const [list, groups] = await Promise.all([
      this.payments.find(filter).sort({ paidAt: -1, createdAt: -1 }).limit(REPORT_LIMIT).lean<Doc<ContractPayment>[]>(),
      this.payments.aggregate<{ _id: { product: ContractProduct | null; method: ContractPayment['method'] }; count: number; cents: number }>([
        match,
        { $group: { _id: { product: '$product', method: '$method' }, count: { $sum: 1 }, cents: { $sum: '$amountCents' } } },
      ]),
    ]);
    const [contracts, clients] = await Promise.all([
      this.contracts.find({ _id: inValues(list.map((p) => p.contract)) }).select({ reference: 1, packageName: 1 }).lean<Doc<Contract>[]>(),
      this.clients.find({ _id: inValues(list.map((p) => p.client)) }).select({ name: 1, company: 1 }).lean<Doc<Client>[]>(),
    ]);
    const contractById = new Map(contracts.map((c) => [c._id.toString(), c]));
    const clientById = new Map(clients.map((c) => [c._id.toString(), c]));
    const totals = <K extends string>(keyOf: (g: (typeof groups)[number]) => K) => {
      const map = new Map<K, { key: K; count: number; amountCents: number }>();
      for (const g of groups) {
        const key = keyOf(g);
        const row = map.get(key) ?? { key, count: 0, amountCents: 0 };
        row.count += g.count;
        row.amountCents += g.cents;
        map.set(key, row);
      }
      return [...map.values()].sort((a, b) => b.amountCents - a.amountCents);
    };
    const count = groups.reduce((acc, g) => acc + g.count, 0);
    return {
      from,
      to,
      count,
      totalCents: groups.reduce((acc, g) => acc + g.cents, 0),
      byProduct: totals((g) => g._id.product ?? 'package'),
      byMethod: totals((g) => g._id.method),
      truncated: count > list.length,
      items: list.map((p) => ({
        id: p._id.toString(),
        contractId: p.contract.toString(),
        reference: contractById.get(p.contract.toString())?.reference ?? '',
        concept: contractById.get(p.contract.toString())?.packageName ?? '',
        client: clientById.get(p.client.toString())?.name ?? '',
        product: p.product ?? 'package',
        type: p.contractType,
        amountCents: p.amountCents,
        paidAt: p.paidAt,
        method: p.method,
        paymentReference: p.reference ?? '',
      })),
    };
  }

  // ------------------------------------------------------------------ auxiliares

  private async withClients(contracts: Doc<Contract>[], now = new Date()): Promise<ContractListItem[]> {
    const clients = await this.clients.find({ _id: inValues(contracts.map((c) => c.client)) }).lean<Doc<Client>[]>();
    const byId = new Map(clients.map((c) => [c._id.toString(), c]));
    return contracts.map((c) => toContractListItem(c, byId.get(c.client.toString()), now));
  }

  /** Cliente existente o nuevo; un correo ya registrado reutiliza el cliente (sin sobrescribir sus datos). */
  private async resolveClient(dto: CreateContractDto): Promise<Doc<Client>> {
    if (dto.newClient) {
      const email = dto.newClient.email.toLowerCase();
      const existing = await this.clients.findOne({ email }).lean<Doc<Client>>();
      if (existing) return existing;
      const created = await this.clients.create({ email, name: dto.newClient.name, phone: dto.newClient.phone, company: dto.newClient.company });
      return created.toObject();
    }
    const client = await this.clients.findById(dto.clientId).lean<Doc<Client>>();
    if (!client) throw new BadRequestException('El cliente no existe.');
    return client;
  }
}

