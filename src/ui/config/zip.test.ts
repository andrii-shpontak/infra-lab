import { unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { generateProject } from '../../engine';
import { firewallProject } from '../../engine/generators/testProjects';
import { first } from '../../engine/testing';
import { archiveName, zipEntries } from './zip';

describe('archiveName', () => {
  it('replaces characters that break paths and falls back when nothing is left', () => {
    expect(archiveName('my/project: v2')).toBe('my-project-v2');
    expect(archiveName('Mission 6')).toBe('mission-6');
    expect(archiveName('  ')).toBe('infra-lab');
  });
});

describe('zipEntries', () => {
  const { files } = generateProject(firewallProject());
  const modes = new Map<string, number>();
  const unzipped = unzipSync(zipSync(zipEntries('My Lab', files)), {
    filter(file) {
      modes.set(file.name, file.attrs >>> 16);
      return true;
    },
  });

  it('puts every file under the project folder with its content', () => {
    expect(Object.keys(unzipped).sort()).toEqual(files.map((f) => `my-lab/${f.path}`).sort());
    const readme = first(files.filter((f) => f.path === 'README.md'));
    expect(new TextDecoder().decode(unzipped['my-lab/README.md'])).toBe(readme.content);
  });

  it('marks only the firewall scripts executable', () => {
    const executable = [...modes].filter(([, mode]) => (mode & 0o111) !== 0).map(([name]) => name);
    expect(executable.length).toBeGreaterThan(0);
    expect(
      executable.every((name) => name.endsWith('ufw.sh') || name.endsWith('cloud-firewall.sh')),
    ).toBe(true);
    expect(modes.get('my-lab/README.md')).not.toBe(0o100755);
  });
});
