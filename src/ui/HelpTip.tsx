import { CircleHelp } from 'lucide-react';
import { Tooltip } from 'radix-ui';
import { HELP, type HelpTopic } from '../content/help';

export function HelpTip({ topic }: { topic: HelpTopic }) {
  const entry = HELP[topic];
  return (
    <Tooltip.Root delayDuration={150}>
      <Tooltip.Trigger asChild>
        <button
          type="button"
          aria-label={`Help: ${entry.title}`}
          className="text-white/35 hover:text-violet-300"
        >
          <CircleHelp className="size-3.5" />
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          side="left"
          sideOffset={8}
          className="z-50 max-w-xs rounded-lg border border-white/10 bg-[#171724] p-3 text-xs leading-relaxed text-white/80 shadow-xl"
        >
          <p className="mb-1 font-semibold text-white">{entry.title}</p>
          <p>{entry.body}</p>
          {entry.docsUrl && (
            <a
              href={entry.docsUrl}
              target="_blank"
              rel="noreferrer"
              className="mt-2 inline-block text-violet-300 underline"
            >
              Documentation
            </a>
          )}
          <Tooltip.Arrow className="fill-[#171724]" />
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
