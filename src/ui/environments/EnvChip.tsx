import type { EnvironmentTier } from '../../engine';

const DOT: Record<EnvironmentTier, string> = {
  production: 'bg-rose-400',
  staging: 'bg-amber-400',
  development: 'bg-sky-400',
};

export function EnvDot({ tier }: { tier: EnvironmentTier }) {
  return <span className={`inline-block size-2 rounded-full ${DOT[tier]}`} aria-hidden="true" />;
}

export function EnvChip({ name, tier }: { name: string; tier: EnvironmentTier }) {
  return (
    <span className="inline-flex items-center gap-1 rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-medium normal-case tracking-normal text-white/65">
      <EnvDot tier={tier} />
      {name}
    </span>
  );
}
