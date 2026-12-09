import { API_V1_PREFIX, GeoPointSchema } from '@mezon/contracts';
import type {
  CloudBusinessStore,
  DeliveryOrderRow,
  DeliveryOrderStatus,
  DeliveryTransitionRow,
} from '@mezon/db-cloud';
import { type UuidV7, parseUuidV7 } from '@mezon/domain';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { CheckoutLink } from '../payments/checkout.js';
import { DeliveryOrderError, type DeliveryOrderService } from './order-service.js';
import { DELIVERY_ORDER_STATUSES, isFinalStatus, nextStatuses } from './order-states.js';

const BASE = `${API_V1_PREFIX}/admin/delivery/orders`;

const Status = z.enum(DELIVERY_ORDER_STATUSES as [DeliveryOrderStatus, ...DeliveryOrderStatus[]]);
const Tiyin = z.string().regex(/^(0|[1-9]\d{0,14})$/);
const Text = (max: number) => z.string().trim().min(1).max(max);

const ListQuery = z.strictObject({
  /** One status or several, comma separated. */
  status: z
    .string()
    .max(200)
    .transform((v) => v.split(','))
    .pipe(z.array(Status).min(1).max(9))
    .optional(),
  storeId: z.string().uuid().optional(),
  /** `createdAtMs` of the last order of the previous page. */
  before: z
    .string()
    .regex(/^\d{1,16}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

const PlaceBody = z.strictObject({
  storeId: z.string().uuid(),
  customerPhone: z.string().regex(/^\+998\d{9}$/),
  customerName: Text(120).optional(),
  /** The customer's point on the map; without it the delivery price has to be named. */
  drop: GeoPointSchema.optional(),
  dropAddress: Text(300).optional(),
  dropLandmark: Text(300).optional(),
  goodsTotalTiyin: Tiyin,
  weightG: z.number().int().min(0).max(10_000_000).optional(),
  floor: z.number().int().min(0).max(200).optional(),
  urgent: z.boolean().optional(),
  /** The merchant offers free delivery for this order. */
  merchantPays: z.boolean().optional(),
  paymentMethod: z.enum(['cash', 'payme', 'click']).optional(),
  kind: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,39}$/)
    .optional(),
});

const MoveBody = z.strictObject({
  to: Status,
  note: Text(500).optional(),
  cancelReason: z
    .string()
    .regex(/^[a-z][a-z0-9_]{0,59}$/)
    .optional(),
  prepMinutes: z.number().int().min(1).max(600).optional(),
});

/** Refusals that mean "the request itself is wrong"; the rest are a conflict with the order. */
const BAD_REQUEST = new Set([
  'NOTE_REQUIRED',
  'CANCEL_REASON_REQUIRED',
  'CANCEL_REASON_UNKNOWN',
  'PREP_TIME_REQUIRED',
  'PREP_TIME_NOT_OFFERED',
]);
const NOT_FOUND = new Set(['ORDER_NOT_FOUND', 'DELIVERY_NOT_AVAILABLE']);

function statusOf(code: string): number {
  if (NOT_FOUND.has(code)) return 404;
  if (BAD_REQUEST.has(code)) return 400;
  if (code === 'DELIVERY_FEE_UNKNOWN') return 422;
  return 409;
}

const ms = (v: bigint | null): number | null => (v === null ? null : Number(v));
const point = (lat: number | null, lon: number | null) =>
  lat === null || lon === null ? null : { lat, lon };

/** Money is tiyin as a decimal string; times are milliseconds. */
export function toDeliveryOrderDto(o: DeliveryOrderRow) {
  return {
    id: o.id,
    storeId: o.storeId,
    regionId: o.regionId,
    kind: o.kind,
    source: o.source,
    status: o.status,
    /** What the order may become next; who may do it is checked when the move is asked for. */
    nextStatuses: nextStatuses(o.status),
    statusChangedAtMs: Number(o.statusChangedAtMs),
    deadlineAtMs: ms(o.deadlineAtMs),
    shopOrderId: o.shopOrderId,
    customerName: o.customerName,
    customerPhone: o.customerPhone,
    pickup: point(o.pickupLat, o.pickupLon),
    drop: point(o.dropLat, o.dropLon),
    dropAddress: o.dropAddress,
    dropLandmark: o.dropLandmark,
    goodsTotalTiyin: o.goodsTotalTiyin.toString(),
    deliveryFeeTiyin: o.deliveryFeeTiyin.toString(),
    customerDeliveryFeeTiyin: o.customerDeliveryFeeTiyin.toString(),
    payableTiyin: (o.goodsTotalTiyin + o.customerDeliveryFeeTiyin).toString(),
    distanceM: o.distanceM,
    weightG: o.weightG,
    paymentMethod: o.paymentMethod,
    courierAccountId: o.courierAccountId,
    courierKind: o.courierKind,
    prepMinutes: o.prepMinutes,
    cancelReason: o.cancelReason,
    createdAtMs: Number(o.createdAtMs),
    updatedAtMs: Number(o.updatedAtMs),
  };
}

function toTransitionDto(t: DeliveryTransitionRow) {
  return {
    id: t.id,
    fromStatus: t.fromStatus,
    toStatus: t.toStatus,
    actorKind: t.actorKind,
    actorId: t.actorId,
    reason: t.reason,
    note: t.note,
    at: point(t.lat, t.lon),
    occurredAtMs: Number(t.occurredAtMs),
    createdAtMs: Number(t.createdAtMs),
  };
}

/**
 * The merchant's side of delivery orders (cabinet token, owner or manager):
 * - GET  /api/v1/admin/delivery/orders            list, newest first
 * - POST /api/v1/admin/delivery/orders            place an order taken by phone or at the till
 * - GET  /api/v1/admin/delivery/orders/:id        one order with its journal
 * - POST /api/v1/admin/delivery/orders/:id/move   accept, prepare, hand over, cancel
 * - GET  /api/v1/admin/delivery/orders/:id/pay-link   the Payme or Click page for the order
 * The organization always comes from the token, so a merchant reaches only its own orders.
 */
export function registerDeliveryOrderRoutes(
  app: FastifyInstance,
  o: {
    readonly requireAdminAuth: (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
    readonly orders: DeliveryOrderService;
    readonly branches: Pick<CloudBusinessStore, 'getBranch'>;
    /** The provider's payment page for an order and whether it is already paid. */
    readonly payments?: {
      link(order: DeliveryOrderRow): Promise<CheckoutLink>;
      isPaid(organizationId: UuidV7, orderId: string): Promise<boolean>;
    };
  },
): void {
  const auth = { preHandler: [o.requireAdminAuth] };
  const invalid = (reply: FastifyReply, details?: unknown) =>
    reply.code(400).send({
      error: 'VALIDATION_ERROR',
      code: 'VALIDATION_ERROR',
      message: 'Validation Error',
      ...(details === undefined ? {} : { details }),
    });
  const refused = (reply: FastifyReply, err: DeliveryOrderError) =>
    reply.code(statusOf(err.code)).send({
      error: err.code,
      code: err.code,
      message: err.code,
      ...(err.order ? { order: toDeliveryOrderDto(err.order) } : {}),
    });
  const uuid = (raw: string): UuidV7 | null => {
    try {
      return parseUuidV7(raw);
    } catch {
      return null;
    }
  };

  app.get(BASE, auth, async (req, reply) => {
    const q = ListQuery.safeParse(req.query);
    if (!q.success) return invalid(reply, q.error.flatten());
    const limit = q.data.limit ?? 50;
    const rows = await o.orders.list(req.user!.org, {
      statuses: q.data.status,
      storeId: q.data.storeId,
      beforeCreatedAtMs: q.data.before === undefined ? undefined : BigInt(q.data.before),
      limit,
    });
    const last = rows.at(-1);
    return reply.send({
      orders: rows.map(toDeliveryOrderDto),
      nextBefore: rows.length === limit && last ? last.createdAtMs.toString() : null,
    });
  });

  app.post(BASE, auth, async (req, reply) => {
    const body = PlaceBody.safeParse(req.body);
    if (!body.success) return invalid(reply, body.error.flatten());
    const user = req.user!;
    const storeId = uuid(body.data.storeId);
    const branch = storeId ? await o.branches.getBranch(user.org, storeId) : null;
    if (!storeId || !branch) {
      return reply
        .code(404)
        .send({ error: 'STORE_NOT_FOUND', code: 'STORE_NOT_FOUND', message: 'STORE_NOT_FOUND' });
    }
    try {
      const placed = await o.orders.place({
        organizationId: user.org,
        storeId,
        regionId: branch.regionId,
        kind: body.data.kind,
        source: 'cashier',
        actor: { kind: 'merchant', id: user.sub },
        customerName: body.data.customerName,
        customerPhone: body.data.customerPhone,
        // The pick-up point is the branch as its profile says, never what the client sends.
        pickup: point(branch.lat, branch.lon),
        drop: body.data.drop,
        dropAddress: body.data.dropAddress,
        dropLandmark: body.data.dropLandmark,
        goodsTotalTiyin: BigInt(body.data.goodsTotalTiyin),
        weightG: body.data.weightG,
        floor: body.data.floor,
        urgent: body.data.urgent,
        merchantPays: body.data.merchantPays,
        paymentMethod: body.data.paymentMethod,
      });
      req.log.info(
        { event: 'delivery.order_placed', orderId: placed.id, userId: user.sub },
        'Delivery order placed',
      );
      return await reply.code(201).send({ order: toDeliveryOrderDto(placed) });
    } catch (err) {
      if (err instanceof DeliveryOrderError) return refused(reply, err);
      throw err;
    }
  });

  app.get<{ Params: { id: string } }>(`${BASE}/:id`, auth, async (req, reply) => {
    const id = uuid(req.params.id);
    const order = id ? await o.orders.get(req.user!.org, id) : null;
    if (!id || !order) return refused(reply, new DeliveryOrderError('ORDER_NOT_FOUND'));
    const history = await o.orders.history(req.user!.org, id);
    return reply.send({ order: toDeliveryOrderDto(order), history: history.map(toTransitionDto) });
  });

  app.get<{ Params: { id: string } }>(`${BASE}/:id/pay-link`, auth, async (req, reply) => {
    const id = uuid(req.params.id);
    const order = id ? await o.orders.get(req.user!.org, id) : null;
    if (!id || !order) return refused(reply, new DeliveryOrderError('ORDER_NOT_FOUND'));
    const payable = (order.goodsTotalTiyin + order.customerDeliveryFeeTiyin).toString();
    if (!o.payments || order.paymentMethod === 'cash') {
      return reply.send({ status: 'cash', paid: false, payableTiyin: payable, url: null });
    }
    const [link, paid] = await Promise.all([
      o.payments.link(order),
      o.payments.isPaid(req.user!.org, id),
    ]);
    return reply.send({
      status: paid ? 'paid' : link.status,
      provider: order.paymentMethod,
      paid,
      payableTiyin: payable,
      // A paid or closed order has nothing left to pay.
      url: !paid && link.status === 'ok' && !isFinalStatus(order.status) ? link.url : null,
    });
  });

  app.post<{ Params: { id: string } }>(`${BASE}/:id/move`, auth, async (req, reply) => {
    const id = uuid(req.params.id);
    const body = MoveBody.safeParse(req.body);
    if (!id || !body.success)
      return invalid(reply, body.success ? undefined : body.error.flatten());
    const user = req.user!;
    try {
      const moved = await o.orders.move({
        organizationId: user.org,
        orderId: id,
        to: body.data.to,
        actor: { kind: 'merchant', id: user.sub },
        note: body.data.note,
        cancelReason: body.data.cancelReason,
        prepMinutes: body.data.prepMinutes,
      });
      req.log.info(
        { event: 'delivery.order_moved', orderId: id, to: moved.status, userId: user.sub },
        'Delivery order moved',
      );
      return await reply.send({ order: toDeliveryOrderDto(moved) });
    } catch (err) {
      if (err instanceof DeliveryOrderError) return refused(reply, err);
      throw err;
    }
  });
}
