export interface VariableRef {
  nodeName: string | null;
  key: string;
  raw: string;
  start: number;
  end: number;
}

const REFERENCE_PATTERN = /\$\{\{\s*(?:([a-z][a-z0-9-]*)\.)?([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;

export function parseReferences(value: string): VariableRef[] {
  return Array.from(value.matchAll(REFERENCE_PATTERN), (match) => ({
    nodeName: match[1] ?? null,
    key: match[2] ?? '',
    raw: match[0],
    start: match.index,
    end: match.index + match[0].length,
  }));
}
