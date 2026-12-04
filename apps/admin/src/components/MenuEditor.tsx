import type { ShopModifierGroupDto, ShopProductMenuDto } from '@mezon/contracts';
import { t } from '@mezon/i18n';
import React, { useState } from 'react';
import { adminApi } from '../api-client.js';
import { describeApiError, parseSomToTiyin } from '../utils/format.js';

/** "HH:MM" ↔ minutes after midnight; empty = all day. */
export function timeToMinutes(text: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 24 || min > 59 || (h === 24 && min > 0)) return null;
  return h * 60 + min;
}

export function minutesToTime(min: number | null): string {
  if (min === null) return '';
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}

/** A stable short id from a name ("Katta pishloq" → "katta-pishloq-2"), unique among `taken`. */
export function slugId(name: string, taken: ReadonlySet<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/[ʻʼ'’‘`]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 30) || 'x';
  let id = base;
  for (let i = 2; taken.has(id); i += 1) id = `${base}-${i}`;
  return id;
}

interface OptionDraft {
  id: string;
  name: string;
  price: string;
  available: boolean;
}
interface GroupDraft {
  id: string;
  name: string;
  min: number;
  max: number;
  options: OptionDraft[];
}

const som = (tiyin: string) => (BigInt(tiyin) / 100n).toString();

/**
 * Stage 5: a dish's menu card in the cabinet: modifier groups (size, extras, sauce) with extra
 * prices, the hours it is served and how long the kitchen needs. Empty card = a plain product.
 */
export const MenuEditor: React.FC<{
  readonly productId: string;
  readonly menu: ShopProductMenuDto | null;
  readonly onSaved: (menu: ShopProductMenuDto) => void;
}> = ({ productId, menu, onSaved }) => {
  const [groups, setGroups] = useState<GroupDraft[]>(() =>
    (menu?.modifierGroups ?? []).map((g) => ({
      ...g,
      options: g.options.map((o) => ({ ...o, price: som(o.price) })),
    })),
  );
  const [from, setFrom] = useState(minutesToTime(menu?.availableFromMin ?? null));
  const [to, setTo] = useState(minutesToTime(menu?.availableToMin ?? null));
  const [prep, setPrep] = useState(menu?.prepMinutes == null ? '' : String(menu.prepMinutes));
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const editGroup = (i: number, patch: Partial<GroupDraft>) =>
    setGroups((gs) => gs.map((g, j) => (j === i ? { ...g, ...patch } : g)));
  const editOption = (gi: number, oi: number, patch: Partial<OptionDraft>) =>
    setGroups((gs) =>
      gs.map((g, j) =>
        j === gi
          ? { ...g, options: g.options.map((o, k) => (k === oi ? { ...o, ...patch } : o)) }
          : g,
      ),
    );
  const allOptionIds = () => new Set(groups.flatMap((g) => g.options.map((o) => o.id)));

  const save = async () => {
    setError(null);
    setSaved(false);
    const fromMin = from.trim() === '' ? null : timeToMinutes(from);
    const toMin = to.trim() === '' ? null : timeToMinutes(to);
    if ((from.trim() !== '' && fromMin === null) || (to.trim() !== '' && toMin === null)) {
      setError(t('admin.menu.badTime'));
      return;
    }
    if ((fromMin === null) !== (toMin === null)) {
      setError(t('admin.menu.bothTimes'));
      return;
    }
    const modifierGroups: ShopModifierGroupDto[] = [];
    for (const g of groups) {
      const options = [];
      for (const o of g.options) {
        const price = o.price.trim() === '' ? '0' : parseSomToTiyin(o.price);
        if (price === null || o.name.trim() === '') {
          setError(t('admin.menu.badOption'));
          return;
        }
        options.push({ id: o.id, name: o.name.trim(), price, available: o.available });
      }
      if (g.name.trim() === '' || options.length === 0 || g.min > g.max) {
        setError(t('admin.menu.badGroup'));
        return;
      }
      modifierGroups.push({ id: g.id, name: g.name.trim(), min: g.min, max: g.max, options });
    }
    const body: ShopProductMenuDto = {
      modifierGroups,
      availableFromMin: fromMin === 1440 ? 0 : fromMin,
      availableToMin: toMin,
      prepMinutes: prep.trim() === '' ? null : Math.max(0, Math.min(1440, Number(prep) || 0)),
    };
    try {
      await adminApi.saveShopMenu(productId, body);
      setSaved(true);
      onSaved(body);
    } catch (err) {
      setError(describeApiError(err));
    }
  };

  const input = 'rounded-lg border border-slate-200 px-2 py-1 text-sm';
  return (
    <div className="flex flex-col gap-3 rounded-xl bg-slate-50 p-4" data-testid="menu-editor">
      <div className="flex flex-wrap items-end gap-3 text-sm">
        <label className="flex flex-col gap-1">
          {t('admin.menu.from')}
          <input
            className={`${input} w-24`}
            placeholder={t('admin.menu.timeHint')}
            value={from}
            onChange={(e) => setFrom(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1">
          {t('admin.menu.to')}
          <input
            className={`${input} w-24`}
            placeholder={t('admin.menu.timeHint')}
            value={to}
            onChange={(e) => setTo(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1">
          {t('admin.menu.prep')}
          <input
            className={`${input} w-24`}
            inputMode="numeric"
            value={prep}
            onChange={(e) => setPrep(e.target.value)}
          />
        </label>
      </div>
      {groups.map((g, gi) => (
        <fieldset
          key={g.id}
          className="flex flex-col gap-2 rounded-lg bg-white p-3 ring-1 ring-slate-200"
        >
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <input
              className={`${input} w-44`}
              placeholder={t('admin.menu.groupName')}
              value={g.name}
              onChange={(e) => editGroup(gi, { name: e.target.value })}
            />
            <label className="flex items-center gap-1">
              {t('admin.menu.min')}
              <input
                className={`${input} w-14`}
                type="number"
                min={0}
                max={20}
                value={g.min}
                onChange={(e) => editGroup(gi, { min: Number(e.target.value) })}
              />
            </label>
            <label className="flex items-center gap-1">
              {t('admin.menu.max')}
              <input
                className={`${input} w-14`}
                type="number"
                min={1}
                max={20}
                value={g.max}
                onChange={(e) => editGroup(gi, { max: Number(e.target.value) })}
              />
            </label>
            <button
              type="button"
              className="btn btn-soft"
              onClick={() => setGroups((gs) => gs.filter((_, j) => j !== gi))}
            >
              {t('admin.menu.removeGroup')}
            </button>
          </div>
          {g.options.map((o, oi) => (
            <div key={o.id} className="flex flex-wrap items-center gap-2 text-sm">
              <input
                className={`${input} w-44`}
                placeholder={t('admin.menu.optionName')}
                value={o.name}
                onChange={(e) => editOption(gi, oi, { name: e.target.value })}
              />
              <input
                className={`${input} w-28`}
                inputMode="numeric"
                placeholder={t('admin.menu.optionPrice')}
                value={o.price}
                onChange={(e) => editOption(gi, oi, { price: e.target.value })}
              />
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={o.available}
                  onChange={(e) => editOption(gi, oi, { available: e.target.checked })}
                />
                {t('admin.menu.available')}
              </label>
              <button
                type="button"
                className="text-slate-400 hover:text-red-600"
                aria-label={t('admin.menu.removeOption')}
                onClick={() => editGroup(gi, { options: g.options.filter((_, k) => k !== oi) })}
              >
                ×
              </button>
            </div>
          ))}
          <button
            type="button"
            className="btn btn-soft w-fit"
            onClick={() =>
              editGroup(gi, {
                options: [
                  ...g.options,
                  {
                    id: slugId(`option-${g.options.length + 1}`, allOptionIds()),
                    name: '',
                    price: '0',
                    available: true,
                  },
                ],
              })
            }
          >
            {t('admin.menu.addOption')}
          </button>
        </fieldset>
      ))}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="btn btn-soft"
          onClick={() =>
            setGroups((gs) => [
              ...gs,
              {
                id: slugId(`group-${gs.length + 1}`, new Set(gs.map((x) => x.id))),
                name: '',
                min: 0,
                max: 1,
                options: [
                  { id: slugId('option-1', allOptionIds()), name: '', price: '0', available: true },
                ],
              },
            ])
          }
        >
          {t('admin.menu.addGroup')}
        </button>
        <button type="button" className="btn btn-primary" onClick={() => void save()}>
          {t('admin.menu.save')}
        </button>
        {saved && <span className="text-sm text-emerald-600">{t('admin.menu.saved')}</span>}
        {error && <span className="text-sm text-red-600">{error}</span>}
      </div>
      <p className="text-xs text-slate-500">{t('admin.menu.hint')}</p>
    </div>
  );
};
