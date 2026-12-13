import { ClipboardList } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';

const DebriefDialog = lazy(() =>
  import('./DebriefDialog').then((m) => ({ default: m.DebriefDialog })),
);

export function DebriefButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className="flex items-center gap-1.5 rounded-md border border-white/10 px-2.5 py-1 text-xs text-white/80 hover:bg-white/5 max-md:min-h-10"
        onClick={() => {
          setOpen(true);
        }}
      >
        <ClipboardList className="size-3.5" />
        Debrief
      </button>
      {open && (
        <Suspense fallback={null}>
          <DebriefDialog open onOpenChange={setOpen} />
        </Suspense>
      )}
    </>
  );
}
