import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import {
  type ShopOrderDto,
  type ShopOrderStatusDto,
  DeviceShopOrdersResponseSchema,
  ShopOrderDtoSchema,
} from '@mezon/contracts';
import { DomainError } from '@mezon/domain';
import type { HubCloudService } from './cloud-service.js';

/** A cashier's step on a shop order that waits for the internet (kept across restarts). */
export interface QueuedShopOrderStep {
  readonly id: string;
  readonly orderId: string;
  readonly kind: 'status' | 'courier' | 'weights';
  readonly status?: ShopOrderStatusDto;
  readonly courier?: { readonly name: string; readonly phone?: string | null } | null;
  /** Weighed quantities (milli-units) of goods sold by measure. */
  readonly weights?: readonly { readonly lineId: string; readonly qty: string }[];
  readonly allowOver?: boolean;
  readonly createdAtMs: string;
  readonly attempts: number;
}

/** A step the cloud refused (the order changed elsewhere meanwhile): shown to the cashier. */
export interface DroppedShopOrderStep {
  readonly step: QueuedShopOrderStep;
  readonly code: string;
  readonly atMs: string;
}

interface ShopOrdersFile {
  readonly organizationId: string | null;
  readonly enabled: boolean;
  readonly pollSeconds: number;
  readonly orders: readonly ShopOrderDto[];
  readonly fetchedAtMs: string | null;
  readonly queue: readonly QueuedShopOrderStep[];
  readonly dropped: readonly DroppedShopOrderStep[];
  /** Full courier page URLs by order id (the cloud gives them once). */
  readonly courierLinks: Readonly<Record<string, string>>;
}

export interface HubShopOrderView extends ShopOrderDto {
  /** A step of the cashier on this order has not reached the cloud yet. */
  readonly pending: boolean;
  readonly courierLink: string | null;
}

export interface HubShopOrdersView {
  /** `unpaired`: the hub has no cloud; `off`: the merchant turned orders at the kassa off. */
  readonly state: 'ok' | 'unpaired' | 'off';
  /** The last fetch worked (false: showing the list from `fetchedAtMs`). */
  readonly online: boolean;
  readonly fetchedAtMs: string | null;
  readonly orders: readonly HubShopOrderView[];
  readonly pendingSteps: number;
  readonly dropped: readonly DroppedShopOrderStep[];
}

export interface HubShopOrdersServiceOptions {
  readonly cloud: Pick<HubCloudService, 'getStatus' | 'getDecryptedToken'>;
  readonly cachePath: string;
  readonly nowMs: () => bigint;
  readonly fetchFn?: typeof fetch;
  readonly logger?: { warn(obj: object, msg: string): void };
}

const EMPTY: ShopOrdersFile = {
  organizationId: null,
  enabled: true,
  pollSeconds: 20,
  orders: [],
  fetchedAtMs: null,
  queue: [],
  dropped: [],
  courierLinks: {},
};

/** Answers that mean "the cloud will never take this step": drop it and tell the cashier. */
const FINAL_REFUSALS = new Set([400, 404, 409, 422]);

/**
 * Stage 4: shop orders at the kassa. The hub asks the cloud for its branch's orders, keeps the
 * last list in a file next to the database (so the screen still works when the internet drops),
 * and queues the cashier's steps (accept, ready, handed over, cancel, courier) in the same file
 * until the cloud takes them. On a conflict the cloud's state wins and the step is shown as
 * dropped. Selling the goods is an ordinary kassa sale: the cashier loads the order into the cart.
 */
export class HubShopOrdersService {
  private readonly fetchFn: typeof fetch;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private online = false;
  private running: Promise<boolean> | null = null;

  constructor(private readonly opts: HubShopOrdersServiceOptions) {
    this.fetchFn = opts.fetchFn ?? globalThis.fetch;
  }

