/**
 * Terminal output helpers. Colour follows the usual contract: on for a TTY,
 * off when piped, NO_COLOR wins, FORCE_COLOR overrides, --no-color last.
 * Labels stay plain words so `rstcli … | grep fail` works in every terminal.
 */
import { home } from './config.js';

let colorOverride: boolean | null = null;
export const setColor = (on: boolean) => {
  colorOverride = on;
};

export function colorEnabled(): boolean {
  if (colorOverride !== null) return colorOverride;
  if (process.env.NO_COLOR) return false;
  if (process.env.FORCE_COLOR && process.env.FORCE_COLOR !== '0') return true;
  return Boolean(process.stdout.isTTY);
}

const paint = (code: number) => (s: string) => (colorEnabled() ? `\x1b[${code}m${s}\x1b[0m` : s);
export const bold = paint(1);
export const dim = paint(2);
export const red = paint(31);
export const green = paint(32);
export const yellow = paint(33);
export const cyan = paint(36);

/**
 * --verbose: echo captured installer output instead of only the last lines.
 * --json: machine output only — every human line is suppressed.
 */
export const flags = { verbose: false, json: false };

/** How many warn/fail lines this process printed — doctor's closing line reads it. */
export const tally = { warn: 0, fail: 0 };

const line = (label: string, tint: (s: string) => string) => (m: string) => {
  if (label === 'warn') tally.warn++;
  if (label === 'fail') tally.fail++;
  console.log(`  ${tint(label.padEnd(4))}  ${m}`);
};

export const ok = line('ok', green);
export const warn = line('warn', yellow);
export const fail = line('fail', red);
/** Nothing went wrong, nothing happened — already installed, dry run. */
export const skip = line('skip', dim);
/** A step the user has to do by hand. */
export const info = line('info', cyan);

/** Plan markers, terraform-style: + install, ~ upgrade, - remove, = unchanged, * by hand. */
// Getters: colour is decided per call, after --no-color has been parsed.
export const mark = {
  get add() {
    return green('+');
  },
  get change() {
    return cyan('~');
  },
  get remove() {
    return red('-');
  },
  get same() {
    return dim('=');
  },
  get manual() {
    return yellow('*');
  },
};

export const elapsed = (since: number) => dim(`· ${((Date.now() - since) / 1000).toFixed(1)}s`);

/** A cell is plain text, or text plus the colour to apply after padding. */
export type Cell = string | [string, (s: string) => string];

/** Display form of a path: the home directory becomes `~`. Never used for the real file operations. */
export function shortPath(file: string): string {
  const h = home();
  return file.startsWith(h) ? `~${file.slice(h.length)}` : file;
}

/** Cuts `s` to `max` cells with an ellipsis; no-op when it already fits. */
export const truncate = (s: string, max: number) => (max > 1 && s.length > max ? `${s.slice(0, max - 1)}…` : s);

/**
 * Columns sized to their content; the last column is never padded and is the
 * one that gets cut when the row would wrap the terminal.
 */
export function table(header: string[], rows: Cell[][]) {
  const text = (c: Cell) => (typeof c === 'string' ? c : c[0]);
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => text(r[i]).length)));
  const fixed = widths.slice(0, -1).reduce((a, b) => a + b + 2, 0);
  const lastMax = process.stdout.isTTY && process.stdout.columns ? process.stdout.columns - fixed : Infinity;
  const render = (row: Cell[], tint?: (s: string) => string) =>
    row
      .map((c, i) => {
        const last = i === row.length - 1;
        const padded = last ? truncate(text(c), lastMax) : text(c).padEnd(widths[i]);
        return tint ? tint(padded) : typeof c === 'string' ? padded : c[1](padded);
      })
      .join('  ')
      .trimEnd();
  console.log(render(header, dim));
  for (const r of rows) console.log(render(r));
}

/**
 * A transient "probing…" line on stderr while a blocking probe runs, erased
 * when it is done. Only on a terminal — pipes and --json never see it.
 */
export function status<T>(message: string, work: () => T): T {
  const show = process.stderr.isTTY && !flags.json;
  if (show) process.stderr.write(dim(message));
  try {
    return work();
  } finally {
    if (show) process.stderr.write('\r\x1b[K');
  }
}

/** Indents a block of captured output so it reads as belonging to the line above. */
export const indent = (text: string) =>
  text
    .trimEnd()
    .split(/\r?\n/)
    .map((l) => `      ${l}`)
    .join('\n');
