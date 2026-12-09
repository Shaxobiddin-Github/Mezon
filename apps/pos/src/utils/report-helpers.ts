/** "2026-12-04" for a local date (the shop's business day), never via toISOString (UTC). */
export function localBusinessDate(d: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The first day of the month `monthsBack` months before `d` ("2026-11-01"). */
export function monthStart(d: Date = new Date(), monthsBack = 0): string {
  return localBusinessDate(new Date(d.getFullYear(), d.getMonth() - monthsBack, 1));
}

/** Translation key for a closing method total; debt/advance are not sale payment methods. */
export function methodKey(method: string): string {
  if (method === 'debt') return 'reports.method.debt';
  if (method === 'advance') return 'reports.method.advance';
  return `payment.method.${method}`;
}

/** Saves a Blob as a file: the phone bridge cannot, so the desktop/browser download is used. */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Readable audit event name: "sale.completed" → "sale completed". */
export function auditEventLabel(eventType: string): string {
  return eventType.replace(/[._]+/g, ' ');
}
