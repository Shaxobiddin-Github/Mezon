import type { CustomerSummaryDto, DayCloseDto, PaymentIntentDto } from '@mezon/contracts';
import { t } from '@mezon/i18n';
import { formatTiyinToSom } from '@mezon/ui';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { AuditListDto, AuditVerifyDto, HubApiClient } from '../api/hub-client.js';
import { generateBrowserUuidV7 } from '../utils/browser-uuid.js';
import { describeHubError } from '../utils/error-text.js';
import {
  auditEventLabel,
  localBusinessDate,
  methodKey,
  monthStart,
  saveBlob,
} from '../utils/report-helpers.js';
import { Icon } from './Icon.js';

type Tab = 'dayclose' | 'excel' | 'debtors' | 'qr' | 'audit';

function som(tiyin: string | bigint): string {
  return `${formatTiyinToSom(typeof tiyin === 'bigint' ? tiyin : BigInt(tiyin))} ${t('common.currency')}`;
}

function formatDateTime(ms: string): string {
  const d = new Date(Number(ms));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${String(d.getFullYear())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * C36: reports for the owner and manager: closing the business day (Z-report), Excel files,
 * customers whose debt is overdue, and (owner) the tamper-evident action journal.
 */
export function ReportsPage(props: {
  readonly api: HubApiClient;
  readonly role: 'owner' | 'manager';
  readonly onError: (err: unknown) => void;
}) {
  const { api, role, onError } = props;
  const [tab, setTab] = useState<Tab>('dayclose');
  const tabs: readonly Tab[] =
    role === 'owner'
      ? ['dayclose', 'excel', 'debtors', 'qr', 'audit']
      : ['dayclose', 'excel', 'debtors', 'qr'];

  return (
    <section className="pos-page" data-testid="reports-page">
      <header className="pos-page-header">
        <div>
          <h2 className="pos-page-title pos-title-icon">
            <Icon name="chart" />
            {t('reports.title')}
          </h2>
          <p className="pos-page-subtitle">{t('reports.subtitle')}</p>
        </div>
        <div className="pos-segmented" role="tablist">
          {tabs.map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={tab === k}
              className={tab === k ? 'pos-segmented-active' : ''}
              data-testid={`reports-tab-${k}`}
              onClick={() => setTab(k)}
            >
              {t(`reports.tab.${k}`)}
            </button>
          ))}
        </div>
      </header>
      {tab === 'dayclose' && <DayClose api={api} onError={onError} />}
      {tab === 'excel' && <ExcelExports api={api} />}
      {tab === 'debtors' && <Debtors api={api} onError={onError} />}
      {tab === 'qr' && <QrAttention api={api} onError={onError} />}
      {tab === 'audit' && role === 'owner' && <Audit api={api} onError={onError} />}
    </section>
  );
}

