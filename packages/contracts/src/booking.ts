import { z } from 'zod';
import { ShopPhoneSchema } from './shop.js';

/**
 * Stage 7: services and booking. Money in tiyin as strings, times in epoch ms as strings,
 * dates as YYYY-MM-DD (Tashkent), hours as minutes after midnight.
 */

export const BookingStatusSchema = z.enum(['new', 'confirmed', 'done', 'no_show', 'cancelled']);
export type BookingStatusDto = z.infer<typeof BookingStatusSchema>;

export const BookingResourceKindSchema = z.enum(['staff', 'place']);

const DateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const MsSchema = z.string().regex(/^\d{1,16}$/);
const MoneySchema = z.string().regex(/^\d{1,15}$/);

/** One working interval [from, to) in minutes. */
const DayIntervalSchema = z
  .tuple([z.number().int().min(0).max(1439), z.number().int().min(1).max(1440)])
  .refine(([a, b]) => b > a, 'End after start');

export const WeeklyHoursSchema = z
  .array(z.array(DayIntervalSchema).max(6))
  .length(7)
  .refine(
    (week) =>
      week.every((day) => {
        const sorted = [...day].sort((x, y) => x[0] - y[0]);
        return sorted.every((iv, i) => i === 0 || iv[0] >= (sorted[i - 1]?.[1] ?? 0));
      }),
    'Intervals of a day must not overlap',
  );

export const BookingResourceSchema = z.object({
  id: z.string(),
  storeId: z.string(),
  name: z.string(),
  kind: BookingResourceKindSchema,
  capacity: z.number().int(),
  weeklyHours: z.array(z.array(z.tuple([z.number(), z.number()]))),
  daysOff: z.array(z.string()),
  isActive: z.boolean(),
  sortOrder: z.number().int(),
});
export type BookingResourceDto = z.infer<typeof BookingResourceSchema>;

export const SaveBookingResourceRequestSchema = z.strictObject({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(80),
  kind: BookingResourceKindSchema,
  capacity: z.number().int().min(1).max(500),
  weeklyHours: WeeklyHoursSchema,
  daysOff: z.array(DateSchema).max(366),
  isActive: z.boolean(),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
});
export type SaveBookingResourceRequestDto = z.input<typeof SaveBookingResourceRequestSchema>;

export const BookingServiceSchema = z.object({
  id: z.string(),
  name: z.string(),
  about: z.string().nullable(),
  durationMin: z.number().int(),
  bufferMin: z.number().int(),
  price: MoneySchema,
  resourceIds: z.array(z.string()),
  isActive: z.boolean(),
  sortOrder: z.number().int(),
});
export type BookingServiceDto = z.infer<typeof BookingServiceSchema>;

export const SaveBookingServiceRequestSchema = z.strictObject({
  id: z.string().uuid().optional(),
  name: z.string().trim().min(1).max(80),
  about: z.string().trim().max(500).optional(),
  durationMin: z.number().int().min(5).max(1440),
  bufferMin: z.number().int().min(0).max(600),
  price: MoneySchema,
  resourceIds: z.array(z.string().uuid()).max(100),
  isActive: z.boolean(),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
});
export type SaveBookingServiceRequestDto = z.input<typeof SaveBookingServiceRequestSchema>;

export const BookingSetupResponseSchema = z.object({
  services: z.array(BookingServiceSchema),
  resources: z.array(BookingResourceSchema),
});
export type BookingSetupResponseDto = z.infer<typeof BookingSetupResponseSchema>;

export const BookingSchema = z.object({
  id: z.string(),
  bookingNo: z.number().int(),
  serviceId: z.string(),
  resourceId: z.string(),
  serviceName: z.string(),
  resourceName: z.string(),
  startsAtMs: MsSchema,
  endsAtMs: MsSchema,
  customerName: z.string(),
  customerPhone: z.string(),
  note: z.string().nullable(),
  status: BookingStatusSchema,
  price: MoneySchema,
  channel: z.enum(['online', 'cabinet']),
  createdAtMs: MsSchema,
});
export type BookingDto = z.infer<typeof BookingSchema>;

export const BookingsResponseSchema = z.object({ bookings: z.array(BookingSchema) });
export type BookingsResponseDto = z.infer<typeof BookingsResponseSchema>;

/** What the public booking page shows before a slot is picked. */
export const PublicBookingInfoSchema = z.object({
  shopTitle: z.string(),
  shopPhone: z.string().nullable(),
  address: z.string().nullable(),
  services: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      about: z.string().nullable(),
      durationMin: z.number().int(),
      price: MoneySchema,
      resourceIds: z.array(z.string()),
    }),
  ),
  resources: z.array(
    z.object({ id: z.string(), name: z.string(), kind: BookingResourceKindSchema }),
  ),
  /** Whether the customer may pick the master / place, or the shop assigns one. */
  chooseResource: z.boolean(),
  horizonDays: z.number().int(),
  /** Today in Tashkent, so the page and the server agree on dates. */
  today: DateSchema,
});
export type PublicBookingInfoDto = z.infer<typeof PublicBookingInfoSchema>;

export const PublicBookingSlotsResponseSchema = z.object({
  date: DateSchema,
  /** Free start times; each with the resources free then. */
  slots: z.array(z.object({ startMs: MsSchema, resourceIds: z.array(z.string()) })),
});
export type PublicBookingSlotsResponseDto = z.infer<typeof PublicBookingSlotsResponseSchema>;

export const CreatePublicBookingRequestSchema = z.strictObject({
  serviceId: z.string().uuid(),
  resourceId: z.string().uuid().optional(),
  startMs: MsSchema,
  customerName: z.string().trim().min(2).max(80),
  customerPhone: ShopPhoneSchema,
  note: z.string().trim().max(500).optional(),
});
export type CreatePublicBookingRequestDto = z.input<typeof CreatePublicBookingRequestSchema>;

export const CreatePublicBookingResponseSchema = z.object({
  booking: BookingSchema,
  /** The customer's link to see or cancel the booking: `/bron/<slug>/<id>?t=`. */
  path: z.string(),
});
export type CreatePublicBookingResponseDto = z.infer<typeof CreatePublicBookingResponseSchema>;

export const PublicBookingResponseSchema = z.object({
  booking: BookingSchema,
  /** The customer can still cancel online (before the shop's cut-off). */
  canCancel: z.boolean(),
  shopTitle: z.string(),
  shopPhone: z.string().nullable(),
});
export type PublicBookingResponseDto = z.infer<typeof PublicBookingResponseSchema>;

/** Staff enter a booking taken by phone; `force` books outside hours or over capacity. */
export const CreateCabinetBookingRequestSchema = z.strictObject({
  serviceId: z.string().uuid(),
  resourceId: z.string().uuid().optional(),
  startMs: MsSchema,
  customerName: z.string().trim().min(2).max(80),
  customerPhone: ShopPhoneSchema,
  note: z.string().trim().max(500).optional(),
  force: z.boolean().optional(),
});
export type CreateCabinetBookingRequestDto = z.input<typeof CreateCabinetBookingRequestSchema>;

export const SetBookingStatusRequestSchema = z.strictObject({ status: BookingStatusSchema });
