import { describe, expect, it } from 'vitest';
import { type PrinterForm, printerPatch } from './printer-form.js';

const form = (patch: Partial<PrinterForm>): PrinterForm => ({
  mode: 'disabled',
  printerName: '',
  host: '',
  port: '9100',
  paperWidthMm: 80,
  encoding: 'translit',
  autoPrintSale: true,
  cashDrawerAutoOpen: false,
  receiptHeaderTitle: 'GUZAR',
  receiptFooterText: 'Xaridingiz uchun rahmat!',
  ...patch,
});

describe('C35 printer form', () => {
  it('"no printer" sends only the common fields', () => {
    const r = printerPatch(form({}));
    expect(r).toEqual({
      ok: true,
      patch: {
        mode: 'disabled',
        paperWidthMm: 80,
        encoding: 'translit',
        autoPrintSale: true,
        cashDrawerAutoOpen: false,
        receiptHeaderTitle: 'GUZAR',
        receiptFooterText: 'Xaridingiz uchun rahmat!',
      },
    });
  });

  it('a Windows printer needs its name', () => {
    expect(printerPatch(form({ mode: 'windows_raw' }))).toEqual({
      ok: false,
      error: 'printer.err.name',
    });
    expect(printerPatch(form({ mode: 'windows_raw', printerName: ' XP-80C ' }))).toMatchObject({
      ok: true,
      patch: { printerName: 'XP-80C' },
    });
  });

  it('a network printer needs a local IP and a port', () => {
    expect(printerPatch(form({ mode: 'network_tcp', host: '8.8.8.8' }))).toMatchObject({
      error: 'printer.err.host',
    });
    expect(printerPatch(form({ mode: 'network_tcp', host: 'printer.local' }))).toMatchObject({
      error: 'printer.err.host',
    });
    expect(
      printerPatch(form({ mode: 'network_tcp', host: '192.168.1.50', port: '70000' })),
    ).toMatchObject({ error: 'printer.err.port' });
    expect(
      printerPatch(form({ mode: 'network_tcp', host: '192.168.1.50', port: '9100' })),
    ).toMatchObject({ ok: true, patch: { host: '192.168.1.50', port: 9100 } });
  });

  it('receipt texts must fit the hub limits', () => {
    expect(printerPatch(form({ receiptHeaderTitle: '  ' }))).toMatchObject({
      error: 'printer.err.header',
    });
    expect(printerPatch(form({ receiptFooterText: 'x'.repeat(161) }))).toMatchObject({
      error: 'printer.err.footer',
    });
  });
});