function DayClose(props: { readonly api: HubApiClient; readonly onError: (e: unknown) => void }) {
  const { api, onError } = props;
  const [closes, setCloses] = useState<readonly DayCloseDto[]>([]);
  const [selected, setSelected] = useState<DayCloseDto | null>(null);
  const [date, setDate] = useState(() => localBusinessDate());
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await api.listDayCloses();
      setCloses(res.dayCloses);
    } catch (err) {
      onError(err);
    }
  }, [api, onError]);

  useEffect(() => {
    void load();
  }, [load]);

  const close = async () => {
    if (!window.confirm(t('reports.dayclose.confirm', { date }))) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api.closeBusinessDay({
        clientRequestId: generateBrowserUuidV7(),
        businessDate: date,
        ...(note.trim() === '' ? {} : { note: note.trim() }),
      });
      setNotice(
        t('reports.dayclose.done', {
          code: res.dayClose.closeCode,
          total: som(res.dayClose.netSalesTotal),
        }),
      );
      setSelected(res.dayClose);
      setNote('');
      await load();
    } catch (err) {
      setError(describeHubError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="pos-card" data-testid="dayclose-form">
        <p className="pos-muted">{t('reports.dayclose.intro')}</p>
        <div className="pos-toolbar-row">
          <input
            type="date"
            className="pos-input"
            aria-label={t('reports.dayclose.date')}
            data-testid="dayclose-date"
            value={date}
            max={localBusinessDate()}
            onChange={(e) => setDate(e.target.value)}
          />
          <input
            className="pos-input"
            placeholder={t('reports.dayclose.note')}
            value={note}
            maxLength={500}
            onChange={(e) => setNote(e.target.value)}
          />
          <button
            type="button"
            className="pos-btn pos-btn-primary"
            disabled={busy || date === ''}
            data-testid="dayclose-btn"
            onClick={() => void close()}
          >
            {t('reports.dayclose.button')}
          </button>
        </div>
        {error && (
          <p className="pos-form-error" role="alert" data-testid="dayclose-error">
            {error}
          </p>
        )}
        {notice && (
          <div className="pos-success-banner" role="status" data-testid="dayclose-notice">
            {notice}
          </div>
        )}
      </div>

      <div className="pos-split">
        <div className="pos-card pos-card-flush">
          {closes.length === 0 ? (
            <p className="pos-empty">{t('reports.dayclose.empty')}</p>
          ) : (
            <table className="pos-table" data-testid="dayclose-table">
              <thead>
                <tr>
                  <th>{t('reports.dayclose.col.date')}</th>
                  <th>{t('reports.dayclose.col.code')}</th>
                  <th className="pos-num">{t('reports.dayclose.col.sales')}</th>
                  <th className="pos-num">{t('reports.dayclose.col.net')}</th>
                </tr>
              </thead>
              <tbody>
                {closes.map((c) => (
                  <tr
                    key={c.id}
                    className={`pos-row-click ${selected?.id === c.id ? 'pos-cart-row-selected' : ''}`}
                    data-testid={`dayclose-row-${c.businessDate}`}
                    onClick={() => setSelected(c)}
                  >
                    <td>
                      <strong>{c.businessDate}</strong>{' '}
                      {c.isStale && (
                        <span className="pos-badge pos-badge-warning">
                          {t('reports.dayclose.stale')}
                        </span>
                      )}
                    </td>
                    <td className="pos-muted">{c.closeCode}</td>
                    <td className="pos-num">{c.salesCount}</td>
                    <td className="pos-num">
                      <strong>{som(c.netSalesTotal)}</strong>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div className="pos-card">
          {selected === null ? (
            <p className="pos-empty">{t('reports.dayclose.pick')}</p>
          ) : (
            <div data-testid="dayclose-detail">
              <h3 className="pos-modal-title">
                {t('reports.dayclose.zTitle', { date: selected.businessDate })} ·{' '}
                {selected.closeCode}
              </h3>
              <table className="pos-table">
                <tbody>
                  <Row label={t('reports.dayclose.shifts')} value={String(selected.shiftsCount)} />
                  <Row
                    label={t('reports.dayclose.salesCount')}
                    value={`${String(selected.salesCount)} / ${t('reports.dayclose.returnsCount')}: ${String(selected.returnsCount)} / ${t('reports.dayclose.voidsCount')}: ${String(selected.voidsCount)}`}
                  />
                  <Row label={t('reports.dayclose.gross')} value={som(selected.grossSalesTotal)} />
                  <Row label={t('reports.dayclose.returns')} value={som(selected.returnsTotal)} />
                  <Row
                    label={t('reports.dayclose.col.net')}
                    value={som(selected.netSalesTotal)}
                    strong
                  />
                  {selected.methodTotals.map((m) => (
                    <Row
                      key={m.method}
                      label={t(methodKey(m.method) as 'payment.method.cash')}
                      value={som(m.netAmount.startsWith('-') ? 0n : m.netAmount)}
                    />
                  ))}
                  <Row
                    label={t('reports.dayclose.expectedCash')}
                    value={som(selected.expectedCashTotal)}
                  />
                  <Row
                    label={t('reports.dayclose.countedCash')}
                    value={som(selected.countedCashTotal)}
                  />
                  <Row
                    label={t('reports.dayclose.discrepancy')}
                    value={
                      selected.discrepancyTotal.startsWith('-')
                        ? `−${som(selected.discrepancyTotal.slice(1))}`
                        : som(selected.discrepancyTotal)
                    }
                  />
                </tbody>
              </table>
              {selected.note && <p className="pos-muted">{selected.note}</p>}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function Row(props: { readonly label: string; readonly value: string; readonly strong?: boolean }) {
  return (
    <tr>
      <td className="pos-muted">{props.label}</td>
      <td className="pos-num">{props.strong ? <strong>{props.value}</strong> : props.value}</td>
    </tr>
  );
}

function ExcelExports(props: { readonly api: HubApiClient }) {
  const { api } = props;
  const [from, setFrom] = useState(() => monthStart());
  const [to, setTo] = useState(() => localBusinessDate());
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const get = async (
    key: string,
    path: string,
    fileName: string,
    query?: Readonly<Record<string, string | undefined>>,
  ) => {
    setBusy(key);
    setError(null);
    setNotice(null);
    try {
      saveBlob(await api.downloadFile(path, query), fileName);
      setNotice(t('reports.excel.saved', { file: fileName }));
    } catch (err) {
      setError(describeHubError(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="pos-card" data-testid="excel-panel">
      <p className="pos-muted">{t('reports.excel.intro')}</p>
      <h3 className="pos-modal-title">{t('reports.excel.sales')}</h3>
      <div className="pos-toolbar-row">
        <input
          type="date"
          className="pos-input"
          aria-label={t('reports.excel.from')}
          value={from}
          onChange={(e) => setFrom(e.target.value)}
        />
        <input
          type="date"
          className="pos-input"
          aria-label={t('reports.excel.to')}
          value={to}
          onChange={(e) => setTo(e.target.value)}
        />
        <button
          type="button"
          className="pos-btn pos-btn-primary"
          disabled={busy !== null}
          data-testid="excel-sales-btn"
          onClick={() =>
            void get('sales', '/reports/sales/daily/export', `savdo-${from}-${to}.xlsx`, {
              fromDate: from,
              toDate: to,
              limit: '366',
            })
          }
        >
          {t('reports.excel.download')}
        </button>
      </div>
      <div className="pos-detail-actions">
        <button
          type="button"
          className="pos-btn"
          disabled={busy !== null}
          data-testid="excel-debts-btn"
          onClick={() =>
            void get('debts', '/reports/debts/export', `qarzlar-${localBusinessDate()}.xlsx`)
          }
        >
          {t('reports.excel.debts')}
        </button>
        <button
          type="button"
          className="pos-btn"
          disabled={busy !== null}
          data-testid="excel-catalog-btn"
          onClick={() =>
            void get('catalog', '/catalog/export', `tovarlar-${localBusinessDate()}.xlsx`)
          }
        >
          {t('reports.excel.catalog')}
        </button>
      </div>
      {error && (
        <p className="pos-form-error" role="alert" data-testid="excel-error">
          {error}
        </p>
      )}
      {notice && (
        <div className="pos-success-banner" role="status" data-testid="excel-notice">
          {notice}
        </div>
      )}
    </div>
  );
}

function Debtors(props: { readonly api: HubApiClient; readonly onError: (e: unknown) => void }) {
  const { api, onError } = props;
  const [items, setItems] = useState<readonly CustomerSummaryDto[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        setItems((await api.listOverdueCustomers()).items);
      } catch (err) {
        onError(err);
      } finally {
        setLoaded(true);
      }
    })();
  }, [api, onError]);

  const total = useMemo(() => items.reduce((s, c) => s + BigInt(c.overdueAmount), 0n), [items]);

  return (
    <div className="pos-card pos-card-flush" data-testid="debtors-panel">
      {loaded && items.length === 0 ? (
        <p className="pos-empty" data-testid="debtors-empty">
          {t('reports.debtors.empty')}
        </p>
      ) : (
        <table className="pos-table" data-testid="debtors-table">
          <thead>
            <tr>
              <th>{t('reports.debtors.col.name')}</th>
              <th>{t('reports.debtors.col.phone')}</th>
              <th className="pos-num">{t('reports.debtors.col.debt')}</th>
              <th className="pos-num">{t('reports.debtors.col.overdue')}</th>
              <th className="pos-num">{t('reports.debtors.col.days')}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((c) => (
              <tr key={c.id} data-testid={`debtor-row-${c.fullName}`}>
                <td>
                  <strong>{c.fullName}</strong>
                </td>
                <td className="pos-muted">{c.phoneNormalized ?? '—'}</td>
                <td className="pos-num">{som(c.balance)}</td>
                <td className="pos-num">
                  <span className="pos-badge pos-badge-danger">{som(c.overdueAmount)}</span>
                </td>
                <td className="pos-num">{c.oldestOverdueDays}</td>
              </tr>
            ))}
            <tr>
              <td colSpan={3}>
                <strong>{t('reports.debtors.total')}</strong>
              </td>
              <td className="pos-num">
                <strong>{som(total)}</strong>
              </td>
              <td />
            </tr>
          </tbody>
        </table>
      )}
    </div>
  );
}

function Audit(props: { readonly api: HubApiClient; readonly onError: (e: unknown) => void }) {
  const { api, onError } = props;
  const [entries, setEntries] = useState<AuditListDto['entries']>([]);
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [verify, setVerify] = useState<AuditVerifyDto | null>(null);
  const [query, setQuery] = useState('');

  useEffect(() => {
    void (async () => {
      try {
        setEntries((await api.listAudit(300)).entries);
        const users = await api.listUsers();
        setNames(new Map(users.users.map((u) => [u.id as string, u.fullName])));
      } catch (err) {
        onError(err);
      }
    })();
  }, [api, onError]);

  const check = async () => {
    try {
      setVerify(await api.verifyAudit());
    } catch (err) {
      onError(err);
    }
  };

  const q = query.trim().toLowerCase();
  const shown =
    q === ''
      ? entries
      : entries.filter((e) =>
          `${e.eventType} ${e.entity} ${names.get(e.actorUserId ?? '') ?? ''}`
            .toLowerCase()
            .includes(q),
        );

  return (
    <div className="pos-card" data-testid="audit-panel">
      <p className="pos-muted">{t('reports.audit.intro')}</p>
      <div className="pos-toolbar-row">
        <input
          className="pos-input pos-input-search"
          placeholder={t('reports.audit.search')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button
          type="button"
          className="pos-btn"
          data-testid="audit-verify-btn"
          onClick={() => void check()}
        >
          {t('reports.audit.verify')}
        </button>
      </div>
      {verify && (
        <div
          className={verify.ok ? 'pos-success-banner' : 'pos-form-error'}
          role="status"
          data-testid="audit-verify-result"
        >
          {verify.ok
            ? t('reports.audit.ok', { n: verify.checked })
            : t('reports.audit.broken', { seq: verify.firstBrokenSeq ?? '?' })}
        </div>
      )}
      <table className="pos-table" data-testid="audit-table">
        <thead>
          <tr>
            <th>{t('reports.audit.col.time')}</th>
            <th>{t('reports.audit.col.who')}</th>
            <th>{t('reports.audit.col.what')}</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((e) => (
            <tr key={e.seq}>
              <td className="pos-muted">{formatDateTime(e.createdAtMs)}</td>
              <td>{e.actorUserId === null ? '—' : (names.get(e.actorUserId) ?? '—')}</td>
              <td>
                {auditEventLabel(e.eventType)}
                <span className="pos-muted pos-small"> · {e.entity}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function QrAttention(props: {
  readonly api: HubApiClient;
  readonly onError: (e: unknown) => void;
}) {
  const { api, onError } = props;
  const [intents, setIntents] = useState<readonly PaymentIntentDto[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setIntents((await api.listPaymentsNeedingAttention()).intents);
    } catch (err) {
      onError(err);
    } finally {
      setLoaded(true);
    }
  }, [api, onError]);

  useEffect(() => {
    void load();
  }, [load]);

  const refund = async (i: PaymentIntentDto) => {
    if (
      !window.confirm(t('reports.qr.refundConfirm', { sum: som(i.receivedAmount ?? i.amount) }))
    ) {
      return;
    }
    try {
      await api.refundPaymentIntent(i.id);
      setNotice(t('reports.qr.refunded', { ref: i.providerRef }));
      await load();
    } catch (err) {
      onError(err);
    }
  };

  return (
    <div className="pos-card" data-testid="qr-attention-panel">
      <p className="pos-muted">{t('reports.qr.intro')}</p>
      {notice && (
        <div className="pos-success-banner" role="status">
          {notice}
        </div>
      )}
      {loaded && intents.length === 0 ? (
        <p className="pos-empty" data-testid="qr-attention-empty">
          {t('reports.qr.empty')}
        </p>
      ) : (
        <table className="pos-table" data-testid="qr-attention-table">
          <thead>
            <tr>
              <th>{t('reports.qr.col.ref')}</th>
              <th className="pos-num">{t('reports.qr.col.asked')}</th>
              <th className="pos-num">{t('reports.qr.col.received')}</th>
              <th>{t('reports.qr.col.status')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {intents.map((i) => (
              <tr key={i.id}>
                <td className="pos-muted">{i.providerRef}</td>
                <td className="pos-num">{som(i.amount)}</td>
                <td className="pos-num">
                  {i.receivedAmount === null ? '—' : som(i.receivedAmount)}
                </td>
                <td>
                  <span className="pos-badge pos-badge-warning">
                    {t(i.status === 'refunding' ? 'reports.qr.refunding' : 'reports.qr.mismatch')}
                  </span>
                </td>
                <td className="pos-num">
                  {i.status === 'amount_mismatch' && (
                    <button type="button" className="pos-btn" onClick={() => void refund(i)}>
                      {t('reports.qr.refund')}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
