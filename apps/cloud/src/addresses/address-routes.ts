import { API_V1_PREFIX } from '@mezon/contracts';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { type AuthenticatedAccount, IdentityError } from '../identity/identity-service.js';
import { type AddressActor, AddressError, type AddressService } from './address-service.js';

const BASE = `${API_V1_PREFIX}/addresses`;

export interface AddressRoutesDeps {
  readonly service: AddressService;
  /** Verifies the account access token (the unified account of phase 0). */
  readonly authenticate: (accessToken: string) => Promise<AuthenticatedAccount>;
  /** Searches per minute from one address; a search may cost a geocoder request. */
  readonly searchRequestsPerMinutePerIp?: number;
}

const uuid = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

/** Trimmed text; an empty string means "not given". */
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v === undefined || v === null || v === '' ? null : v));

const PointSchema = z.strictObject({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
});

export const SaveAddressRequestSchema = z.strictObject({
  label: optionalText(40),
  regionId: uuid.nullish().transform((v) => v ?? null),
  addressText: z.string().trim().min(1).max(300),
  landmarkId: uuid.nullish().transform((v) => v ?? null),
  landmarkText: optionalText(200),
  entrance: optionalText(20),
  floor: optionalText(20),
  apartment: optionalText(20),
  courierNote: optionalText(300),
  location: PointSchema.nullish().transform((v) => v ?? null),
  isDefault: z.boolean().optional(),
});

const name = z.string().trim().min(1).max(120);

export const SaveLandmarkRequestSchema = z.strictObject({
  regionId: uuid,
  name: z
    .strictObject({
      'uz-Latn': name.optional(),
      'uz-Cyrl': name.optional(),
      ru: name.optional(),
    })
    .refine((n) => Object.values(n).some((v) => v !== undefined), 'At least one name is required'),
  aliases: z.array(name).max(10).default([]),
  kind: z
    .string()
    .regex(/^[a-z][a-z0-9_]{1,39}$/)
    .default('other'),
  location: PointSchema.nullish().transform((v) => v ?? null),
  status: z.enum(['active', 'proposed', 'hidden']).optional(),
});

const LocaleSchema = z.enum(['uz-Latn', 'uz-Cyrl', 'ru']);

const SearchQuerySchema = z.strictObject({
  q: z.string().max(100),
  regionId: uuid,
  locale: LocaleSchema.optional(),
});

const ReverseQuerySchema = z.strictObject({
  lat: z.coerce.number().min(-90).max(90),
  lon: z.coerce.number().min(-180).max(180),
  regionId: uuid,
  locale: LocaleSchema.optional(),
});

const ListLandmarksQuerySchema = z.strictObject({
  regionId: uuid,
  status: z.enum(['active', 'proposed', 'hidden']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});

const IdParamsSchema = z.object({ id: uuid });

/**
 * Platform staff manage landmarks: everywhere when the membership has no region, otherwise in
 * that region only.
 */
export function toAddressActor(auth: AuthenticatedAccount): AddressActor {
  const staff = auth.memberships.filter(
    (m) => m.kind === 'platform_staff' && m.status === 'active',
  );
  const staffRegions =
    staff.length === 0
      ? null
      : staff.some((m) => m.regionId === null)
        ? ('all' as const)
        : staff.flatMap((m) => (m.regionId === null ? [] : [m.regionId as string]));
  return { accountId: auth.account.id, staffRegions };
}

class ValidationError extends Error {
  constructor(readonly details: unknown) {
    super('Validation Error');
  }
}

function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ValidationError(parsed.error.flatten());
  return parsed.data;
}

/**
 * Saved addresses of a customer, address search and the shared landmark list. Everything needs
 * a signed-in account; each part answers 404 until its setting is switched on.
 */
export function registerAddressRoutes(app: FastifyInstance, deps: AddressRoutesDeps): void {
  const { service } = deps;

  function handle<TResult>(
    fn: (actor: AddressActor, req: FastifyRequest, auth: AuthenticatedAccount) => Promise<TResult>,
  ) {
    return async (req: FastifyRequest, reply: FastifyReply): Promise<unknown> => {
      try {
        const header = req.headers.authorization;
        if (!header?.startsWith('Bearer ')) {
          throw new IdentityError('UNAUTHORIZED', 401, 'Authentication required');
        }
        const auth = await deps.authenticate(header.slice(7).trim());
        return await fn(toAddressActor(auth), req, auth);
      } catch (err) {
        if (err instanceof ValidationError) {
          return reply.code(400).send({ error: 'Validation Error', details: err.details });
        }
        if (err instanceof AddressError) {
          return reply
            .code(err.statusCode)
            .send({ error: 'Address Error', code: err.code, message: err.message });
        }
        if (err instanceof IdentityError) {
          return reply.code(err.statusCode).send({
            error: err.statusCode === 401 ? 'Unauthorized' : 'Identity Error',
            code: err.code,
            message: err.message,
          });
        }
        throw err;
      }
    };
  }

  const searchLimit = {
    config: {
      rateLimit: { max: deps.searchRequestsPerMinutePerIp ?? 60, timeWindow: '1 minute' },
    },
  };

  app.get(
    `${BASE}/saved`,
    handle(async (actor) => ({ addresses: await service.listAddresses(actor) })),
  );

  app.post(
    `${BASE}/saved`,
    handle(async (actor, req) => ({
      address: await service.createAddress(actor, parse(SaveAddressRequestSchema, req.body)),
    })),
  );

  app.put(
    `${BASE}/saved/:id`,
    handle(async (actor, req) => ({
      address: await service.updateAddress(
        actor,
        parse(IdParamsSchema, req.params).id,
        parse(SaveAddressRequestSchema, req.body),
      ),
    })),
  );

  app.post(
    `${BASE}/saved/:id/default`,
    handle(async (actor, req) => ({
      address: await service.setDefaultAddress(actor, parse(IdParamsSchema, req.params).id),
    })),
  );

  app.delete(
    `${BASE}/saved/:id`,
    handle(async (actor, req) => {
      await service.deleteAddress(actor, parse(IdParamsSchema, req.params).id);
      return { ok: true };
    }),
  );

  app.get(
    `${BASE}/search`,
    searchLimit,
    handle(async (actor, req, auth) => {
      const query = parse(SearchQuerySchema, req.query);
      return service.search(actor, {
        query: query.q,
        regionId: query.regionId,
        locale: query.locale ?? auth.account.locale,
      });
    }),
  );

  app.get(
    `${BASE}/reverse`,
    searchLimit,
    handle(async (_actor, req, auth) => {
      const query = parse(ReverseQuerySchema, req.query);
      return service.reverse({
        location: { lat: query.lat, lon: query.lon },
        regionId: query.regionId,
        locale: query.locale ?? auth.account.locale,
      });
    }),
  );

  app.get(
    `${BASE}/landmarks`,
    handle(async (actor, req) => {
      const query = parse(ListLandmarksQuerySchema, req.query);
      return {
        landmarks: await service.listLandmarks(actor, {
          regionId: query.regionId,
          status: query.status ?? null,
          limit: query.limit,
          offset: query.offset,
        }),
      };
    }),
  );

  app.post(
    `${BASE}/landmarks`,
    handle(async (actor, req) => ({
      landmark: await service.createLandmark(actor, parse(SaveLandmarkRequestSchema, req.body)),
    })),
  );

  app.put(
    `${BASE}/landmarks/:id`,
    handle(async (actor, req) => ({
      landmark: await service.updateLandmark(
        actor,
        parse(IdParamsSchema, req.params).id,
        parse(SaveLandmarkRequestSchema, req.body),
      ),
    })),
  );
}
