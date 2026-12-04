import { z } from 'zod';
import { defineSetting } from '../settings/registry.js';

const STAFF_GROUP = 'Xodimlar ishi';

/**
 * How staff work is measured. The numbers are the starting targets from the specification; none
 * of them is a decision, so each one is a setting. Empty pay rates mean "only keep the count".
 */
export const STAFF_WORK_SETTINGS = {
  idleMinutes: defineSetting({
    key: 'staff.shift.idle_minutes',
    group: STAFF_GROUP,
    title: "Smenada harakatsizlik belgisi qo'yiladigan vaqt (daqiqa)",
    schema: z.number().int().min(1).max(240),
    defaultValue: 15,
    scopes: [],
  }),
  longShiftHours: defineSetting({
    key: 'staff.shift.long_hours',
    group: STAFF_GROUP,
    title: 'Smena shuncha soatdan oshsa, yopilmagan deb belgilanadi',
    schema: z.number().int().min(1).max(48),
    defaultValue: 12,
    scopes: [],
  }),
  firstResponseMinutes: defineSetting({
    key: 'staff.kpi.first_response_minutes',
    group: STAFF_GROUP,
    title: 'Murojaatga birinchi javob maqsadi (daqiqa)',
    schema: z.number().int().min(1).max(1440),
    defaultValue: 5,
    scopes: [],
  }),
  resolveHoursNormal: defineSetting({
    key: 'staff.kpi.resolve_hours_normal',
    group: STAFF_GROUP,
    title: 'Oddiy murojaatni hal qilish maqsadi (soat)',
    schema: z.number().int().min(1).max(720),
    defaultValue: 24,
    scopes: [],
  }),
  resolveHoursUrgent: defineSetting({
    key: 'staff.kpi.resolve_hours_urgent',
    group: STAFF_GROUP,
    title: 'Shoshilinch murojaatni hal qilish maqsadi (soat)',
    schema: z.number().int().min(1).max(168),
    defaultValue: 1,
    scopes: [],
  }),
  reopenDays: defineSetting({
    key: 'staff.kpi.reopen_days',
    group: STAFF_GROUP,
    title: 'Yopilgan murojaat shuncha kun ichida qayta ochilsa, hisobga olinadi',
    schema: z.number().int().min(1).max(60),
    defaultValue: 3,
    scopes: [],
  }),
  actionsPerHourLimit: defineSetting({
    key: 'staff.load.actions_per_hour_limit',
    group: STAFF_GROUP,
    title: 'Bir xodimga soatiga ish soni chegarasi (oshsa, xodim yetishmaydi)',
    schema: z.number().int().min(1).max(1000),
    defaultValue: 12,
    scopes: [],
  }),
} as const;
