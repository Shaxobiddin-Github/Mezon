import { isLocalPrinterIpv4Contract } from '@mezon/contracts';
import type { PrinterSettingsDto } from '@mezon/contracts';

/** The printer form as the owner fills it (strings for the inputs). */
export interface PrinterForm {
  readonly mode: PrinterSettingsDto['mode'];
  readonly printerName: string;
  readonly host: string;
  readonly port: string;
  readonly paperWidthMm: 58 | 80;
  readonly encoding: PrinterSettingsDto['encoding'];
  readonly autoPrintSale: boolean;
  readonly cashDrawerAutoOpen: boolean;
  readonly receiptHeaderTitle: string;
  readonly receiptFooterText: string;
}

export type PrinterFormError =
  | 'printer.err.name'
  | 'printer.err.host'
  | 'printer.err.port'
  | 'printer.err.header'
  | 'printer.err.footer';

export function formFromSettings(s: PrinterSettingsDto): PrinterForm {
  return {
    mode: s.mode,
    printerName: s.printerName ?? '',
    host: s.host ?? '',
    port: String(s.port),
    paperWidthMm: s.paperWidthMm,
    encoding: s.encoding,
    autoPrintSale: s.autoPrintSale,
    cashDrawerAutoOpen: s.cashDrawerAutoOpen,
    receiptHeaderTitle: s.receiptHeaderTitle,
    receiptFooterText: s.receiptFooterText,
  };
}

/**
 * Builds the PATCH body from the form, or names the field that is wrong. Only the fields of
 * the chosen mode are checked: a Windows printer needs a name, a network printer a local IP.
 */
export function printerPatch(f: PrinterForm):
  | {
      readonly ok: true;
      readonly patch: {
        mode: PrinterForm['mode'];
        printerName?: string | null;
        host?: string | null;
        port?: number;
        paperWidthMm: 58 | 80;
        encoding: PrinterForm['encoding'];
        autoPrintSale: boolean;
        cashDrawerAutoOpen: boolean;
        receiptHeaderTitle: string;
        receiptFooterText: string;
      };
    }
  | { readonly ok: false; readonly error: PrinterFormError } {
  const header = f.receiptHeaderTitle.trim();
  const footer = f.receiptFooterText.trim();
  if (header.length < 1 || header.length > 80) return { ok: false, error: 'printer.err.header' };
  if (footer.length < 1 || footer.length > 160) return { ok: false, error: 'printer.err.footer' };
  const base = {
    mode: f.mode,
    paperWidthMm: f.paperWidthMm,
    encoding: f.encoding,
    autoPrintSale: f.autoPrintSale,
    cashDrawerAutoOpen: f.cashDrawerAutoOpen,
    receiptHeaderTitle: header,
    receiptFooterText: footer,
  };
  if (f.mode === 'windows_raw') {
    const name = f.printerName.trim();
    if (name === '' || name.length > 200) return { ok: false, error: 'printer.err.name' };
    return { ok: true, patch: { ...base, printerName: name } };
  }
  if (f.mode === 'network_tcp') {
    const host = f.host.trim();
    if (!isLocalPrinterIpv4Contract(host)) return { ok: false, error: 'printer.err.host' };
    const port = /^\d{1,5}$/.test(f.port.trim()) ? Number(f.port.trim()) : NaN;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return { ok: false, error: 'printer.err.port' };
    }
    return { ok: true, patch: { ...base, host, port } };
  }
  return { ok: true, patch: base };
}
