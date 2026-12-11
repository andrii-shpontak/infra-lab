import { encodeShareHash, type LabProject } from '../engine';
import { labStore } from '../store';

export function exportProject(project: LabProject): void {
  const blob = new Blob([JSON.stringify(project, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${project.name}.infra-lab.json`;
  link.click();
  URL.revokeObjectURL(url);
}

export function copyShareLink(project: LabProject): void {
  const encoded = encodeShareHash(project);
  if (!encoded.ok) {
    labStore.getState().showToast('error', encoded.error);
    return;
  }
  const url = `${location.origin}${location.pathname}${encoded.hash}`;
  const secrets =
    encoded.strippedSecrets > 0
      ? ` ${String(encoded.strippedSecrets)} secret values were left out.`
      : '';
  navigator.clipboard.writeText(url).then(
    () => {
      labStore.getState().showToast('info', `Share link copied.${secrets}`);
    },
    () => {
      labStore.getState().showToast('error', 'Could not copy to the clipboard.');
    },
  );
}
