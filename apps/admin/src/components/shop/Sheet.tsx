import React, { useEffect } from 'react';

/**
 * C33: a panel over the page: a bottom sheet on a phone, a centred window (`center`) or a right
 * drawer (`side`) on a wide screen. Escape and a tap on the dim background close it; the page
 * under it does not scroll while it is open.
 */
export const Sheet: React.FC<{
  readonly onClose: () => void;
  readonly variant?: 'center' | 'side';
  readonly label: string;
  readonly children: React.ReactNode;
  readonly testId?: string;
}> = ({ onClose, variant = 'center', label, children, testId }) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  const panel =
    variant === 'side'
      ? 'max-h-[94dvh] w-full rounded-t-3xl sm:h-full sm:max-h-none sm:w-[440px] sm:rounded-none sm:rounded-l-3xl'
      : 'max-h-[94dvh] w-full rounded-t-3xl sm:max-w-3xl sm:rounded-3xl';
  const place =
    variant === 'side' ? 'items-end sm:items-stretch sm:justify-end' : 'items-end sm:items-center';

  return (
    <div
      className={`fixed inset-0 z-50 flex justify-center bg-slate-900/45 backdrop-blur-[2px] sm:p-0 ${place} ${variant === 'center' ? 'sm:p-6' : ''}`}
      onClick={onClose}
      role="presentation"
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={label}
        data-testid={testId}
        className={`relative flex flex-col overflow-hidden bg-white shadow-2xl ${panel}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mx-auto mt-2 h-1.5 w-10 shrink-0 rounded-full bg-slate-200 sm:hidden" />
        {children}
      </div>
    </div>
  );
};
