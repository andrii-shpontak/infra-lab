import { Shell } from '../dialogs';
import { IncidentStarter } from './IncidentStarter';
import { MissionList } from './MissionList';

export function MissionsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Shell
      open={open}
      onOpenChange={onOpenChange}
      title="Missions"
      description="Each mission starts a new project with a problem to solve."
    >
      <IncidentStarter
        onStart={() => {
          onOpenChange(false);
        }}
      />
      <MissionList
        onStart={() => {
          onOpenChange(false);
        }}
      />
    </Shell>
  );
}
