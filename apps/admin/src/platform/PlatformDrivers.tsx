import React, { useCallback, useEffect, useState } from 'react';
import type {
  DriverApplicationStatus,
  DriverReviewDetailResponseDto,
  DriverReviewListItemDto,
} from '@mezon/contracts';
import { t } from '@mezon/i18n';
import { PlatformApiError, platformApi } from './api.js';
import { describePlatformError, formatMs, label } from './shared.js';

const input = 'w-full rounded-lg border border-slate-300 px-3 py-2 text-sm';

type Filter = Exclude<DriverApplicationStatus, 'draft'> | 'all';
const FILTERS: readonly Filter[] = ['submitted', 'approved', 'rejected', 'blocked', 'all'];

const STATUS_STYLE: Readonly<Record<string, string>> = {
  submitted: 'bg-amber-50 text-amber-800',
  approved: 'bg-emerald-50 text-emerald-700',
  accepted: 'bg-emerald-50 text-emerald-700',
  uploaded: 'bg-amber-50 text-amber-800',
  rejected: 'bg-red-50 text-red-700',
  blocked: 'bg-red-50 text-red-700',
  draft: 'bg-slate-100 text-slate-500',
};

const Badge: React.FC<{ readonly prefix: string; readonly status: string }> = ({
  prefix,
  status,
}) => (
  <span
    className={`inline-block rounded-full px-2 py-0.5 text-xs font-semibold ${
      STATUS_STYLE[status] ?? STATUS_STYLE.draft
    }`}
  >
    {label(prefix, status)}
  </span>
);

const Fact: React.FC<{ readonly title: string; readonly value: string | null | undefined }> = ({
  title,
  value,
}) =>
  value ? (
    <div>
      <p className="text-xs text-slate-500">{title}</p>
      <p className="break-words text-sm font-medium text-slate-900">{value}</p>
    </div>
  ) : null;

type Detail = DriverReviewDetailResponseDto;
type Decision = 'reject' | 'block';
type DetailResult = Promise<Detail>;

