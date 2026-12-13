import { X } from 'lucide-react';
import { labStore, useLab } from '../store';

export function ToastHost() {
  const toast = useLab((s) => s.toast);
  if (!toast) return null;
  const tone =
    toast.kind === 'error'
      ? 'border-red-500/40 bg-red-950/90 text-red-100'
      : 'border-violet-500/40 bg-[#1a1530]/95 text-violet-100';
  return (
    <div
      role={toast.kind === 'error' ? 'alert' : 'status'}
      className={`fixed left-1/2 top-14 z-50 flex max-w-lg max-md:w-[calc(100%-1rem)] -translate-x-1/2 items-start gap-3 rounded-lg border px-4 py-2.5 text-sm shadow-xl ${tone}`}
    >
      <span className="min-w-0 flex-1 whitespace-pre-line">{toast.text}</span>
      {toast.action && (
        <button
          type="button"
          className="shrink-0 rounded border border-white/20 px-2 py-0.5 text-xs hover:bg-white/10"
          onClick={() => {
            toast.action?.run();
            labStore.getState().dismissToast();
          }}
        >
          {toast.action.label}
        </button>
      )}
      <button
        type="button"
        aria-label="Dismiss"
        className="mt-0.5 text-white/50 hover:text-white"
        onClick={() => {
          labStore.getState().dismissToast();
        }}
      >
        <X className="size-4" />
      </button>
    </div>
  );
}
