'use client';

import * as React from 'react';
import type { MawyEditorStatusItem, MawyLocale } from '../../types.js';
import { fill, type MawyStrings } from '../../internal/i18n.js';
import {
  caretAt,
  countBytes,
  countCharacters,
  countLines,
  countWords
} from '../../internal/status.js';

/** How a number is written on the bar: whole, and to one and two places. */
interface Formats {
  whole: Intl.NumberFormat;
  tenths: Intl.NumberFormat;
  hundredths: Intl.NumberFormat;
}

/**
 * A byte count, as a size somebody reads rather than as a number.
 *
 * Always to the same number of places, `2.0 KB` rather than `2 KB`, which is
 * what the Flutter package writes: a size that dropped its last place whenever
 * it came out round was a cell that changed width on a key that changed nothing
 * else, and moved every cell beside it.
 */
function formatBytes(bytes: number, formats: Formats): string {
  if (bytes < 1024) {
    return `${formats.whole.format(bytes)} B`;
  }

  const kilobytes = bytes / 1024;

  return kilobytes < 1024
    ? `${formats.tenths.format(Math.round(kilobytes * 10) / 10)} KB`
    : `${formats.hundredths.format(Math.round((kilobytes / 1024) * 100) / 100)} MB`;
}

export interface MawyEditorStatusProps {
  value: string;
  selection: { start: number; end: number };
  items: readonly MawyEditorStatusItem[];
  strings: MawyStrings;
  locale: MawyLocale;
}

/**
 * The line the editor draws along its bottom edge.
 *
 * Everything on it is derived from the document and the selection, so it is
 * recomputed on a keystroke — which is why the two expensive counts sit behind
 * their own memo and the cheap ones do not bother.
 */
export function MawyEditorStatus({
  value,
  selection,
  items,
  strings,
  locale
}: MawyEditorStatusProps): React.ReactElement {
  // In the language of the words around the numbers, which is `strings.lang`
  // and is `locale` unless an application said otherwise. A tag no engine
  // knows is a `RangeError` here, and a count of words is not worth a crash.
  const formats = React.useMemo((): Formats => {
    const make = (places: number) => {
      const options = { minimumFractionDigits: places, maximumFractionDigits: places };

      try {
        return new Intl.NumberFormat(strings.lang || locale, options);
      } catch {
        return new Intl.NumberFormat(locale, options);
      }
    };

    return { whole: make(0), tenths: make(1), hundredths: make(2) };
  }, [locale, strings.lang]);

  const counts = React.useMemo(
    () => ({
      lines: countLines(value),
      words: countWords(value),
      characters: countCharacters(value),
      bytes: countBytes(value)
    }),
    [value]
  );

  const at = React.useMemo(
    () => caretAt(value, selection.start, selection.end),
    [value, selection.start, selection.end]
  );

  const counted: Partial<Record<MawyEditorStatusItem, string>> = {
    lines: `${formats.whole.format(counts.lines)} ${strings.statusLines}`,
    words: `${formats.whole.format(counts.words)} ${strings.statusWords}`,
    characters: `${formats.whole.format(counts.characters)} ${strings.statusCharacters}`,
    size: formatBytes(counts.bytes, formats)
  };

  // The widest each count has been, kept from one render to the next and set
  // during this one, so the cell is open to a new digit on the frame that first
  // draws it rather than on the one after.
  //
  // The figures are all one width, so a count changes width only when it gains
  // or loses a digit, and then every cell before it on the bar moved: `99` to
  // `100` and back, typed and deleted, shuffled the bar on each key. The widest
  // is drawn as well, unseen and in the same place as the count, which holds
  // the cell open to it: the same words in the same type, where a width written
  // in `ch` is a guess at the digits and wrong for the separators between them.
  // It grows and is never given back, so the bar moves once when a count
  // reaches a new digit and then stays.
  //
  // Kept for one set of words: in another language the widest count is other
  // words, and the old ones would hold the cell open to a width nothing on the
  // bar has any more.
  const said = [
    strings.lang,
    locale,
    strings.statusLines,
    strings.statusWords,
    strings.statusCharacters
  ].join('\n');
  const [widest, setWidest] = React.useState<{
    said: string;
    cells: Partial<Record<MawyEditorStatusItem, string>>;
  }>({ said, cells: {} });
  let grown = widest.said === said ? widest : { said, cells: {} };

  for (const item of items) {
    const now = counted[item];

    if (now !== undefined && now.length > (grown.cells[item]?.length ?? 0)) {
      grown = { said, cells: { ...grown.cells, [item]: now } };
    }
  }

  if (grown !== widest) {
    setWidest(grown);
  }

  // The caret's place at the start of the bar and everything else at the end,
  // where a cell that changes width moves nothing but the cells before it in
  // its own group: with the place first and the counts after it, the column
  // going from `9` to `10` moved every count along with it, and so did a
  // selection's count coming and going.
  const start: React.ReactNode[] = [];
  const end: React.ReactNode[] = [];

  // Keyed by place rather than by name, since nothing stops an application
  // asking for a count twice.
  for (const [index, item] of items.entries()) {
    const count = counted[item];

    if (item === 'position') {
      start.push(
        <span key={index} className="mawy-status-cell">
          {fill(strings.statusPosition, {
            L: formats.whole.format(at.line),
            C: formats.whole.format(at.column)
          })}
        </span>
      );
    } else if (item === 'selection') {
      if (at.selected > 0) {
        end.push(
          <span key={index} className="mawy-status-cell">
            {fill(strings.statusSelected, { N: formats.whole.format(at.selected) })}
          </span>
        );
      }
    } else if (count !== undefined) {
      end.push(
        <span
          key={index}
          className="mawy-status-cell mawy-status-count"
          data-mawy-widest={grown.cells[item]}
        >
          <span>{count}</span>
        </span>
      );
    }
  }

  return (
    <p className="mawy-status" lang={strings.lang}>
      {/* A word rather than an `aria-label`, which is what this used to have:
          an `aria-label` on a paragraph names something that has no name to
          give, and most screen readers read the text and drop the label. The
          Flutter package says the same word the same way round, before the
          counts. */}
      <span className="mawy-visually-hidden">{strings.status}</span>
      {start.length ? <span className="mawy-status-start">{start}</span> : null}
      {end.length ? <span className="mawy-status-end">{end}</span> : null}
    </p>
  );
}

/** Everything, in the order it is drawn when `status` is just `true`. */
export const DEFAULT_STATUS: readonly MawyEditorStatusItem[] = [
  'position',
  'selection',
  'lines',
  'words',
  'characters',
  'size'
];
