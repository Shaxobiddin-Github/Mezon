import type { DiscoveredWindowsPrinterDto } from '@mezon/contracts';
import { t } from '@mezon/i18n';
import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import type { HubApiClient } from '../api/hub-client.js';
import { generateBrowserUuidV7 } from '../utils/browser-uuid.js';
import { describeHubError } from '../utils/error-text.js';
import { type PrinterForm, formFromSettings, printerPatch } from '../utils/printer-form.js';

function Field(props: {
  readonly id: string;
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="pos-form-group">
      <label className="pos-form-label" htmlFor={props.id}>
        {props.label}
      </label>
      {props.children}
    </div>
  );
}

/**
 * C35: the shop chooses its receipt printer (a Windows printer or a network one by local IP),
 * paper width and receipt text, prints a test receipt and opens the cash drawer.
 */
export function PrinterSettingsPanel(props: { readonly api: HubApiClient }) {
  const { api } = props;
  const [form, setForm] = useState<PrinterForm | null>(null);
  const [printers, setPrinters] = useState<readonly DiscoveredWindowsPrinterDto[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadPrinters = () =>
    api
      .listWindowsPrinters()
      .then((res) => setPrinters(res.printers))
      .catch(() => setPrinters([]));

  useEffect(() => {
    let alive = true;
    api.getPrinterSettings().then(
      (res) => {
        if (alive) setForm(formFromSettings(res.settings));
      },
      (err: unknown) => {
        if (alive) setError(describeHubError(err));
      },
    );
    void loadPrinters();
    return () => {
      alive = false;
    };
  }, [api]);

  if (form === null) {
    return <p className="pos-muted">{error ?? t('common.loading')}</p>;
  }

  const set = (patch: Partial<PrinterForm>) => setForm({ ...form, ...patch });

  const save = async (): Promise<boolean> => {
    const res = printerPatch(form);
    if (!res.ok) {
      setError(t(res.error));
      return false;
    }
    setError(null);
    setMessage(null);
    try {
      const saved = await api.updatePrinterSettings(res.patch);
      setForm(formFromSettings(saved.settings));
      return true;
    } catch (err) {
      setError(describeHubError(err));
      return false;
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    if (await save()) setMessage(t('printer.saved'));
    setBusy(false);
  };

  const test = async () => {
    setBusy(true);
    setPreview(null);
    if (await save()) {
      try {
        const res = await api.testPrint();
        setPreview(res.textPreview);
        if (res.status === 'printed')
          setMessage(t('printer.testOk', { target: res.printerTarget ?? '' }));
        else if (res.status === 'disabled') setMessage(t('printer.testDisabled'));
        else setError(t('printer.testFailed', { reason: res.errorMessage ?? res.errorCode ?? '' }));
      } catch (err) {
        setError(describeHubError(err));
      }
    }
    setBusy(false);
  };

  const drawer = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await api.openCashDrawer({
        clientRequestId: generateBrowserUuidV7(),
        reason: t('printer.drawerReason'),
      });
      if (res.event.status === 'printed') setMessage(t('printer.drawerOk'));
      else if (res.event.status === 'disabled') setMessage(t('printer.testDisabled'));
      else setError(t('printer.testFailed', { reason: res.event.errorMessage ?? '' }));
    } catch (err) {
      setError(describeHubError(err));
    }
    setBusy(false);
  };

  return (
    <form className="pos-card" data-testid="printer-panel" onSubmit={(e) => void submit(e)}>
      <h3 className="pos-modal-title">{t('printer.title')}</h3>
      <p className="pos-muted">{t('printer.intro')}</p>

      <Field id="printer-mode" label={t('printer.field.mode')}>
        <select
          id="printer-mode"
          className="pos-input"
          data-testid="printer-mode"
          value={form.mode}
          onChange={(e) => set({ mode: e.target.value as PrinterForm['mode'] })}
        >
          <option value="disabled">{t('printer.mode.disabled')}</option>
          <option value="windows_raw">{t('printer.mode.windows')}</option>
          <option value="network_tcp">{t('printer.mode.network')}</option>
        </select>
      </Field>

      {form.mode === 'windows_raw' && (
        <Field id="printer-name" label={t('printer.field.name')}>
          <div className="pos-toolbar-row">
            <select
              id="printer-name"
              className="pos-input"
              data-testid="printer-name"
              value={form.printerName}
              onChange={(e) => set({ printerName: e.target.value })}
            >
              <option value="">{t('printer.pick')}</option>
              {form.printerName !== '' && !printers.some((p) => p.name === form.printerName) && (
                <option value={form.printerName}>{form.printerName}</option>
              )}
              {printers.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name}
                  {p.isDefault ? ` (${t('printer.default')})` : ''}
                </option>
              ))}
            </select>
            <button type="button" className="pos-btn" onClick={() => void loadPrinters()}>
              {t('printer.refresh')}
            </button>
          </div>
          {printers.length === 0 && <p className="pos-muted pos-small">{t('printer.noneFound')}</p>}
        </Field>
      )}

      {form.mode === 'network_tcp' && (
        <div className="pos-toolbar-row">
          <Field id="printer-host" label={t('printer.field.host')}>
            <input
              id="printer-host"
              className="pos-input"
              placeholder="192.168.1.100"
              data-testid="printer-host"
              value={form.host}
              onChange={(e) => set({ host: e.target.value })}
            />
          </Field>
          <Field id="printer-port" label={t('printer.field.port')}>
            <input
              id="printer-port"
              className="pos-input"
              inputMode="numeric"
              data-testid="printer-port"
              value={form.port}
              onChange={(e) => set({ port: e.target.value.replace(/\D/g, '').slice(0, 5) })}
            />
          </Field>
        </div>
      )}

      <div className="pos-toolbar-row">
        <Field id="printer-paper" label={t('printer.field.paper')}>
          <select
            id="printer-paper"
            className="pos-input"
            data-testid="printer-paper"
            value={String(form.paperWidthMm)}
            onChange={(e) => set({ paperWidthMm: e.target.value === '58' ? 58 : 80 })}
          >
            <option value="80">80 mm</option>
            <option value="58">58 mm</option>
          </select>
        </Field>
        <Field id="printer-encoding" label={t('printer.field.encoding')}>
          <select
            id="printer-encoding"
            className="pos-input"
            value={form.encoding}
            onChange={(e) => set({ encoding: e.target.value as PrinterForm['encoding'] })}
          >
            <option value="translit">{t('printer.enc.translit')}</option>
            <option value="cp866">{t('printer.enc.cp866')}</option>
            <option value="cp1251">{t('printer.enc.cp1251')}</option>
          </select>
        </Field>
      </div>

      <Field id="printer-header" label={t('printer.field.header')}>
        <input
          id="printer-header"
          className="pos-input"
          maxLength={80}
          data-testid="printer-header"
          value={form.receiptHeaderTitle}
          onChange={(e) => set({ receiptHeaderTitle: e.target.value })}
        />
      </Field>
      <Field id="printer-footer" label={t('printer.field.footer')}>
        <input
          id="printer-footer"
          className="pos-input"
          maxLength={160}
          data-testid="printer-footer"
          value={form.receiptFooterText}
          onChange={(e) => set({ receiptFooterText: e.target.value })}
        />
      </Field>

      <label className="pos-small">
        <input
          type="checkbox"
          data-testid="printer-autoprint"
          checked={form.autoPrintSale}
          onChange={(e) => set({ autoPrintSale: e.target.checked })}
        />{' '}
        {t('printer.autoPrint')}
      </label>
      <br />
      <label className="pos-small">
        <input
          type="checkbox"
          checked={form.cashDrawerAutoOpen}
          onChange={(e) => set({ cashDrawerAutoOpen: e.target.checked })}
        />{' '}
        {t('printer.drawerAuto')}
      </label>

      {message && (
        <div className="pos-success-banner" role="status" data-testid="printer-message">
          {message}
        </div>
      )}
      {error && (
        <p className="pos-form-error" role="alert" data-testid="printer-error">
          {error}
        </p>
      )}
      {preview && (
        <pre className="pos-card pos-small" data-testid="printer-preview">
          {preview}
        </pre>
      )}

      <div className="pos-detail-actions">
        <button
          type="button"
          className="pos-btn"
          disabled={busy || form.mode === 'disabled'}
          data-testid="printer-drawer-btn"
          onClick={() => void drawer()}
        >
          {t('printer.drawer')}
        </button>
        <button
          type="button"
          className="pos-btn"
          disabled={busy}
          data-testid="printer-test-btn"
          onClick={() => void test()}
        >
          {t('printer.test')}
        </button>
        <button
          type="submit"
          className="pos-btn pos-btn-primary"
          disabled={busy}
          data-testid="printer-save-btn"
        >
          {t('common.save')}
        </button>
      </div>
    </form>
  );
}
