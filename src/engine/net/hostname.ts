const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i;

/** A DNS host name; one trailing dot (the absolute form) is accepted. */
export function isHostname(value: string, options: { requireDot?: boolean } = {}): boolean {
  const name = value.endsWith('.') ? value.slice(0, -1) : value;
  if (name.length === 0 || name.length > 253) return false;
  const labels = name.split('.');
  if (options.requireDot === true && labels.length < 2) return false;
  return labels.every((label) => LABEL.test(label));
}
