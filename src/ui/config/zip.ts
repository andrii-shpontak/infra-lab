import { strToU8, zipSync, type Zippable } from 'fflate';
import type { GeneratedFile } from '../../engine';

const UNIX = 3;
const EXECUTABLE = (0o100755 << 16) >>> 0;
const EXECUTABLE_FILES = ['ufw.sh', 'cloud-firewall.sh', 'verify.sh'];

/** Also the folder you `cd` into after unzipping, so it stays shell-friendly: `Mission 6` → `mission-6`. */
export function archiveName(projectName: string): string {
  const slug = projectName
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/^[-.]+|-+$/g, '');
  return slug === '' ? 'infra-lab' : slug;
}

/** Every file inside `<project-name>/`, with the shell scripts marked executable. */
export function zipEntries(projectName: string, files: readonly GeneratedFile[]): Zippable {
  const root = archiveName(projectName);
  const entries: Zippable = {};
  for (const file of files) {
    const data = strToU8(file.content);
    const name = file.path.slice(file.path.lastIndexOf('/') + 1);
    entries[`${root}/${file.path}`] = EXECUTABLE_FILES.includes(name)
      ? [data, { os: UNIX, attrs: EXECUTABLE }]
      : data;
  }
  return entries;
}

export function downloadZip(projectName: string, files: readonly GeneratedFile[]): void {
  const bytes = zipSync(zipEntries(projectName, files));
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${archiveName(projectName)}.zip`;
  link.click();
  URL.revokeObjectURL(url);
}
