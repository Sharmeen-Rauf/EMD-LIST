import React, { createContext, useCallback, useContext, useState } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';
import { cn } from '@/utils/cn';

export type ToastVariant = 'success' | 'error' | 'info' | 'warning';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastItem {
  id: string;
  title: string;
  description?: string;
  variant: ToastVariant;
  action?: ToastAction;
}

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
}

interface ToastContextValue {
  toast: (opts: {
    title: string;
    description?: string;
    variant?: ToastVariant;
    action?: ToastAction;
    durationMs?: number;
  }) => void;
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmState, setConfirmState] = useState<{
    opts: ConfirmOptions;
    resolve: (val: boolean) => void;
  } | null>(null);

  const dismiss = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const toast = useCallback(
    ({
      title,
      description,
      variant = 'info',
      action,
      durationMs = 4500,
    }: {
      title: string;
      description?: string;
      variant?: ToastVariant;
      action?: ToastAction;
      durationMs?: number;
    }) => {
      const id = `t-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      setToasts((prev) => [...prev.slice(-4), { id, title, description, variant, action }]);
      if (durationMs > 0) {
        setTimeout(() => dismiss(id), durationMs);
      }
    },
    [dismiss]
  );

  const confirm = useCallback((opts: ConfirmOptions) => {
    return new Promise<boolean>((resolve) => {
      setConfirmState({ opts, resolve });
    });
  }, []);

  const handleConfirmResult = (res: boolean) => {
    if (confirmState) {
      confirmState.resolve(res);
      setConfirmState(null);
    }
  };

  return (
    <ToastContext.Provider value={{ toast, confirm }}>
      {children}

      {/* Toast stack */}
      <div className="no-print fixed bottom-4 right-4 z-[100] flex max-w-md flex-col gap-2 pointer-events-none">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={cn(
              'pointer-events-auto flex items-start gap-3 rounded-xl border px-4 py-3 shadow-lg backdrop-blur-md transition-all',
              'bg-white/95 dark:bg-slate-900/95',
              t.variant === 'success' && 'border-emerald-200 dark:border-emerald-800/70',
              t.variant === 'error' && 'border-rose-200 dark:border-rose-800/70',
              t.variant === 'warning' && 'border-amber-200 dark:border-amber-800/70',
              t.variant === 'info' && 'border-sky-200 dark:border-sky-800/70'
            )}
          >
            <div className="mt-0.5 shrink-0">
              {t.variant === 'success' && <CheckCircle2 className="h-4 w-4 text-emerald-500" />}
              {t.variant === 'error' && <XCircle className="h-4 w-4 text-rose-500" />}
              {t.variant === 'warning' && <AlertTriangle className="h-4 w-4 text-amber-500" />}
              {t.variant === 'info' && <Info className="h-4 w-4 text-sky-500" />}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">{t.title}</p>
              {t.description && (
                <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">{t.description}</p>
              )}
              {t.action && (
                <button
                  onClick={() => {
                    t.action?.onClick();
                    dismiss(t.id);
                  }}
                  className="mt-1.5 inline-flex items-center text-xs font-semibold text-sky-600 hover:text-sky-700 dark:text-sky-400"
                >
                  {t.action.label}
                </button>
              )}
            </div>
            <button
              onClick={() => dismiss(t.id)}
              className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600 dark:hover:bg-slate-800"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </div>

      {/* Confirm Dialog */}
      {confirmState && (
        <div className="no-print fixed inset-0 z-[110] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-800 dark:bg-slate-900">
            <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
              {confirmState.opts.title}
            </h3>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {confirmState.opts.message}
            </p>
            <div className="mt-6 flex justify-end gap-2.5">
              <button
                onClick={() => handleConfirmResult(false)}
                className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                {confirmState.opts.cancelLabel ?? 'Cancel'}
              </button>
              <button
                onClick={() => handleConfirmResult(true)}
                className={cn(
                  'rounded-lg px-4 py-2 text-sm font-semibold text-white shadow-xs transition-colors',
                  confirmState.opts.destructive
                    ? 'bg-rose-600 hover:bg-rose-700'
                    : 'bg-[#0b1b3a] hover:bg-[#142c5c] dark:bg-sky-600 dark:hover:bg-sky-500'
                )}
              >
                {confirmState.opts.confirmLabel ?? 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      )}
    </ToastContext.Provider>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used within ToastProvider');
  return ctx;
}