/** One application: the person, the documents with their files, the history, and the decision. */
const ApplicationCard: React.FC<{
  readonly id: string;
  readonly onBack: () => void;
}> = ({ id, onBack }) => {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<{ id: string; url: string; image: boolean } | null>(null);
  const [rejectingDoc, setRejectingDoc] = useState<string | null>(null);
  const [docReason, setDocReason] = useState('');
  const [deciding, setDeciding] = useState<Decision | null>(null);
  const [reasonCode, setReasonCode] = useState('');
  const [reasonText, setReasonText] = useState('');

  useEffect(() => {
    platformApi
      .getDriverApplication(id)
      .then(setDetail)
      .catch((err: unknown) => setError(describeDriverError(err)));
  }, [id]);

  // A file is personal data: it lives in memory only while it is on screen.
  useEffect(
    () => () => {
      if (file) URL.revokeObjectURL(file.url);
    },
    [file],
  );

  const run = async (action: () => DetailResult) => {
    setBusy(true);
    setError(null);
    try {
      setDetail(await action());
      setDeciding(null);
      setRejectingDoc(null);
      setDocReason('');
      setReasonText('');
    } catch (err) {
      setError(describeDriverError(err));
    } finally {
      setBusy(false);
    }
  };

  const openFile = async (documentId: string, contentType: string) => {
    if (file?.id === documentId) {
      setFile(null);
      return;
    }
    try {
      const blob = await platformApi.getDriverDocumentFile(documentId);
      setFile({
        id: documentId,
        url: URL.createObjectURL(blob),
        image: contentType.startsWith('image/'),
      });
    } catch (err) {
      setError(describeDriverError(err));
    }
  };

  if (!detail) {
    return (
      <div className="space-y-4">
        <button type="button" className="btn btn-outline" onClick={onBack}>
          {t('platform.back')}
        </button>
        {error && <p className="text-sm text-red-600">{error}</p>}
      </div>
    );
  }

  const a = detail.application;
  const d = a.details;
  const reasons = deciding === 'block' ? detail.blockReasons : detail.rejectReasons;
  const reasonTitle = (code: string | null) =>
    code === null
      ? null
      : ([...detail.rejectReasons, ...detail.blockReasons].find((r) => r.code === code)?.title ??
        code);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className="btn btn-outline" onClick={onBack}>
          {t('platform.back')}
        </button>
        <h1 className="page-title">{a.fullName}</h1>
        <Badge prefix="platform.drivers.status" status={a.status} />
        <span className="text-sm text-slate-500">
          {label('platform.drivers.transport', a.transport)}
        </span>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}

      {detail.problems.length !== 0 && (
        <div className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <p className="font-semibold">{t('platform.drivers.problems')}</p>
          <ul className="mt-1 list-inside list-disc">
            {detail.problems.map((p) => (
              <li key={`${p.code}:${p.subject ?? ''}`}>
                {label('platform.drivers.problem', p.code)}
                {p.subject !== null && `: ${p.subject}`}
              </li>
            ))}
          </ul>
        </div>
      )}
      {(a.reasonCode !== null || a.reasonText !== null) && (
        <p className="rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800">
          {t('platform.drivers.reasonShown', {
            reason: [reasonTitle(a.reasonCode), a.reasonText].filter(Boolean).join(': '),
          })}
        </p>
      )}

      <section className="card grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-4">
        <Fact title={t('platform.drivers.phone')} value={a.phone} />
        <Fact title={t('platform.drivers.birthDate')} value={a.birthDate} />
        <Fact title={t('platform.drivers.pinfl')} value={a.pinfl} />
        <Fact title={t('platform.drivers.tin')} value={d.tin} />
        <Fact
          title={t('platform.drivers.taxStatus')}
          value={d.taxStatus ? label('platform.drivers.tax', d.taxStatus) : null}
        />
        <Fact title={t('platform.drivers.address')} value={d.address} />
        <Fact
          title={t('platform.drivers.emergency')}
          value={d.emergencyContact && `${d.emergencyContact.name}, ${d.emergencyContact.phone}`}
        />
        <Fact
          title={t('platform.drivers.licence')}
          value={d.licence && `${d.licence.number} (${d.licence.categories.join(', ')})`}
        />
        <Fact
          title={t('platform.drivers.vehicle')}
          value={
            d.vehicle &&
            [d.vehicle.plate, d.vehicle.make, d.vehicle.model, d.vehicle.color, d.vehicle.year]
              .filter(Boolean)
              .join(', ')
          }
        />
        <Fact
          title={t('platform.drivers.vehicleOwner')}
          value={
            d.vehicle &&
            t(d.vehicle.ownedByDriver ? 'platform.drivers.ownCar' : 'platform.drivers.otherCar')
          }
        />
        <Fact
          title={t('platform.drivers.taxiLicence')}
          value={d.taxiLicence && `${d.taxiLicence.number}, ${d.taxiLicence.area}`}
        />
        <Fact title={t('platform.drivers.submitted')} value={formatMs(a.submittedAtMs)} />
      </section>

      <section className="card">
        <h2 className="border-b border-slate-100 px-4 py-3 font-bold text-slate-900">
          {t('platform.drivers.documents')}
        </h2>
        {detail.documents.length === 0 && (
          <p className="p-4 text-sm text-slate-400">{t('platform.empty')}</p>
        )}
        <div className="divide-y divide-slate-100">
          {detail.documents.map((doc) => (
            <div key={doc.id} className="px-4 py-3 text-sm">
              <div className="flex flex-wrap items-center gap-3">
                <span className="min-w-0 flex-1">
                  <span className="block font-medium text-slate-900">{doc.kind}</span>
                  <span className="block text-xs text-slate-500">
                    {[
                      doc.documentNumber,
                      doc.expiresOn !== null &&
                        t('platform.drivers.expires', { date: doc.expiresOn }),
                      doc.reviewedBy,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
                {doc.isExpired && (
                  <span className="text-xs font-semibold text-red-600">
                    {t('platform.drivers.expired')}
                  </span>
                )}
                <Badge prefix="platform.drivers.doc" status={doc.status} />
                <button
                  type="button"
                  className="text-xs font-semibold text-indigo-700"
                  onClick={() => void openFile(doc.id, doc.contentType)}
                >
                  {t(file?.id === doc.id ? 'platform.drivers.hideFile' : 'platform.drivers.file')}
                </button>
                {doc.status !== 'accepted' && (
                  <button
                    type="button"
                    className="text-xs font-semibold text-emerald-700"
                    disabled={busy}
                    onClick={() =>
                      void run(() =>
                        platformApi.reviewDriverDocument(doc.id, { decision: 'accept' }),
                      )
                    }
                  >
                    {t('platform.drivers.accept')}
                  </button>
                )}
                {doc.status !== 'rejected' && (
                  <button
                    type="button"
                    className="text-xs font-semibold text-red-600"
                    onClick={() => setRejectingDoc(rejectingDoc === doc.id ? null : doc.id)}
                  >
                    {t('platform.drivers.rejectDoc')}
                  </button>
                )}
              </div>
              {doc.rejectReason !== null && (
                <p className="mt-1 text-xs text-red-700">{doc.rejectReason}</p>
              )}
              {rejectingDoc === doc.id && (
                <form
                  className="mt-2 flex flex-wrap gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void run(() =>
                      platformApi.reviewDriverDocument(doc.id, {
                        decision: 'reject',
                        reason: docReason.trim(),
                      }),
                    );
                  }}
                >
                  <input
                    className={`${input} max-w-md flex-1`}
                    required
                    maxLength={300}
                    aria-label={t('platform.drivers.docReason')}
                    value={docReason}
                    onChange={(e) => setDocReason(e.target.value)}
                  />
                  <button type="submit" className="btn btn-primary" disabled={busy}>
                    {t('platform.drivers.rejectDoc')}
                  </button>
                </form>
              )}
              {file?.id === doc.id &&
                (file.image ? (
                  <img
                    src={file.url}
                    alt={doc.kind}
                    className="mt-3 max-h-[32rem] rounded-lg border border-slate-200"
                  />
                ) : (
                  <a
                    className="mt-3 inline-block text-sm font-semibold text-indigo-700 underline"
                    href={file.url}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {t('platform.drivers.openFile')}
                  </a>
                ))}
            </div>
          ))}
        </div>
      </section>

      <section className="card space-y-3 p-4">
        <h2 className="font-bold text-slate-900">{t('platform.drivers.decision')}</h2>
        <div className="flex flex-wrap gap-2">
          {a.status === 'submitted' && (
            <>
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy}
                onClick={() => {
                  if (window.confirm(t('platform.drivers.confirmApprove', { name: a.fullName }))) {
                    void run(() => platformApi.decideDriver(a.id, 'approve', {}));
                  }
                }}
              >
                {t('platform.drivers.approve')}
              </button>
              <button
                type="button"
                className="btn btn-outline"
                onClick={() => setDeciding('reject')}
              >
                {t('platform.drivers.reject')}
              </button>
            </>
          )}
          {a.status === 'approved' && (
            <button type="button" className="btn btn-outline" onClick={() => setDeciding('block')}>
              {t('platform.drivers.block')}
            </button>
          )}
          {a.status === 'blocked' && (
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => {
                if (window.confirm(t('platform.drivers.confirmUnblock', { name: a.fullName }))) {
                  void run(() => platformApi.decideDriver(a.id, 'unblock', {}));
                }
              }}
            >
              {t('platform.drivers.unblock')}
            </button>
          )}
          {a.status === 'rejected' && (
            <p className="text-sm text-slate-500">{t('platform.drivers.waitingDriver')}</p>
          )}
        </div>
        {deciding !== null && (
          <form
            className="space-y-2 rounded-lg bg-slate-50 p-3"
            onSubmit={(e) => {
              e.preventDefault();
              const kind = deciding;
              void run(() =>
                platformApi.decideDriver(a.id, kind, {
                  reasonCode,
                  ...(reasonText.trim() !== '' ? { reasonText: reasonText.trim() } : {}),
                }),
              );
            }}
          >
            <label className="block text-xs text-slate-600">
              {t('platform.drivers.reason')}
              <select
                className={input}
                required
                value={reasonCode}
                onChange={(e) => setReasonCode(e.target.value)}
              >
                <option value="">{t('platform.drivers.reasonChoose')}</option>
                {reasons.map((r) => (
                  <option key={r.code} value={r.code}>
                    {r.title}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-xs text-slate-600">
              {t('platform.drivers.reasonText')}
              <textarea
                className={input}
                rows={2}
                maxLength={500}
                required={reasonCode === 'other'}
                value={reasonText}
                onChange={(e) => setReasonText(e.target.value)}
              />
            </label>
            <div className="flex gap-2">
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {t(deciding === 'block' ? 'platform.drivers.block' : 'platform.drivers.reject')}
              </button>
              <button type="button" className="btn btn-outline" onClick={() => setDeciding(null)}>
                {t('common.cancel')}
              </button>
            </div>
          </form>
        )}
      </section>

      <section className="card">
        <h2 className="border-b border-slate-100 px-4 py-3 font-bold text-slate-900">
          {t('platform.drivers.history')}
        </h2>
        <div className="divide-y divide-slate-100">
          {detail.history.map((h, i) => (
            <div
              key={`${String(h.atMs)}:${String(i)}`}
              className="flex flex-wrap gap-3 px-4 py-2 text-sm"
            >
              <span className="w-36 text-xs text-slate-500">{formatMs(h.atMs)}</span>
              <span className="font-medium text-slate-900">{h.actorName}</span>
              <span className="flex-1">
                {label('platform.drivers.event', h.action)}
                {(h.reasonCode !== null || h.reasonText !== null) &&
                  `: ${[reasonTitle(h.reasonCode), h.reasonText].filter(Boolean).join(', ')}`}
              </span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};

const DRIVER_ERRORS: ReadonlySet<string> = new Set([
  'WRONG_STATUS',
  'APPLICATION_INCOMPLETE',
  'DOCUMENTS_NOT_REVIEWED',
  'DUPLICATE_PERSON',
  'DOCUMENT_UNREADABLE',
  'REASON_TEXT_REQUIRED',
  'UNKNOWN_REASON',
  'ROLE_FORBIDDEN',
]);

function describeDriverError(err: unknown): string {
  const code = err instanceof PlatformApiError ? err.code : null;
  return code !== null && DRIVER_ERRORS.has(code)
    ? label('platform.drivers.error', code)
    : describePlatformError(err);
}

/**
 * Driver applications: the queue of people waiting for a decision, and every driver already
 * approved, returned or blocked. Opening an application or a file is written to the journal.
 */
export const PlatformDriversView: React.FC = () => {
  const [filter, setFilter] = useState<Filter>('submitted');
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState<DriverReviewListItemDto[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (beforeMs?: number) => {
      try {
        const res = await platformApi.listDriverApplications({
          ...(filter !== 'all' ? { status: filter } : {}),
          ...(search.trim() !== '' ? { q: search.trim() } : {}),
          ...(beforeMs !== undefined ? { beforeMs } : {}),
        });
        setRows((prev) =>
          beforeMs === undefined ? res.applications : [...prev, ...res.applications],
        );
        setNext(res.nextBeforeMs);
        setError(null);
      } catch (err) {
        setError(describeDriverError(err));
      }
    },
    [filter, search],
  );

  useEffect(() => {
    if (openId !== null) return undefined;
    const timer = setTimeout(() => void load(), 250);
    return () => clearTimeout(timer);
  }, [load, openId]);

  if (openId !== null) return <ApplicationCard id={openId} onBack={() => setOpenId(null)} />;

  return (
    <div className="space-y-6">
      <div>
        <h1 className="page-title">{t('platform.drivers.title')}</h1>
        <p className="page-subtitle">{t('platform.drivers.subtitle')}</p>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFilter(f)}
            className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${
              filter === f
                ? 'bg-slate-900 text-white'
                : 'bg-white text-slate-600 hover:bg-slate-100'
            }`}
          >
            {label('platform.drivers.filter', f)}
          </button>
        ))}
        <input
          className={`${input} max-w-xs`}
          aria-label={t('platform.search')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>
      <div className="card divide-y divide-slate-100">
        {rows.length === 0 && <p className="p-4 text-sm text-slate-400">{t('platform.empty')}</p>}
        {rows.map((r) => (
          <button
            key={r.id}
            type="button"
            className="flex w-full flex-wrap items-center gap-3 px-4 py-3 text-left hover:bg-slate-50"
            onClick={() => setOpenId(r.id)}
          >
            <span className="min-w-0 flex-1">
              <span className="block font-medium text-slate-900">{r.fullName}</span>
              <span className="block text-xs text-slate-500">
                {r.phone} · {label('platform.drivers.transport', r.transport)}
              </span>
            </span>
            {r.pendingDocuments !== 0 && (
              <span className="text-xs font-semibold text-amber-700">
                {t('platform.drivers.pendingDocs', { count: r.pendingDocuments })}
              </span>
            )}
            <span className="text-xs text-slate-500">
              {formatMs(r.submittedAtMs ?? r.updatedAtMs)}
            </span>
            <Badge prefix="platform.drivers.status" status={r.status} />
          </button>
        ))}
      </div>
      {next !== null && (
        <button type="button" className="btn btn-outline" onClick={() => void load(next)}>
          {t('platform.drivers.more')}
        </button>
      )}
    </div>
  );
};
