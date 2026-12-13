import { Check } from 'lucide-react';
import { MISSIONS } from '../../content/missions';
import { labStore, useLab } from '../../store';
import { HelpTip } from '../HelpTip';

export function MissionList({ onStart }: { onStart: () => void }) {
  const completed = useLab((s) => s.completedMissions);
  const bestScores = useLab((s) => s.bestScores);
  return (
    <section className="space-y-2">
      <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-white/50">
        Missions
        <HelpTip topic="missions" />
      </h3>
      <ul className="max-h-80 space-y-2 overflow-y-auto">
        {MISSIONS.map((mission) => {
          const done = completed.includes(mission.id);
          const best = bestScores[mission.id];
          return (
            <li key={mission.id}>
              <button
                type="button"
                className="flex w-full items-start gap-3 rounded-lg border border-white/10 p-3 text-left hover:border-violet-500/60 hover:bg-violet-500/5"
                onClick={() => {
                  labStore.getState().startMission(mission.id);
                  onStart();
                }}
              >
                <span
                  className={`mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${
                    done ? 'bg-emerald-500/20 text-emerald-300' : 'bg-white/10 text-white/70'
                  }`}
                >
                  {done ? <Check className="size-3.5" aria-label="Completed" /> : mission.number}
                </span>
                <span className="min-w-0 space-y-1">
                  <span className="flex items-center gap-2 text-sm font-medium">
                    {mission.title}
                    {best !== undefined && (
                      <span className="rounded bg-amber-400/15 px-1.5 py-px text-[11px] font-normal text-amber-200">
                        Best {best}
                      </span>
                    )}
                  </span>
                  <span className="block text-xs text-white/50">{mission.tagline}</span>
                  <span className="flex flex-wrap gap-1">
                    {mission.topics.map((topic) => (
                      <span
                        key={topic}
                        className="rounded-full bg-white/5 px-2 py-0.5 text-[11px] text-white/60"
                      >
                        {topic}
                      </span>
                    ))}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
