import type { TraceLocation } from '../reachability/types';
import type { LineSpan } from './types';

/** Line-oriented writer for configs that are not YAML; tracks which lines belong to which node. */
export class LineWriter {
  readonly spans: LineSpan[] = [];
  private readonly out: string[] = [];
  private depth = 0;

  constructor(private readonly unit: string = '\t') {}

  /** 1-based number of the next line to be written. */
  get nextLine(): number {
    return this.out.length + 1;
  }

  line(text = ''): this {
    this.out.push(text === '' ? '' : this.unit.repeat(this.depth) + text);
    return this;
  }

  /** Lines written inside `body` are indented one level deeper. */
  indent(body: () => void): this {
    this.depth += 1;
    body();
    this.depth -= 1;
    return this;
  }

  /** Records the lines written by `body` as the lines that configure `at`. */
  span(at: TraceLocation, body: () => void): this {
    const from = this.nextLine;
    body();
    if (this.nextLine > from) this.spans.push({ at, from, to: this.nextLine - 1 });
    return this;
  }

  toString(): string {
    return `${this.out.join('\n')}\n`;
  }
}