  private read(): ShopOrdersFile {
    try {
      const raw = JSON.parse(
        fs.readFileSync(this.opts.cachePath, 'utf8'),
      ) as Partial<ShopOrdersFile>;
      const orders = Array.isArray(raw.orders)
        ? raw.orders.flatMap((o) => {
            const p = ShopOrderDtoSchema.safeParse(o);
            return p.success ? [p.data] : [];
          })
        : [];
      return {
        ...EMPTY,
        ...raw,
        orders,
        queue: Array.isArray(raw.queue) ? raw.queue : [],
        dropped: Array.isArray(raw.dropped) ? raw.dropped : [],
        courierLinks:
          raw.courierLinks && typeof raw.courierLinks === 'object' ? raw.courierLinks : {},
      };
    } catch {
      return EMPTY;
    }
  }

  private write(file: ShopOrdersFile): void {
    const tmp = `${this.opts.cachePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(file));
    fs.renameSync(tmp, this.opts.cachePath);
  }

  private async connection(): Promise<{
    readonly url: string;
    readonly token: string;
    readonly organizationId: string;
  } | null> {
    const status = await this.opts.cloud.getStatus();
    if (status.status !== 'paired' || !status.cloudUrl || !status.organizationId) return null;
    const token = await this.opts.cloud.getDecryptedToken();
    return token ? { url: status.cloudUrl, token, organizationId: status.organizationId } : null;
  }

  /** Sends queued steps, then fetches the list. Never throws. True when the cloud answered. */
  async refresh(): Promise<boolean> {
    if (this.running) return this.running;
    this.running = this.doRefresh().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async doRefresh(): Promise<boolean> {
    try {
      const conn = await this.connection();
      if (conn === null) {
        this.online = false;
        return false;
      }
      let file = this.read();
      if (file.organizationId !== null && file.organizationId !== conn.organizationId) {
        // Paired to another organization: nothing of the old one may show or be sent.
        file = { ...EMPTY };
      }
      file = await this.flush(conn, file);
      const res = await this.fetchFn(`${conn.url}/api/v1/devices/shop-orders`, {
        headers: { authorization: `Bearer ${conn.token}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        this.online = false;
        this.write({ ...file, organizationId: conn.organizationId });
        return false;
      }
      const body = DeviceShopOrdersResponseSchema.safeParse(await res.json());
      if (!body.success) {
        this.online = false;
        return false;
      }
      const ids = new Set(body.data.orders.map((o) => o.id));
      const courierLinks = Object.fromEntries(
        Object.entries(file.courierLinks).filter(([id]) => ids.has(id)),
      );
      this.write({
        ...file,
        organizationId: conn.organizationId,
        enabled: body.data.enabled,
        pollSeconds: body.data.pollSeconds,
        orders: body.data.orders,
        fetchedAtMs: this.opts.nowMs().toString(),
        courierLinks,
      });
      this.online = true;
      return true;
    } catch (err) {
      this.online = false;
      this.opts.logger?.warn(
        { event: 'shop_orders.refresh_failed', kind: err instanceof Error ? err.name : 'unknown' },
        'Shop orders refresh failed',
      );
      return false;
    }
  }

  /** Sends the queue in order; stops at the first step the network or the server could not take. */
  private async flush(
    conn: { readonly url: string; readonly token: string },
    start: ShopOrdersFile,
  ): Promise<ShopOrdersFile> {
    let file = start;
    while (file.queue.length > 0) {
      const step = file.queue[0];
      const path = `/api/v1/devices/shop-orders/${step.orderId}/${step.kind}`;
      const payload =
        step.kind === 'status'
          ? { status: step.status }
          : step.kind === 'courier'
            ? { courier: step.courier }
            : { lines: step.weights ?? [], ...(step.allowOver ? { allowOver: true } : {}) };
      let res: Response;
      try {
        res = await this.fetchFn(`${conn.url}${path}`, {
          method: 'POST',
          headers: { authorization: `Bearer ${conn.token}`, 'content-type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(10_000),
        });
      } catch {
        const rest = file.queue.slice(1);
        file = { ...file, queue: [{ ...step, attempts: step.attempts + 1 }, ...rest] };
        break;
      }
      if (res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          order?: unknown;
          courierPath?: unknown;
        };
        const order = ShopOrderDtoSchema.safeParse(body.order);
        const links = { ...file.courierLinks };
        if (step.kind === 'courier') {
          if (typeof body.courierPath === 'string') {
            links[step.orderId] = `${conn.url}${body.courierPath}`;
          } else {
            delete links[step.orderId];
          }
        }
        file = {
          ...file,
          queue: file.queue.slice(1),
          orders: order.success
            ? file.orders.map((o) => (o.id === order.data.id ? order.data : o))
            : file.orders,
          courierLinks: links,
        };
        continue;
      }
      if (FINAL_REFUSALS.has(res.status)) {
        const body = (await res.json().catch(() => ({}))) as { code?: unknown };
        const dropped: DroppedShopOrderStep = {
          step,
          code: typeof body.code === 'string' ? body.code : `HTTP_${res.status}`,
          atMs: this.opts.nowMs().toString(),
        };
        file = {
          ...file,
          queue: file.queue.slice(1),
          dropped: [dropped, ...file.dropped].slice(0, 20),
        };
        continue;
      }
      // 401/403/5xx: keep the step and try again later.
      file = { ...file, queue: [{ ...step, attempts: step.attempts + 1 }, ...file.queue.slice(1)] };
      break;
    }
    if (file !== start) this.write(file);
    return file;
  }

  async getView(): Promise<HubShopOrdersView> {
    const status = await this.opts.cloud.getStatus();
    const file = this.read();
    const sameOrg =
      status.organizationId !== null &&
      (file.organizationId === null || file.organizationId === status.organizationId);
    if (status.status !== 'paired' || !sameOrg) {
      return {
        state: 'unpaired',
        online: false,
        fetchedAtMs: null,
        orders: [],
        pendingSteps: 0,
        dropped: [],
      };
    }
    const orders = file.orders.map((o): HubShopOrderView => {
      const steps = file.queue.filter((q) => q.orderId === o.id);
      let view: ShopOrderDto = o;
      for (const q of steps) {
        if (q.kind === 'status' && q.status) view = { ...view, status: q.status };
        if (q.kind === 'weights') {
          const w = new Map((q.weights ?? []).map((x) => [x.lineId, x.qty]));
          view = {
            ...view,
            lines: view.lines.map((l) => {
              const qty = l.id === undefined ? undefined : w.get(l.id);
              return qty === undefined
                ? l
                : { ...l, qty, weighed: true, orderedQty: l.orderedQty ?? l.qty };
            }),
          };
        }
        if (q.kind === 'courier') {
          view = {
            ...view,
            courierName: q.courier?.name ?? null,
            courierPhone: q.courier?.phone ?? null,
          };
        }
      }
      return { ...view, pending: steps.length > 0, courierLink: file.courierLinks[o.id] ?? null };
    });
    return {
      state: file.enabled ? 'ok' : 'off',
      online: this.online,
      fetchedAtMs: file.fetchedAtMs,
      orders,
      pendingSteps: file.queue.length,
      dropped: file.dropped,
    };
  }

  /** Queues the cashier's step (kept if offline) and tries to send it at once. */
  async enqueue(
    step: Pick<
      QueuedShopOrderStep,
      'orderId' | 'kind' | 'status' | 'courier' | 'weights' | 'allowOver'
    >,
  ): Promise<HubShopOrdersView> {
    const file = this.read();
    if (!file.orders.some((o) => o.id === step.orderId)) {
      throw new DomainError('ORDER_NOT_FOUND', 'Shop order not found at this kassa');
    }
    const queued: QueuedShopOrderStep = {
      ...step,
      id: randomUUID(),
      createdAtMs: this.opts.nowMs().toString(),
      attempts: 0,
    };
    this.write({ ...file, queue: [...file.queue, queued] });
    await this.refresh();
    return this.getView();
  }

  /** Forgets the refused steps after the cashier has seen them. */
  clearDropped(): void {
    const file = this.read();
    if (file.dropped.length > 0) this.write({ ...file, dropped: [] });
  }

  start(): void {
    if (this.timer) return;
    const tick = async () => {
      const ok = await this.refresh();
      const file = this.read();
      // Offline: ask less often (up to a minute) so a dead line is not hammered.
      const seconds = ok ? file.pollSeconds : Math.max(file.pollSeconds, 60);
      this.timer = setTimeout(() => void tick(), seconds * 1000);
      this.timer.unref?.();
    };
    this.timer = setTimeout(() => void tick(), 0);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
