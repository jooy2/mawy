/**
 * What a formatting command does to a document.
 *
 * Pure functions over `{ value, start, end }` and nothing else: no element, no
 * event, no React. That is what makes them testable at all — the alternative is
 * a test that has to mount an editor to find out what Cmd+B does to a list
 * item — and it is also what will let the WYSIWYG surface reuse them.
 *
 * Every command is a *toggle*. Pressing Cmd+B on bold text unbolds it, which
 * sounds obvious and is the half people leave out.
 */

import type { MdCode, MdList, MdListItem, MdNode, MdRange, MdTable } from './markdown/ast.js';
import { documentOf } from './markdown/parsed.js';

export interface EditState {
  value: string;
  start: number;
  end: number;
}

export type MawyCommand =
  | 'bold'
  | 'italic'
  | 'strikethrough'
  | 'code'
  | 'link'
  | 'image'
  | 'heading1'
  | 'heading2'
  | 'heading3'
  | 'paragraph'
  | 'quote'
  | 'bulletList'
  | 'orderedList'
  | 'taskList'
  | 'codeBlock'
  | 'rule'
  | 'footnote';

/* -------------------------------------------------------------------------
 * Lines
 * ---------------------------------------------------------------------- */

/**
 * Where the line an offset is on starts.
 *
 * Asked to look from before the start of a string, `lastIndexOf` looks at its
 * first character instead of finding nothing, so without the guard a document
 * that opens with a line ending has a first line that starts after it.
 */
function lineStartOf(value: string, offset: number): number {
  return offset > 0 ? value.lastIndexOf('\n', offset - 1) + 1 : 0;
}

/** The offsets of the first and last line the selection touches. */
function lineRange(value: string, start: number, end: number): [number, number] {
  const from = lineStartOf(value, start);
  const to = value.indexOf('\n', end);

  return [from, to === -1 ? value.length : to];
}

/**
 * Every line the selection touches, rewritten.
 *
 * The selection is put back around the whole of the rewritten block rather than
 * being tracked character by character. A command that changes the marker on
 * four lines has no honest answer for "where was the caret" anyway, and leaving
 * the block selected is what lets the next command act on the same lines.
 */
function mapLines(state: EditState, rewrite: (lines: string[]) => string[]): EditState {
  const [from, to] = lineRange(state.value, state.start, state.end);
  const before = state.value.slice(from, to);
  const block = rewrite(before.split('\n')).join('\n');
  const value = state.value.slice(0, from) + block + state.value.slice(to);

  // A caret, or a selection inside one line, is somewhere in the words rather
  // than around a block, and stays there: moved along by whatever the marker in
  // front of the words became. A caret selected into the whole line was typed
  // over by the next letter, which on the drawn document is the marker and all.
  // A whole line selected stays selected, so the next command acts on it too.
  if (!before.includes('\n') && !(state.start === from && state.end === to && from !== to)) {
    return {
      value,
      start: from + shifted(before, block, state.start - from),
      end: from + shifted(before, block, state.end - from)
    };
  }

  return { value, start: from, end: from + block.length };
}

/**
 * Where a place in a line is once only the front of the line has changed.
 *
 * What the commands rewrite is a marker, and what comes after it is left as it
 * was, so the words the two lines end with are the same words. A place in them
 * moves by however much longer the front became; a place in the old marker is
 * at the end of the new one.
 */
function shifted(was: string, now: string, at: number): number {
  let same = 0;

  while (
    same < was.length &&
    same < now.length &&
    was[was.length - 1 - same] === now[now.length - 1 - same]
  ) {
    same += 1;
  }

  const old = was.length - same;
  const fresh = now.length - same;

  return at <= old ? fresh : at + fresh - old;
}

/** The indentation a line opens with, so a marker goes after it and not before. */
function indentOf(line: string): string {
  return /^[ \t]*/.exec(line)?.[0] ?? '';
}

const MARKERS: Record<string, RegExp> = {
  quote: /^[ \t]*> ?/,
  bulletList: /^[ \t]*[-*+] (?!\[[ xX]\] )/,
  taskList: /^[ \t]*[-*+] \[[ xX]\] /,
  orderedList: /^[ \t]*\d{1,9}[.)] /,
  heading: /^[ \t]*#{1,6} /
};

/** Every marker off the front of a line, so one command can replace another. */
function bare(line: string): string {
  let out = line;

  for (const pattern of Object.values(MARKERS)) {
    out = out.replace(pattern, indentOf(out));
  }

  return out;
}

/**
 * A marker put on the front of every line the selection touches, or taken off.
 *
 * `blanks` says whether a line with nothing on it takes one too, and the two
 * answers are not a preference. A quotation has to write its marker on the
 * blank line between its paragraphs, or what was one quotation with a break in
 * it becomes two quotations. A list must not: a bullet with nothing after it is
 * an empty item somebody has to go back and delete, which is what quoting two
 * paragraphs as a list used to leave behind — and what `toggleOrdered` beside
 * this has always got right.
 */
function togglePrefix(
  state: EditState,
  kind: keyof typeof MARKERS,
  prefix: string,
  blanks: boolean
): EditState {
  let off = false;
  const write = (from: EditState) =>
    mapLines(from, (lines) => {
      const content = lines.filter((line) => line.trim());
      const on = content.length > 0 && content.every((line) => MARKERS[kind].test(line));

      off = on;

      // Each item a paragraph of its own. A quotation's lines are one paragraph
      // already, and stay one.
      if (on) {
        return blanks ? lines.map(bare) : paragraphs(lines.map(bare));
      }

      return lines.map((line) => {
        if (!line.trim()) {
          // A line of its own is where the caret is, and a marker is what was
          // asked for there — the empty item or quotation the next words go in.
          // Among other lines it is the marker without the space after it, there
          // being nothing for the space to be in front of.
          return lines.length === 1
            ? indentOf(line) + prefix
            : blanks
              ? indentOf(line) + prefix.trimEnd()
              : line;
        }

        return indentOf(line) + prefix + bare(line).trimStart();
      });
    });
  const after = write(state);

  if (off) {
    return setApart(state, after);
  }

  return kind === 'quote' ? after : listedUnder(state, after, write);
}

/**
 * Lines that were list items, each made a paragraph of its own.
 *
 * Without the marker, two items one under the other are two lines of one
 * paragraph, and a list taken off three items drew one line of words. A blank
 * line goes between any two that have words on them.
 */
function paragraphs(lines: string[]): string[] {
  const out: string[] = [];

  for (const line of lines) {
    if (line.trim() && out.length > 0 && out[out.length - 1].trim()) {
      out.push('');
    }

    out.push(line);
  }

  return out;
}

/**
 * The lines a list or a quotation was just taken off, set apart from the lines
 * either side of them.
 *
 * A line of words straight under a list item or a quoted line is that block's
 * lazy continuation to CommonMark, so an item taken out of the middle of a list
 * went up into the item above and was drawn on the end of its words. A blank
 * line either side makes it the paragraph of its own it was meant to be, and
 * leaves what is above and below it the list it was. Where the line beside it is
 * blank already, or there is none, nothing is written.
 */
function setApart(state: EditState, after: EditState): EditState {
  const [from, to] = lineRange(state.value, state.start, state.end);
  const { value } = after;
  const stop = to + value.length - state.value.length;
  const head = from >= 2 ? value.lastIndexOf('\n', from - 2) + 1 : 0;
  const tail = value.indexOf('\n', stop + 1);
  const above = from > 0 && value.slice(head, from - 1).trim() !== '';
  const below =
    stop < value.length && value.slice(stop + 1, tail === -1 ? value.length : tail).trim() !== '';
  const shift = above ? 1 : 0;

  return {
    value:
      value.slice(0, from) +
      (above ? '\n' : '') +
      value.slice(from, stop) +
      (below ? '\n' : '') +
      value.slice(stop),
    start: after.start + shift,
    end: after.end + shift
  };
}

/**
 * A numbered list over every line the selection touches, or off it. The items
 * are counted from one, or from one more than the item above them where they
 * carry a list on. See `listedUnder`.
 */
function toggleOrdered(state: EditState): EditState {
  let off = false;
  const write = (from: EditState, first = 1) =>
    mapLines(from, (lines) => {
      const content = lines.filter((line) => line.trim());
      const on = content.length > 0 && content.every((line) => MARKERS.orderedList.test(line));
      let number = first - 1;

      off = on;

      if (on) {
        return paragraphs(lines.map(bare));
      }

      return lines.map((line) => {
        // Blank lines inside the block keep their place and do not take a
        // number, and a blank line on its own is the first item, still to be
        // written.
        if (!line.trim()) {
          return lines.length === 1 ? `${indentOf(line)}${first}. ` : line;
        }

        number += 1;

        return `${indentOf(line)}${number}. ${bare(line).trimStart()}`;
      });
    });
  const after = write(state);

  if (off) {
    return setApart(state, after);
  }

  return listedUnder(state, after, (joined, above) => write(joined, (above ?? 0) + 1));
}

/**
 * Lines just made list items, carried on from the list above them where the
 * blank line between made the two one loose list.
 *
 * A marker written a blank line under an item that it continues is more of
 * that list to CommonMark, and one blank line between two of its items makes
 * the whole list loose: every item a paragraph, further from the next, and a
 * task's box on the line over its words. The list button on the paragraph a
 * list was left for did that, where typing the marker there carries the list
 * on. The blank lines go where the list above was a tight one and what is left
 * is still one, and the lines are written again under it, so that numbers
 * count on from the item above rather than starting over at one.
 *
 * A list that was loose already, such as an item already in it being made a
 * task, is the author's and is left loose.
 */
function listedUnder(
  state: EditState,
  after: EditState,
  write: (joined: EditState, above: number | null) => EditState
): EditState {
  const [from] = lineRange(state.value, state.start, state.end);
  const stop = after.value.indexOf('\n', from);
  const first = after.value.slice(from, stop === -1 ? after.value.length : stop);
  const read = documentOf(after.value);
  const blocks = [...read.root.children, ...read.footnotes];
  let place: { list: MdList; index: number } | null = null;

  // An item starts at its marker, or at the start of its line where the spaces
  // in front of the marker are its own rather than those of an item it is in.
  for (let at = from + indentOf(first).length; at >= from && !place; at -= 1) {
    place = itemIn(blocks, at);
  }

  if (!place || place.index === 0 || !place.list.loose) {
    return after;
  }

  // Everything above the first line is what it was, so an offset there is the
  // same offset in the document before the edit.
  const above = place.list.children[place.index - 1];
  const close = state.value.indexOf('\n', above.range.end);

  if (close === -1 || close + 1 >= from || state.value.slice(close, from).trim()) {
    return after;
  }

  const was = documentOf(state.value);
  const before = itemIn([...was.root.children, ...was.footnotes], above.range.start);

  if (!before || before.list.loose) {
    return after;
  }

  const gone = from - close - 1;
  const next = write(
    {
      value: state.value.slice(0, close + 1) + state.value.slice(from),
      start: state.start - gone,
      end: state.end - gone
    },
    place.list.ordered ? ordinalOf(after.value, above) : null
  );
  const now = documentOf(next.value);
  const joined = itemIn([...now.root.children, ...now.footnotes], above.range.start);

  return joined && !joined.list.loose ? next : after;
}

/**
 * A heading of this depth over every line the selection touches, or off it.
 *
 * Whether it is already on is read from the lines with something on them, the
 * way it is for every other marker: a blank line is not a heading that failed
 * to be one, and counting it as a line that did not match made a selection with
 * a paragraph break in it impossible to toggle off. A blank line is left alone
 * on the way in, too — `# ` on its own is a heading with nothing in it.
 */
export function toggleHeading(state: EditState, depth: number): EditState {
  // A heading is a block, and a cell of a table holds none. See `BLOCK_COMMANDS`.
  // Nor is a `#` in a code block a heading. See `commandWorks`.
  if (inTable(state) || inCode(state)) {
    return state;
  }

  const hashes = '#'.repeat(depth);
  const already = new RegExp(`^[ \\t]*${hashes} `);

  return mapLines(state, (lines) => {
    const content = lines.filter((line) => line.trim());
    const on = content.length > 0 && content.every((line) => already.test(line));

    return lines.map((line) => {
      if (on || depth === 0) {
        return bare(line);
      }

      return line.trim()
        ? `${indentOf(line)}${hashes} ${bare(line).trimStart()}`
        : lines.length === 1
          ? `${indentOf(line)}${hashes} `
          : line;
    });
  });
}

/* -------------------------------------------------------------------------
 * Wrapping
 * ---------------------------------------------------------------------- */

/**
 * A marker put around the selection, or taken back off it.
 *
 * Both sides of "already wrapped" are checked: the markers may be inside the
 * selection, because the reader selected them, or outside it, because they
 * double-clicked the word between them. Only the second is ever thought of.
 *
 * Inside a run of the same formatting it comes off instead, which is what the
 * button being drawn pressed there promises. A caret among the run's words
 * takes the whole run off. Some of its words selected take the formatting off
 * those and leave the rest in it, as two runs either side; the whole of them
 * selected takes it off all of them. A caret was given a pair of markers of its
 * own, and in a code span that is a second span in the middle of the first.
 * See `formattedRun`.
 *
 * Put on, the markers go around the words and not around the spaces either
 * side of them: a run of formatting cannot open before a space or close after
 * one, so `** bold**` is two asterisks and a word, and a word double-clicked in
 * a browser that selects the space after it was written that way. Italic is
 * written with `*` where a letter or a digit is beside it, because `_` inside a
 * word is not emphasis.
 */
function toggleWrap(state: EditState, command: MawyCommand, marker: string): EditState {
  const { value, start, end } = state;
  const selected = value.slice(start, end);
  const width = marker.length;
  const run = formattedRun(value, start, end, command);

  if (run && !(start === run.range.start && end === run.range.end)) {
    return unwrapped(value, start, end, run);
  }

  if (selected.length >= width * 2 && selected.startsWith(marker) && selected.endsWith(marker)) {
    const inner = selected.slice(width, -width);

    return {
      value: value.slice(0, start) + inner + value.slice(end),
      start,
      end: start + inner.length
    };
  }

  if (value.slice(start - width, start) === marker && value.slice(end, end + width) === marker) {
    return {
      value: value.slice(0, start - width) + selected + value.slice(end + width),
      start: start - width,
      end: end - width
    };
  }

  const words = selected.trim();
  const from = words ? start + (selected.length - selected.trimStart().length) : start;
  const to = words ? from + words.length : end;
  const mark =
    marker === '_' && (WORDY.test(value[from - 1] ?? '') || WORDY.test(value[to] ?? ''))
      ? '*'
      : marker;

  return {
    value: value.slice(0, from) + mark + value.slice(from, to) + mark + value.slice(to),
    // An empty selection leaves the caret between the two markers, ready to
    // type; a real one stays around the words it was around.
    start: from + width,
    end: to + width
  };
}

/** A letter or a digit, which `_` beside it is a character of the word rather than emphasis. */
const WORDY = /[\p{L}\p{N}]/u;

/** A run of one kind of formatting: where it is written, and where its words are. */
export interface MawyRun {
  range: MdRange;
  start: number;
  end: number;
}

/** The node each wrapping command writes. */
const RUN_NODES: Partial<Record<MawyCommand, MdNode['type']>> = {
  bold: 'strong',
  italic: 'emphasis',
  strikethrough: 'delete',
  code: 'inlineCode'
};

/**
 * The innermost run of a command's formatting whose words hold the selection,
 * or `null`.
 *
 * A caret anywhere among the words or at either end of them; a selection
 * inside them, or the run itself with its markers. Read out of the parse
 * rather than off the characters beside the selection, which said a bold word
 * was bold only where the selection ended exactly at its markers: selected in
 * the middle, it was a bold word the bold button was not drawn pressed for.
 *
 * Where the words start is counted off the markers in front of them, which is
 * the run of the same character the node opens with: two for bold, one for
 * italic, and all of them for strikethrough and code, whose runs can be longer.
 */
export function formattedRun(
  value: string,
  start: number,
  end: number,
  command: MawyCommand
): MawyRun | null {
  const type = RUN_NODES[command];

  if (!type || !/[*_~`]/.test(value)) {
    return null;
  }

  const document = documentOf(value);
  let found: MawyRun | null = null;

  const walk = (nodes: readonly MdNode[]) => {
    for (const node of nodes) {
      if (start < node.range.start || end > node.range.end) {
        continue;
      }

      if (node.type === type) {
        const character = value[node.range.start];
        let width = 0;

        while (
          width < (node.range.end - node.range.start) / 2 &&
          value[node.range.start + width] === character &&
          (type !== 'strong' || width < 2) &&
          (type !== 'emphasis' || width < 1)
        ) {
          width += 1;
        }

        const run = {
          range: node.range,
          start: node.range.start + width,
          end: node.range.end - width
        };

        if (
          (start >= run.start && end <= run.end) ||
          (start === node.range.start && end === node.range.end)
        ) {
          found = run;
        }
      }

      if ('children' in node) {
        walk(node.children as MdNode[]);
      }
    }
  };

  walk([...document.root.children, ...document.footnotes]);

  return found;
}

/**
 * A run's formatting taken off what is selected of it: off the whole run for a
 * caret or for all of its words, and off the words selected otherwise, with
 * the rest left formatted either side. See `toggleWrap`.
 */
function unwrapped(value: string, start: number, end: number, run: MawyRun): EditState {
  const opening = value.slice(run.range.start, run.start);
  const closing = value.slice(run.end, run.range.end);

  if (start === end || (start === run.start && end === run.end)) {
    const words = value.slice(run.start, run.end);
    const at = (place: number) =>
      Math.min(Math.max(place - opening.length, run.range.start), run.range.start + words.length);

    return {
      value: value.slice(0, run.range.start) + words + value.slice(run.range.end),
      start: at(start),
      end: at(end)
    };
  }

  // `_` beside a letter is not emphasis, and the two halves now have one.
  const open = opening.replace(/_/g, '*');
  const close = closing.replace(/_/g, '*');
  const before = value.slice(run.start, start);
  const after = value.slice(end, run.end);
  const head = before.trimEnd();
  const tail = after.trimStart();
  const left = (head ? open + head + close : '') + before.slice(head.length);
  const right = after.slice(0, after.length - tail.length) + (tail ? open + tail + close : '');
  const from = run.range.start + left.length;

  return {
    value:
      value.slice(0, run.range.start) +
      left +
      value.slice(start, end) +
      right +
      value.slice(run.range.end),
    start: from,
    end: from + end - start
  };
}

/**
 * A link, or an image, which is a link written with a `!` in front of it.
 *
 * The same command twice over rather than two of them, because the only
 * difference between what they write is that one character — and the halves
 * mean the same things: a URL selected becomes the destination, and anything
 * else becomes the words, or the description a reader who cannot see the
 * image is given.
 */
function insertLink(state: EditState, image: boolean): EditState {
  const { value, start, end } = state;
  const selected = value.slice(start, end);
  const isUrl = /^(?:https?:\/\/|mailto:|\/|\.\/|#)\S*$/.test(selected.trim());

  const mark = image ? '!' : '';
  const label = isUrl ? '' : selected;
  const url = isUrl ? selected.trim() : 'url';
  const text = `${mark}[${label}](${url})`;
  // Whichever half is the placeholder is what comes out selected, so the next
  // thing typed replaces it.
  const at = start + mark.length + (isUrl ? 1 : label.length + 3);

  return {
    value: value.slice(0, start) + text + value.slice(end),
    start: at,
    end: isUrl ? at : at + url.length
  };
}

/**
 * A fence put around the lines the selection touches, or taken off the fenced
 * block the caret is in.
 *
 * Off from anywhere inside the block, rather than only from a selection that
 * holds both fences: a caret inside a code block asking for a code block is
 * asking for it to stop being one, and wrapping the line it is on in fences of
 * its own writes a second block into the middle of the first.
 *
 * A caret stays among the characters it was among, inside the fences on the way
 * in and out of them on the way back — a caret selected around the whole block
 * on the drawn document was one the next letter typed over, fences and all.
 */
function toggleCodeBlock(state: EditState): EditState {
  const { value, start, end } = state;
  const code = fencedAt(value, start);

  if (code && start === end) {
    const { range, content } = code;
    const opening = content.start - range.start;
    const inner = value.slice(content.start, content.end).replace(/\n$/, '');
    const at = Math.min(Math.max(start - opening, range.start), range.start + inner.length);

    return {
      value: value.slice(0, range.start) + inner + value.slice(range.end),
      start: at,
      end: at
    };
  }

  const [from, to] = lineRange(value, start, end);
  const block = value.slice(from, to);
  const lines = block.split('\n');
  const fenced =
    lines.length > 1 && /^ {0,3}```/.test(lines[0]) && /^ {0,3}```/.test(lines[lines.length - 1]);
  const inner = fenced ? lines.slice(1, -1).join('\n') : `\`\`\`\n${block}\n\`\`\``;

  if (start === end) {
    return {
      value: value.slice(0, from) + inner + value.slice(to),
      start: start + 4,
      end: start + 4
    };
  }

  return {
    value: value.slice(0, from) + inner + value.slice(to),
    start: from,
    end: from + inner.length
  };
}

/**
 * The fenced code block a place is inside, between its fences, or `null`.
 *
 * On the fence lines themselves as well, since the opening fence is what a
 * caret put at the start of the block sits on. Not an indented block, which has
 * no fence to take off, and not a document with no fence in it at all, which is
 * the common case and is answered without a parse.
 */
export function fencedAt(value: string, offset: number): MdCode | null {
  if (!value.includes('```') && !value.includes('~~~')) {
    return null;
  }

  const document = documentOf(value);

  return codeNodeAt([...document.root.children, ...document.footnotes], offset);
}

function codeNodeAt(nodes: readonly MdNode[], offset: number): MdCode | null {
  for (const node of nodes) {
    if (offset < node.range.start || offset > node.range.end) {
      continue;
    }

    if (node.type === 'code') {
      return node.content.start > node.range.start ? node : null;
    }

    const inside = 'children' in node ? codeNodeAt(node.children as MdNode[], offset) : null;

    if (inside) {
      return inside;
    }
  }

  return null;
}

/** A label already spoken for, either by a reference or by the note itself. */
const LABELS = /\[\^([^\]\s]+)\]/g;

/** A line that opens a footnote's note. */
const NOTE = /^ {0,3}\[\^[^\]\s]+\]:/;

/**
 * A footnote: its reference where the caret is, its note at the end of the
 * document, and the caret in the note.
 *
 * The two halves are written together because a reference with no note is
 * nothing — the parser draws a footnote only where both are there, so a button
 * that wrote `[^1]` and stopped would leave the document looking exactly as it
 * did. The caret goes to the note rather than staying at the reference, since
 * the note is the part that still has to be written.
 *
 * The number is the first one nothing in the document has taken, counted over
 * every `[^…]` in it rather than over the parse, so a note nobody refers to
 * yet still holds its own number. The note goes at the end, a blank line from
 * whatever is there — or one line ending, where the line above is a note of its
 * own, which keeps them together the way a document that has any writes them.
 *
 * A selection keeps its words and takes the reference at its end, which is
 * where a footnote's mark goes: after what it is a note about.
 */
function insertFootnote(state: EditState): EditState {
  const { value, end } = state;
  const taken = new Set([...value.matchAll(LABELS)].map((found) => found[1]));
  let label = 1;

  while (taken.has(String(label))) {
    label += 1;
  }

  const marked = `${value.slice(0, end)}[^${label}]${value.slice(end)}`;
  const body = marked.replace(/\n+$/, '');
  const last = body.slice(body.lastIndexOf('\n') + 1);
  const want = !body ? 0 : NOTE.test(last) ? 1 : 2;
  const gap = '\n'.repeat(Math.max(0, want - (marked.length - body.length)));
  const text = `${marked}${gap}[^${label}]: `;

  return { value: text, start: text.length, end: text.length };
}

function insertRule(state: EditState): EditState {
  const { value, start, end } = state;
  const before = start > 0 && value[start - 1] !== '\n' ? '\n\n' : '';
  const after = end < value.length && value[end] !== '\n' ? '\n\n' : '\n';
  const text = `${before}---${after}`;

  return {
    value: value.slice(0, start) + text + value.slice(end),
    start: start + text.length,
    end: start + text.length
  };
}

/* -------------------------------------------------------------------------
 * The table of them
 * ---------------------------------------------------------------------- */

/**
 * The commands that make a block of the lines they touch, rather than mark up
 * the words.
 *
 * A cell of a table holds one line of words and nothing else — a row is one
 * line of the file — so none of these has anything to make there. Run from a
 * cell, each wrote its marker at the front of the row, and a row that opens
 * with `- ` is not a row: the table ended on that line. So from a table they do
 * nothing, and `blockCommand` is what a toolbar asks to draw them disabled.
 *
 * The three lists are not among them. A list cannot be put in a cell either,
 * but the way one reads can, and that is what they write there instead. See
 * `toggleCellList`.
 */
const BLOCK_COMMANDS: ReadonlySet<MawyCommand> = new Set<MawyCommand>([
  'heading1',
  'heading2',
  'heading3',
  'paragraph',
  'quote',
  'codeBlock',
  'rule'
]);

/** The commands that write a list, which a cell is given as lines. See `toggleCellList`. */
type ListCommand = 'bulletList' | 'orderedList' | 'taskList';

/** Whether a command makes a block of its lines. See `BLOCK_COMMANDS`. */
export function blockCommand(command: MawyCommand): boolean {
  return BLOCK_COMMANDS.has(command);
}

/** Whether either end of the selection is in a table. */
function inTable(state: EditState): boolean {
  return (
    tableAt(state.value, state.start) !== null ||
    (state.end !== state.start && tableAt(state.value, state.end) !== null)
  );
}

/** Whether either end of the selection is in a fenced code block. */
function inCode(state: EditState): boolean {
  return (
    fencedAt(state.value, state.start) !== null ||
    (state.end !== state.start && fencedAt(state.value, state.end) !== null)
  );
}

/**
 * Whether a command has anything to do where the selection is.
 *
 * Everything in a code block is the characters it is, so there is no formatting
 * in there to turn on or off: `**` put around a word in code is two asterisks
 * and a word, and a `>` somebody typed is a greater-than sign. Run from inside
 * one, every command wrote its markers into the code, and the toolbar read
 * those same markers back and drew its buttons pressed.
 *
 * `codeBlock` is the one that still answers, because it is the way out: a caret
 * in a code block asking for a code block is asking for it to stop being one.
 *
 * A toolbar asks this to draw a control disabled, the way it asks `blockCommand`
 * for the ones a table has no room for.
 */
export function commandWorks(command: MawyCommand, state: EditState): boolean {
  return command === 'codeBlock' || !inCode(state);
}

export function runCommand(command: MawyCommand, state: EditState): EditState {
  // Nothing in a code block is formatting, so nothing but the way out of one
  // has anything to do in there. See `commandWorks`.
  if (!commandWorks(command, state)) {
    return state;
  }

  if (BLOCK_COMMANDS.has(command) && inTable(state)) {
    return state;
  }

  if (
    (command === 'bulletList' || command === 'orderedList' || command === 'taskList') &&
    inTable(state)
  ) {
    return toggleCellList(state, command);
  }

  switch (command) {
    case 'bold':
      return toggleWrap(state, command, '**');
    case 'italic':
      return toggleWrap(state, command, '_');
    case 'strikethrough':
      return toggleWrap(state, command, '~~');
    case 'code':
      return toggleWrap(state, command, '`');
    case 'link':
      return insertLink(state, false);
    case 'image':
      return insertLink(state, true);
    case 'heading1':
      return toggleHeading(state, 1);
    case 'heading2':
      return toggleHeading(state, 2);
    case 'heading3':
      return toggleHeading(state, 3);
    case 'paragraph':
      return toggleHeading(state, 0);
    case 'quote':
      return togglePrefix(state, 'quote', '> ', true);
    case 'bulletList':
      return togglePrefix(state, 'bulletList', '- ', false);
    case 'taskList':
      return togglePrefix(state, 'taskList', '- [ ] ', false);
    case 'orderedList':
      return toggleOrdered(state);
    case 'codeBlock':
      return toggleCodeBlock(state);
    case 'rule':
      return insertRule(state);
    case 'footnote':
      return insertFootnote(state);
    default:
      return state;
  }
}

/**
 * Whether every line the selection touches that has anything on it matches.
 *
 * A line at a time, stopping at the first one that does not — rather than
 * cutting the whole selection into lines and then asking about them. The answer
 * is usually no on the first line, and cutting it up first is the work of the
 * whole selection either way.
 */
function everyLineIs(state: EditState, pattern: RegExp): boolean {
  const [from, to] = lineRange(state.value, state.start, state.end);
  let at = from;
  let any = false;

  while (at < to) {
    const newline = state.value.indexOf('\n', at);
    const end = newline === -1 || newline > to ? to : newline;
    const line = state.value.slice(at, end);

    if (line.trim()) {
      if (!pattern.test(line)) {
        return false;
      }

      any = true;
    }

    at = end + 1;
  }

  return any;
}

/**
 * Whether the selection is already a heading of this depth, for any of the six.
 *
 * `commandActive` answers for the three the default menu offers; an editor told
 * to offer others asks this instead. `toggleHeading` is the command for all six.
 */
export function headingActive(state: EditState, depth: number): boolean {
  // Asked second, because it takes a parse and the pattern almost always says
  // no on its own. See `commandWorks`.
  return everyLineIs(state, new RegExp(`^[ \\t]*${'#'.repeat(depth)} `)) && !inCode(state);
}

/**
 * Whether the selection is already what the command would make it.
 *
 * This is what lets a toolbar button be drawn as pressed, and it matters more
 * than it looks: a toggle that never shows its state is a button you have to
 * press to find out what it does.
 */
export function commandActive(command: MawyCommand, state: EditState): boolean {
  // A `#` or a `>` among the characters of a code block is the character it is
  // rather than a heading or a quotation, so a command that looks on in there
  // is not. Asked second, and only of a command that looked on: the answer
  // takes a parse, and this runs for every button on the toolbar every time the
  // caret moves. See `commandWorks`.
  return activeIn(command, state) && commandWorks(command, state);
}

function activeIn(command: MawyCommand, state: EditState): boolean {
  // Read at the edges of the selection rather than by copying what is between
  // them. A selection can be the whole document, and this runs once for every
  // button on the toolbar every time the caret moves.
  const wrapped = (marker: string): boolean => {
    const { value, start, end } = state;
    const width = marker.length;

    return (
      (end - start >= width * 2 &&
        value.startsWith(marker, start) &&
        value.startsWith(marker, end - width)) ||
      (value.slice(start - width, start) === marker && value.slice(end, end + width) === marker)
    );
  };

  const everyLine = (pattern: RegExp): boolean => everyLineIs(state, pattern);

  // Inside a run of it, read out of the parse, where the characters beside the
  // selection said nothing. See `formattedRun`.
  const formatted = (marker: string): boolean =>
    wrapped(marker) || formattedRun(state.value, state.start, state.end, command) !== null;

  switch (command) {
    case 'bold':
      return formatted('**');
    case 'italic':
      return formatted('_');
    case 'strikethrough':
      return formatted('~~');
    case 'code':
      return formatted('`');
    case 'heading1':
      return everyLine(/^[ \t]*# /);
    case 'heading2':
      return everyLine(/^[ \t]*## /);
    case 'heading3':
      return everyLine(/^[ \t]*### /);
    case 'quote':
      return everyLine(MARKERS.quote);
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
      return everyLine(MARKERS[command]) || cellListActive(state, command);
    case 'codeBlock':
      return state.start === state.end && fencedAt(state.value, state.start) !== null;
    default:
      return false;
  }
}

/* -------------------------------------------------------------------------
 * Enter, inside a list
 * ---------------------------------------------------------------------- */

/**
 * A line that carries a marker down when `Enter` is pressed on it.
 *
 * The `:` is a definition's, and it is on this list rather than beside it
 * because it behaves identically: the next line takes the same marker, and an
 * item still empty gives it up. `:` needs the space after it to be one at all,
 * which is what keeps `:warning:` from being a definition of the line above.
 */
const ITEM = /^([ \t]*)([-*+]|:|(\d{1,9})[.)])([ \t]+)(\[[ xX]\][ \t]+)?(.*)$/;

/**
 * What Enter should do, when the line it was pressed on is a list item.
 *
 * Two behaviours, and the second is the one that makes the first bearable:
 * a new item carries the marker down, and pressing Enter on an item that is
 * still empty takes the marker away instead of making another empty one. Without
 * that, leaving a list means deleting the bullet the editor just helpfully
 * added.
 *
 * `null` when the line is not a list item at all, and Enter is just Enter.
 *
 * `definitionLists` is the parser's own option, and it is here because the `:`
 * on the list above is only a marker where the parser reads one. An editor
 * told not to read definition lists would otherwise carry a marker down a line
 * the document it is editing does not think is a definition at all.
 */
export function continueList(state: EditState, definitionLists = true): EditState | null {
  if (state.start !== state.end) {
    return null;
  }

  const from = lineStartOf(state.value, state.start);
  const line = state.value.slice(from, state.start);
  const own = ITEM.exec(line);

  // A quoted line under an item is the quotation's line rather than the item's
  // words run on, so `Enter` there carries the quotation's marker down and not
  // the bullet. `own` is what tells the two apart: a line that opens an item is
  // the item's however it goes on, and this is a line that does not.
  if (!own && QUOTED_LINE.test(line)) {
    return null;
  }

  const owner = own ? null : ownerOf(state.value, from, state.start);
  const item = own ?? owner?.item;

  if (!item) {
    return null;
  }

  const [, indent, marker, ordinal, space, task, content] = item;

  if (marker === ':' && !definitionLists) {
    return null;
  }

  // `content` stops at the caret, so a caret in front of an item's words is not
  // on an empty item: what is after it is the item being pushed down a line.
  const stop = state.value.indexOf('\n', state.start);
  const rest = state.value.slice(state.start, stop === -1 ? state.value.length : stop);

  if (own && !content.trim() && !rest.trim()) {
    // An empty item: the marker goes, and so does the list. See `partedFrom`
    // for the line ending that keeps it gone, and `countedWithout` for the
    // numbers under it.
    const counted = countedWithout(state.value, from + indent.length);
    const without = counted.slice(0, from) + counted.slice(state.start);
    const parted = partedFrom(without, from);
    const at = from + parted.length;

    return {
      value: without.slice(0, from) + parted + without.slice(from),
      start: at,
      end: at
    };
  }

  const next = ordinal
    ? `${indent}${Number.parseInt(ordinal, 10) + 1}${marker.slice(ordinal.length)}${space}`
    : `${indent}${marker}${space}`;
  // A checked box does not carry its tick down to the next line.
  const text = `\n${next}${task ? '[ ] ' : ''}`;
  const value = ordinal
    ? countedPast(state.value, (owner?.first ?? from) + indent.length, state.start)
    : state.value;

  return {
    value: value.slice(0, state.start) + text + value.slice(state.start),
    start: state.start + text.length,
    end: state.start + text.length
  };
}

/**
 * The items under a numbered item counted one further, for `Enter` to write the
 * next number after the line `after` is on. Read off the document before the
 * new item is in it, because which lines are whose afterwards depends on it:
 * see `countedOn` for a number that gains a digit. `at` is the start of the
 * item `Enter` was pressed in. See `renumbered`.
 */
function countedPast(value: string, at: number, after: number): string {
  const document = documentOf(value);
  const place = itemIn([...document.root.children, ...document.footnotes], at);
  const own = place?.list.ordered ? ordinalOf(value, place.list.children[place.index]) : null;

  if (!place || own === null) {
    return value;
  }

  // The lines of the item under the caret's go with the new item, whose number
  // may be a digit longer.
  const item = place.list.children[place.index];
  const counted = countedOn(value, place.list, place.index, own + 1, own, 0);
  const stop = value.indexOf('\n', after);
  const grown = String(own + 1).length - String(own).length;

  return grown > 0 && stop !== -1 && stop < item.range.end
    ? pushedAlong(counted, stop, item.range.end, at - lineStartOf(value, at), grown)
    : counted;
}

/**
 * The items under the numbered item at `at` counted on from the item above it,
 * for an item that is leaving its list: given up, taken out, or made words. The
 * first number of what is left under it is the one it had, so a list given up
 * in the middle goes on counting where it stopped, as it does in a word
 * processor. Unchanged where `at` is not the start of an item of a numbered
 * list. See `renumbered`.
 */
export function countedWithout(value: string, at: number): string {
  const document = documentOf(value);
  const place = itemIn([...document.root.children, ...document.footnotes], at);
  const own = place?.list.ordered ? ordinalOf(value, place.list.children[place.index]) : null;

  if (!place || own === null) {
    return value;
  }

  const above = place.index > 0 ? ordinalOf(value, place.list.children[place.index - 1]) : null;

  return countedOn(value, place.list, place.index, above ?? own - 1, own, 0);
}

/**
 * A numbered list with the items after one of them counted on from it.
 *
 * `Enter` writes the next number on the item it starts and left every item under
 * it as it was, so a third item pushed in after `2.` read `1.`, `2.`, `3.`, `3.`
 * in the file. CommonMark reads only a list's first number, so the page counted
 * right and the file did not, and a Markdown file is read as a file as often as
 * it is drawn.
 *
 * `at` is the start of the item that is right, and `was` the number the item
 * above the next one had before the edit. Each item after it is counted on only
 * as far as it counted on before: a number that was not one more than the one
 * above it, such as the second `1.` of a list written all in ones, is one its
 * author chose, and it and everything under it are left as they are. Unchanged
 * where `at` is not the start of an item of a numbered list.
 */
export function renumbered(value: string, at: number, was: number): string {
  const document = documentOf(value);
  const place = itemIn([...document.root.children, ...document.footnotes], at);
  const now = place?.list.ordered ? ordinalOf(value, place.list.children[place.index]) : null;

  return place && now !== null
    ? countedOn(value, place.list, place.index, now, was, String(now).length - String(was).length)
    : value;
}

/**
 * The items of a numbered list after the one at `index` counted on from `now`,
 * as far as they counted on from `was`. See `renumbered`.
 *
 * A number that gains a digit moves where the item's words start, and the lines
 * under its first that are its own — a second paragraph, a nested list — have
 * to move with it or they stop being inside it. `grown` is how far the item at
 * `index` itself moved, which only the caller knows.
 */
export function countedOn(
  value: string,
  list: MdList,
  index: number,
  now: number,
  was: number,
  grown: number
): string {
  const changes: { item: MdListItem; number: string | null; grown: number }[] = [
    { item: list.children[index], number: null, grown }
  ];
  let count = now;
  let before = was;

  for (const item of list.children.slice(index + 1)) {
    const own = ordinalOf(value, item);

    if (own !== before + 1) {
      break;
    }

    count += 1;
    before = own;
    changes.push({
      item,
      number: String(count),
      grown: String(count).length - String(own).length
    });
  }

  let next = value;

  // From the bottom up, so that each change leaves every offset above it as the
  // parse said it was.
  for (const { item, number, grown: by } of changes.reverse()) {
    const { start, end } = item.range;
    const first = value.indexOf('\n', start);

    if (by > 0 && first !== -1 && first < end) {
      next = pushedAlong(next, first, end, start - lineStartOf(value, start), by);
    }

    if (number !== null) {
      const width = String(ordinalOf(value, item)).length;

      next = next.slice(0, start) + number + next.slice(start + width);
    }
  }

  return next;
}

/**
 * The lines after the line ending at `from`, up to `to`, that are indented past
 * `column`, moved `by` further in: the lines of an item whose words now start
 * further along. A line with nothing in front of it is the item's words run on,
 * which go wherever the words go, and is left where it is.
 */
function pushedAlong(value: string, from: number, to: number, column: number, by: number): string {
  let next = value;

  // From the bottom up, so each line moved leaves the ones above it in place.
  for (
    let line = to <= 0 ? -1 : value.lastIndexOf('\n', to - 1);
    line >= from;
    line = line <= 0 ? -1 : value.lastIndexOf('\n', line - 1)
  ) {
    const start = line + 1;
    const stop = value.indexOf('\n', start);
    const text = value.slice(start, stop === -1 ? value.length : stop);
    const quotes = /^(?:[ \t]*>[ \t]?)*/.exec(text)?.[0].length ?? 0;
    const lead = /^[ \t]*/.exec(text.slice(quotes))?.[0].length ?? 0;

    if (text.slice(quotes).trim() && quotes + lead > column) {
      next = next.slice(0, start + quotes) + ' '.repeat(by) + next.slice(start + quotes);
    }
  }

  return next;
}

/** The number an item of a numbered list is written with, or `null`. */
export function ordinalOf(value: string, item: MdListItem): number | null {
  const own = /^\d{1,9}/.exec(value.slice(item.range.start, item.range.start + 10));

  return own ? Number.parseInt(own[0], 10) : null;
}

/** The list an item starting at `at` is in, and where in it, or `null`. */
export function itemIn(
  nodes: readonly MdNode[],
  at: number
): { list: MdList; index: number } | null {
  for (const node of nodes) {
    if (at < node.range.start || at > node.range.end) {
      continue;
    }

    if (node.type === 'list') {
      const index = node.children.findIndex((item) => item.range.start === at);

      if (index !== -1) {
        return { list: node, index };
      }
    }

    const inside = 'children' in node ? itemIn(node.children as MdNode[], at) : null;

    if (inside) {
      return inside;
    }
  }

  return null;
}

/**
 * The line ending that has to go in front of the line a given-up marker left
 * behind, or nothing where one would not help.
 *
 * Giving the marker up is the way out of a list, and one line ending does not
 * take the caret out of one: a line of words straight under an item is that
 * item's lazy continuation to CommonMark, drawn at the end of it. So the letter
 * typed where the bullet was joined the item above, and the next `Enter` — over
 * a line the parser reads as the item's — carried the marker back down, which
 * looked like the bullet coming back on its own.
 *
 * A second line ending puts a blank line between, which is what makes the
 * caret's line a paragraph of its own. Not where the line above is already
 * blank, since there is nothing to be parted from, and not where it would make
 * a third line ending in a row, which is the run `crowdedBy` refuses and an
 * empty paragraph nothing can draw the height of. The drawn document reaches
 * the same place through `settle`, which is why both surfaces leave a list the
 * same way.
 */
function partedFrom(value: string, at: number): string {
  if (at < 2 || value[at] === '\n') {
    return '';
  }

  const above = value.slice(value.lastIndexOf('\n', at - 2) + 1, at - 1);

  return above.trim() ? '\n' : '';
}

/** A line a quotation carries, which is the quotation's rather than an item's. */
const QUOTED_LINE = /^[ \t]*>/;

/** A quoted line up to some place in it: what carries it, then what it says. */
const QUOTED_RUN = /^((?:[ \t]*>[ \t]?)+)(.*)$/;

/**
 * `Enter` on a quoted line of the source, which carries its marker down the way
 * `continueList` carries a bullet. `null` where the line is not quoted.
 *
 * One line ending and the marker: on the source a press writes a line, and a
 * second line of a quotation is the same paragraph going on. On an empty quoted
 * line the marker goes instead, parted from the quotation by a blank line, or
 * the next word would be that paragraph's lazy continuation. In front of a
 * line's words the line is pushed down, as an item is. Inside a code block a
 * `>` is a character, unless the block is itself inside the quotation.
 */
export function carryQuote(state: EditState, definitionLists = true): EditState | null {
  const { value, start, end } = state;
  const from = lineStartOf(value, start);
  const quote = start === end ? QUOTED_RUN.exec(value.slice(from, start)) : null;
  const code = quote ? fencedAt(value, start) : null;

  if (
    !quote ||
    (code && !QUOTED_LINE.test(value.slice(lineStartOf(value, code.range.start), code.range.start)))
  ) {
    return null;
  }

  const [, marker, content] = quote;
  const stop = value.indexOf('\n', start);
  const to = stop === -1 ? value.length : stop;
  const rest = value.slice(start, to);

  if (!content.trim() && !rest.trim()) {
    const without = value.slice(0, from) + value.slice(to);
    const parted = partedFrom(without, from);
    const at = from + parted.length;

    return { value: without.slice(0, from) + parted + without.slice(from), start: at, end: at };
  }

  // A list inside the quotation is a list first, read without what carries it
  // and written back with it on every line.
  const item = continueList(
    { value: content + rest, start: content.length, end: content.length },
    definitionLists
  );

  if (item) {
    const lines = item.value.split('\n');
    const before = item.value.slice(0, item.start).split('\n').length;
    const at = from + item.start + marker.length * before;
    // Counted in the whole document, since the item was carried down or given
    // up on its own and the items under it are on the lines after. See
    // `countedPast` and `countedWithout`.
    const opened = ITEM.exec(content);
    const opening = from + marker.length + (opened?.[1].length ?? 0);
    const counted =
      opened && !opened[6].trim() && !rest.trim()
        ? countedWithout(value, opening)
        : countedPast(value, opening, start);

    return {
      value:
        value.slice(0, from) + lines.map((line) => marker + line).join('\n') + counted.slice(to),
      start: at,
      end: at
    };
  }

  const at = start + 1 + marker.length;

  return { value: `${value.slice(0, start)}\n${marker}${value.slice(start)}`, start: at, end: at };
}

/** A line that might open a list item, somewhere in a document. */
const ANY_ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]/m;

/**
 * The first line of the list item a line of words carries on, read the way
 * `ITEM` reads a line that opens one, or `null`.
 *
 * An item's words can run over more than one line — a hard break, a line
 * wrapped by hand — and the second of those opens with no marker at all. `Enter`
 * at its end made a paragraph under the list rather than the next item, which
 * is the one place in a list where a list was not carried on. The parser says
 * which item the line is in, so the marker is read off that item's first line.
 *
 * A blank line carries nothing on, and neither does code inside the item: a
 * line of code is the characters it is. Only asked where a document has a line
 * that could open a list somewhere in it, which is what spares the parse
 * everywhere else.
 */
function ownerOf(
  value: string,
  from: number,
  at: number
): { first: number; item: RegExpExecArray } | null {
  if (!value.slice(from, at).trim() || !ANY_ITEM.test(value)) {
    return null;
  }

  const document = documentOf(value);
  const blocks = [...document.root.children, ...document.footnotes];
  const owner = verbatimAt(blocks, at) ? null : itemNodeAt(blocks, at);

  if (!owner) {
    return null;
  }

  const first = lineStartOf(value, owner.range.start);
  const end = value.indexOf('\n', first);
  const item =
    first === from ? null : ITEM.exec(value.slice(first, end === -1 ? value.length : end));

  return item ? { first, item } : null;
}

/** The innermost list item a place is inside. */
function itemNodeAt(nodes: readonly MdNode[], offset: number): MdListItem | null {
  for (const node of nodes) {
    if (offset < node.range.start || offset > node.range.end) {
      continue;
    }

    const inside = 'children' in node ? itemNodeAt(node.children as MdNode[], offset) : null;

    if (inside) {
      return inside;
    }

    if (node.type === 'listItem') {
      return node;
    }
  }

  return null;
}

/* -------------------------------------------------------------------------
 * A list's shape, kept
 * ---------------------------------------------------------------------- */

/** A line that opens a list item, or is a list item's marker so far. */
const OPENS_ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;

/** The line a place in a document is on, without its line ending. */
function lineAt(value: string, at: number): string {
  const stop = value.indexOf('\n', at);

  return value.slice(lineStartOf(value, at), stop === -1 ? value.length : stop);
}

/** The top-level list a place in a document is inside, where it is inside one. */
function listAt(value: string, at: number, definitionLists: boolean): MdRange | null {
  const list = documentOf(value, { definitionLists }).root.children.find(
    (block) => block.type === 'list' && block.range.start <= at && at <= block.range.end
  );

  return list ? list.range : null;
}

/**
 * What a keystroke on a line under a list has to write as well, so that the
 * list above keeps the shape it had, or `null` where it writes nothing.
 *
 * `was` is the document before the keystroke and `at` where the caret was in
 * it; `next` is what the surface has written and where the caret is now.
 *
 * Giving up an item leaves the caret on an empty paragraph under the list, a
 * blank line away from it. A marker typed there joins that list, since a blank
 * line between two items does not end a list in CommonMark, and the list it
 * joins becomes loose: every item a paragraph, every item further apart, and
 * the new one a gap away from the rest. So a line that has just become an item
 * of the list above it loses the blank line in front of it and is the next
 * item, the way it looks it should be.
 *
 * The other way round as well. A line inside a list that is not an item — one
 * that was an item until a letter was typed straight after its `-`, or one that
 * had nothing on it at all — is the item above it's lazy continuation to the
 * parser, and its words would be drawn at the end of that item; a blank line in
 * front of it keeps it the paragraph it reads as.
 *
 * The blank one is the way out of the middle of a list. `Enter` on an item with
 * nothing in it gives the marker up, and between two items there is nowhere to
 * put the blank line that would part the caret from them: one is already there
 * and a second is the run neither surface will write. So the line waits, and
 * the first thing typed on it is what parts it — which is the same answer
 * `partedFrom` gives at the end of a list, arriving a keystroke later.
 *
 * Only a line the keystroke made one or the other, and only under a list at the
 * top of the document, so a list written loose on purpose is left loose.
 */
export function keptList(
  was: string,
  at: number,
  next: { value: string; caret: number },
  definitionLists = true
): { value: string; caret: number } | null {
  const { value, caret } = next;
  const lineStart = lineStartOf(value, caret);
  const line = lineAt(value, caret);

  if (lineStart < 2 || value === was) {
    return null;
  }

  const aboveStart = value.lastIndexOf('\n', lineStart - 2) + 1;
  const above = value.slice(aboveStart, lineStart - 1);
  const before = lineAt(was, at);
  const wasItem = OPENS_ITEM.test(before);

  // Asked of the text before the parser, which is what spares a keystroke in
  // the words of an item already there the parse.
  if (OPENS_ITEM.test(line) && !wasItem && !above.trim() && aboveStart > 0) {
    const joined = lineAt(value, aboveStart - 1).trim()
      ? listAt(value, lineStart, definitionLists)
      : null;

    if (!joined || joined.start >= aboveStart || listAt(was, at, definitionLists)) {
      return null;
    }

    const shorter = value.slice(0, aboveStart) + value.slice(lineStart);

    return listAt(shorter, aboveStart, definitionLists)?.start === joined.start
      ? { value: shorter, caret: caret - (lineStart - aboveStart) }
      : null;
  }

  if (
    !OPENS_ITEM.test(line) &&
    above.trim() &&
    !/^[ \t]/.test(line) &&
    (wasItem || !before.trim()) &&
    listAt(value, lineStart, definitionLists)
  ) {
    const parted = `${value.slice(0, lineStart)}\n${value.slice(lineStart)}`;

    return listAt(parted, lineStart + 1, definitionLists)
      ? null
      : { value: parted, caret: caret + 1 };
  }

  return null;
}

/* -------------------------------------------------------------------------
 * Indentation
 * ---------------------------------------------------------------------- */

/**
 * Two spaces, which is what a nested list item needs and not one more.
 *
 * Markdown counts columns rather than characters, and a nested item has to be
 * indented past its parent's marker: under `- ` that is two, and two is what
 * every Markdown document already written is indented by. Four would be an
 * indented code block the moment the list above it ends, which is the failure
 * this width exists to avoid.
 */
const INDENT = '  ';

/** How much of a line's indentation to take off, in the width above. */
function outdentOf(line: string): number {
  const indent = indentOf(line);

  if (indent.startsWith('\t')) {
    return 1;
  }

  return Math.min(indent.length, INDENT.length);
}

/**
 * `Tab` and `Shift`+`Tab`, over whatever the selection touches.
 *
 * A caret with nothing selected puts the indentation in where it is, the way
 * typing two spaces would, so `Tab` in the middle of a word is two spaces in
 * the middle of a word — that is what was pressed. Anything *selected* moves
 * the lines it touches instead of being replaced by two spaces: a `Tab` that
 * eats the paragraph somebody had selected is the behaviour every editor gave
 * up. The same lines stay selected, so it can be pressed again.
 *
 * Outdenting takes a tab or up to two spaces off the front of each line, and a
 * line with no indentation left is not an error — the rest of the block still
 * moves.
 */
export function indent(state: EditState, out: boolean): EditState {
  const cells = indentCells(state, out);

  if (cells) {
    return cells;
  }

  const nested = nest(state, out);

  if (nested) {
    return nested;
  }

  const spans = state.value.slice(state.start, state.end).includes('\n');

  if (!out && !spans && state.start === state.end) {
    return {
      value: state.value.slice(0, state.start) + INDENT + state.value.slice(state.end),
      start: state.start + INDENT.length,
      end: state.start + INDENT.length
    };
  }

  return mapLines(state, (lines) =>
    lines.map((line) => (out ? line.slice(outdentOf(line)) : INDENT + line))
  );
}

/** A line that opens a list item, cut into the parts `nest` moves and counts. */
const ITEM_LINE = /^( *)(?:[-*+]|(\d{1,9})([.)]))[ \t]+/;

/** The lines of a document, each with where it starts. */
function linesOf(value: string): { start: number; text: string }[] {
  const out: { start: number; text: string }[] = [];
  let start = 0;

  for (const text of value.split('\n')) {
    out.push({ start, text });
    start += text.length + 1;
  }

  return out;
}

/** How many spaces a line opens with. */
function spacesOf(text: string): number {
  return /^ */.exec(text)?.[0].length ?? 0;
}

/**
 * `Tab` on a list item, which makes it an item of the one above it, and
 * `Shift`+`Tab`, which makes it that one's sibling again — or `null` where the
 * caret is not on an item, and the plain rules below apply.
 *
 * Two spaces is the width of a bullet and not of a number: `1. ` is three
 * columns, and an item indented two under it is still an item of the outer
 * list. So an item goes in to where the words of the item above it start, and
 * back out to where the item it is in starts. Whatever the item holds goes with
 * it — the lines it runs on over and the items nested in it — or they would be
 * left behind in the item it came from.
 *
 * A number is counted rather than kept: an item that becomes the first of a
 * list inside another is `1.`, one that joins a list already there is the next
 * number of it, and one that comes back out is the number after the item it
 * was in.
 *
 * The first item of a list has no item above it to go into, and `Tab` there
 * does nothing, rather than writing two spaces into the words. An item
 * indented by a tab is left to the plain rules, since what a tab is worth in
 * columns is the parser's question.
 */
function nest(state: EditState, out: boolean): EditState | null {
  const { value, start, end } = state;

  if (value.slice(start, end).includes('\n')) {
    return null;
  }

  const lines = linesOf(value);
  let at = lines.findIndex(
    (line, index) => index === lines.length - 1 || lines[index + 1].start > start
  );
  let item = ITEM_LINE.exec(lines[at].text);

  // A line the item runs on over is that item's, for `Tab` as for `Enter`.
  if (!item) {
    const owner = ownerOf(value, lines[at].start, start);

    at = owner ? lines.findIndex((line) => line.start === owner.first) : -1;
    item = at === -1 ? null : ITEM_LINE.exec(lines[at].text);

    if (!item) {
      return null;
    }
  }

  if (/^[ \t]*\t/.test(lines[at].text)) {
    return null;
  }

  const own = item[1].length;
  let last = at;

  // What the item holds: the lines under it indented past it, and the blank
  // lines between those.
  for (let index = at + 1; index < lines.length; index += 1) {
    const text = lines[index].text;

    if (!text.trim()) {
      continue;
    }

    if (spacesOf(text) <= own) {
      break;
    }

    last = index;
  }

  let target = -1;
  let number: number | null = null;

  if (!out) {
    /** The last number of each list the item above holds, by how far in it is. */
    const counted = new Map<number, number | null>();

    for (let index = at - 1; index >= 0; index -= 1) {
      const text = lines[index].text;

      if (!text.trim()) {
        continue;
      }

      const spaces = spacesOf(text);
      const above = ITEM_LINE.exec(text);

      if (spaces > own) {
        // Met from below, so the first item at a depth is the last of its list.
        if (above && !counted.has(spaces)) {
          counted.set(spaces, above[2] ? Number.parseInt(above[2], 10) : null);
        }

        continue;
      }

      if (spaces < own || !above) {
        return state;
      }

      target = above[0].length;
      break;
    }

    if (target === -1) {
      return state;
    }

    const before = counted.get(target);

    number = item[2] ? (before === undefined || before === null ? 1 : before + 1) : null;
  } else {
    for (let index = at - 1; index >= 0; index -= 1) {
      const text = lines[index].text;

      if (!text.trim()) {
        continue;
      }

      const spaces = spacesOf(text);

      if (spaces >= own) {
        continue;
      }

      const above = ITEM_LINE.exec(text);

      if (!above || above[0].length > own) {
        return null;
      }

      target = spaces;
      number = item[2]
        ? above[2]
          ? Number.parseInt(above[2], 10) + 1
          : Number.parseInt(item[2], 10)
        : null;
      break;
    }

    // An item of the outermost list has nowhere further out to go, and its
    // indentation, and that of the lines it runs on over, is the item's own.
    if (target === -1) {
      return state;
    }
  }

  const shift = target - own;
  const moved = lines.slice(at, last + 1).map((line, index) => {
    let text =
      shift > 0
        ? ' '.repeat(shift) + line.text
        : line.text.slice(Math.min(-shift, spacesOf(line.text)));

    if (index === 0 && number !== null) {
      text = text.replace(/\d{1,9}(?=[.)])/, String(number));
    }

    return { start: line.start, was: line.text, text };
  });
  const from = lines[at].start;
  const to = lines[last].start + lines[last].text.length;
  const block = moved.map((line) => line.text).join('\n');

  /** A place in the document, carried to the line it was on once that has moved. */
  const carry = (offset: number): number => {
    let before = from;

    for (const line of moved) {
      if (offset <= line.start + line.was.length) {
        return before + shifted(line.was, line.text, Math.max(0, offset - line.start));
      }

      before += line.text.length + 1;
    }

    return offset + block.length - (to - from);
  };

  return {
    value: value.slice(0, from) + block + value.slice(to),
    start: carry(start),
    end: carry(end)
  };
}

/* -------------------------------------------------------------------------
 * Tables
 * ---------------------------------------------------------------------- */

/**
 * What can be done to a table's shape.
 *
 * Its own list rather than more of `MawyCommand`, because none of these is a
 * toggle and none of them always applies: a row cannot go above the header, and
 * the last column cannot be taken away. So each answers `null` where it has
 * nothing to do, which is also how the toolbar knows which of them to offer.
 */
export type MawyTableCommand =
  | 'insertTable'
  | 'addRowBelow'
  | 'addRowAbove'
  | 'addColumnAfter'
  | 'addColumnBefore'
  | 'removeRow'
  | 'removeColumn'
  | 'clearCells'
  | 'alignLeft'
  | 'alignCenter'
  | 'alignRight'
  | 'removeTable';

/** How a column of a table is aligned, as the colons in its delimiter cell say. */
export type MawyColumnAlign = 'left' | 'center' | 'right' | 'none';

/** One line of a table, and where each of its cells is written. */
interface TableLine {
  /** Where the row's own characters start, after whatever holds the table. */
  start: number;
  end: number;
  /** Where the line itself starts, which is before a quotation's `>`. */
  lineStart: number;
  /** Each cell's run, between the pipes and not including them. */
  cells: { from: number; to: number }[];
  /** Whether the row opens with a pipe of its own. */
  opened: boolean;
  /** Whether it closes with one. */
  closed: boolean;
}

interface TableAt {
  /** The header, the delimiter row, and the body, in that order. */
  lines: TableLine[];
  /** Which line the caret is on, with the delimiter row counted as the header. */
  row: number;
  /** Which cell it is in. */
  column: number;
  columns: number;
  /** What a line of this table has to start with to still be in it. */
  prefix: string;
}

/**
 * A row, cut at its unescaped pipes the way the parser cuts it.
 *
 * `splitRow` in `block.ts` is the rule, and this is it again with the offsets
 * kept rather than the text. It has to agree exactly: a pipe this counted and
 * the parser did not is a cell written into the middle of another one.
 */
function tableLine(value: string, start: number, end: number): TableLine {
  const lineStart = lineStartOf(value, start);
  const text = value.slice(start, end);
  let from = start + (text.length - text.trimStart().length);
  let stop = end - (text.length - text.trimEnd().length);
  const opened = value[from] === '|' && from < stop;

  if (opened) {
    from += 1;
  }

  const closed = /(?:^|[^\\])\|$/.test(value.slice(from, stop));

  if (closed) {
    stop -= 1;
  }

  const cells: { from: number; to: number }[] = [];
  let cell = from;

  for (let at = from; at < stop; at += 1) {
    if (value[at] === '\\' && value[at + 1] === '|' && at + 1 < stop) {
      at += 1;
      continue;
    }

    if (value[at] === '|') {
      cells.push({ from: cell, to: at });
      cell = at + 1;
    }
  }

  // In order even for a row that trims away to nothing, which a no-break space
  // on its own does: the parser still reads it as a row.
  cells.push({ from: cell, to: Math.max(cell, stop) });

  return { start, end, lineStart, cells, opened, closed };
}

/** The table a place in the tree is inside, if it is inside one. */
function tableNodeAt(nodes: readonly MdNode[], offset: number): MdTable | null {
  for (const node of nodes) {
    if (offset < node.range.start || offset > node.range.end) {
      continue;
    }

    if (node.type === 'table') {
      return node;
    }

    const inside = 'children' in node ? tableNodeAt(node.children as MdNode[], offset) : null;

    if (inside) {
      return inside;
    }
  }

  return null;
}

/**
 * The table the caret is in, read with the parser, or `null`.
 *
 * The parser rather than a look at the lines around the caret, because a line
 * with a pipe in it is a table row only where the parser says so: inside a code
 * block it is code, and the line after a table with no pipe in it at all is one
 * of its rows. What the commands change has to be what is drawn as a table.
 */
function tableAt(value: string, offset: number): TableAt | null {
  if (!value.includes('|')) {
    return null;
  }

  const document = documentOf(value);
  const table = tableNodeAt([...document.root.children, ...document.footnotes], offset);

  if (!table) {
    return null;
  }

  const [header, ...body] = table.children;
  const delimiterStart = value.indexOf('\n', header.range.end) + 1;
  const delimiterEnd = value.indexOf('\n', delimiterStart);
  const delimiterLine = value.slice(delimiterStart, delimiterEnd === -1 ? undefined : delimiterEnd);
  const quoted = /^(?:[ \t]*>)*/.exec(delimiterLine)?.[0].length ?? 0;
  const lines = [
    tableLine(value, header.range.start, header.range.end),
    tableLine(value, delimiterStart + quoted, delimiterEnd === -1 ? value.length : delimiterEnd),
    ...body.map((row) => tableLine(value, row.range.start, row.range.end))
  ];
  const on = lines.findIndex((line) => line.lineStart <= offset && offset <= line.end);

  if (on === -1) {
    return null;
  }

  const delimiter = lines[1];
  const cells = lines[on].cells;
  const column = cells.findIndex((cell) => offset <= cell.to);

  return {
    lines,
    row: on === 1 ? 0 : on,
    column: column === -1 ? cells.length - 1 : column,
    columns: table.align.length,
    prefix: value.slice(delimiter.lineStart, delimiter.cells[0].from - (delimiter.opened ? 1 : 0))
  };
}

/**
 * Where a caret goes in a cell: after what is written in it, or at the end of an
 * empty one, which is where the parser says an empty cell is and so where the
 * drawn document can put a caret into it.
 */
function caretInCell(value: string, cell: { from: number; to: number }): number {
  let at = cell.to;

  while (at > cell.from && value[at - 1] === ' ') {
    at -= 1;
  }

  return at === cell.from ? cell.to : at;
}

/** The same table read again after a change, and a caret put in one of its cells. */
function caretAfter(value: string, anchor: number, row: number, column: number): EditState {
  const table = tableAt(value, anchor);
  const line = table?.lines[row];
  const cell = line?.cells[Math.min(column, line.cells.length - 1)];
  const at = cell ? caretInCell(value, cell) : anchor;

  return { value, start: at, end: at };
}

/** Every line of the table rewritten, from the last so the offsets hold. */
function rewriteLines(
  value: string,
  lines: readonly TableLine[],
  rewrite: (text: string, line: TableLine, index: number) => string
): string {
  let out = value;

  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    const text = value.slice(line.start, line.end);

    out = out.slice(0, line.start) + rewrite(text, line, index) + out.slice(line.end);
  }

  return out;
}

/** A row with nothing in any of its cells, which every new one is. */
function emptyRow(columns: number): string {
  return `|${'  |'.repeat(columns)}`;
}

/**
 * A line taken apart into what its containers wrote and what is left.
 *
 * `lead` is the prefix as it was typed and `carry` is the prefix the *next*
 * line of the same containers takes: a quotation writes its `>` on every line
 * of itself, and a list item writes its bullet once and indents the rest.
 *
 * Read off the characters rather than out of the parser, which is right for
 * the two places that ask. Both are writing lines into the containers the
 * caret's own line opens with, and what those lines have to start with is what
 * this line started with.
 */
export function containerOf(head: string): { lead: string; carry: string; mark: string } {
  let lead = '';
  let carry = '';
  let rest = head;

  for (;;) {
    const indent = /^[ \t]*/.exec(rest)?.[0] ?? '';

    rest = rest.slice(indent.length);
    lead += indent;
    carry += indent;

    const quote = /^>[ \t]?/.exec(rest)?.[0];

    if (quote) {
      rest = rest.slice(quote.length);
      lead += quote;
      carry += quote;
      continue;
    }

    const item = /^(?:[-*+]|\d{1,9}[.)])[ \t]+/.exec(rest)?.[0];

    if (!item) {
      return { lead, carry, mark: rest };
    }

    rest = rest.slice(item.length);
    lead += item;
    carry += ' '.repeat(item.length);
  }
}

/**
 * Whether a place is inside a block whose lines are its own characters: code,
 * or HTML.
 *
 * Strictly inside, so the end of a closing fence is after the block and a
 * caret there can still put something under it — except for code nothing
 * closes, a fence with no second fence or an indented block, whose last line is
 * still code. A container is looked inside at its end as well, because that end
 * can be the end of such code.
 */
function verbatimAt(nodes: readonly MdNode[], offset: number): boolean {
  for (const node of nodes) {
    const { start, end } = node.range;

    if (offset <= start || offset > end) {
      continue;
    }

    if (node.type === 'code' || node.type === 'html') {
      const open = node.type === 'code' && node.content.end === end && node.content.start > start;

      if (offset < end || open) {
        return true;
      }

      continue;
    }

    if ('children' in node && verbatimAt(node.children as MdNode[], offset)) {
      return true;
    }
  }

  return false;
}

/**
 * A table of two columns, a header and one row, where the caret is — or under
 * the table the caret is in, since a cell holds no table and the press that
 * asked for one there did nothing at all.
 *
 * With a blank line either side of it, because a table has to be a block of its
 * own to be one. Empty rather than filled with column names: whatever words it
 * came with would be in the interface's language and in the document for good.
 *
 * Inside a quotation or a list item every line of it, and the blank lines
 * around it, carry that container's prefix, or the first line without one
 * would end the container and the table would land after it. Inside a code
 * block there is nothing to do: a table there is characters, and splitting the
 * block around one would change what the rest of the code is.
 */
function insertTable(state: EditState, columns = 2, rows = 2): EditState | null {
  const { value } = state;
  const inside = tableAt(value, state.start) ? tableRangeAt(value, state.start) : null;
  const start = inside ? inside.end : state.start;
  const end = inside ? inside.end : state.end;

  const document = documentOf(value);
  const blocks = [...document.root.children, ...document.footnotes];

  if (verbatimAt(blocks, start) || verbatimAt(blocks, end)) {
    return null;
  }

  const from = lineStartOf(value, start);
  const { lead: opened, carry, mark } = containerOf(value.slice(from, start));
  const blank = carry.trimEnd();
  const stop = value.indexOf('\n', end);
  const rest = value.slice(end, stop === -1 ? value.length : stop);
  const above = from > 0 ? value.slice(lineStartOf(value, from - 1), from - 1) : '';
  const next = stop === -1 ? -1 : value.indexOf('\n', stop + 1);
  const below = stop === -1 ? '' : value.slice(stop + 1, next === -1 ? value.length : next);

  // Words before the caret end their line, and a blank line of the same
  // containers comes between them and the table. With none, the line is the
  // table's own, and needs a blank line above it only where the line above has
  // something on it — and not at all where this line opens a list item, which
  // a table can be the first thing in.
  const lead = mark.trim()
    ? `\n${blank}\n${carry}`
    : from > 0 && opened === carry && containerOf(above).mark.trim()
      ? `\n${carry}`
      : '';
  const tail = rest.trim()
    ? `\n${blank}\n${carry}`
    : stop !== -1 && containerOf(below).mark.trim()
      ? `\n${blank}`
      : '';
  const across = Math.max(1, Math.floor(columns));
  const down = Math.max(1, Math.floor(rows));
  const body = Array.from({ length: down - 1 }, () => `\n${carry}${emptyRow(across)}`).join('');
  const text = `${lead}${emptyRow(across)}\n${carry}|${' --- |'.repeat(across)}${body}${tail}`;
  const caret = start + lead.length + 3;

  return { value: value.slice(0, start) + text + value.slice(end), start: caret, end: caret };
}

/**
 * The cells a selection covers in a table, as the rectangle between the cell
 * its start is in and the cell its end is in.
 *
 * Rows are counted as `tableAt` counts them, the delimiter row being the
 * header's, so `top` and `bottom` are lines of the table. A selection whose end
 * is outside the table the start is in covers the start's cell alone.
 */
interface TableSpan {
  table: TableAt;
  top: number;
  bottom: number;
  left: number;
  right: number;
}

function spanAt(value: string, start: number, end: number): TableSpan | null {
  const table = tableAt(value, start);

  if (!table) {
    return null;
  }

  const other = start === end ? table : tableAt(value, end);
  const same = other && other.lines[0].start === table.lines[0].start ? other : table;

  return {
    table,
    top: Math.min(table.row, same.row),
    bottom: Math.max(table.row, same.row),
    left: Math.min(table.column, same.column, table.columns - 1),
    right: Math.min(Math.max(table.column, same.column), table.columns - 1)
  };
}

/** How many rows a span covers, the delimiter row not being one. */
function rowsIn(span: TableSpan): number {
  return (span.top === 0 ? 1 : 0) + Math.max(0, span.bottom - Math.max(span.top, 2) + 1);
}

/**
 * How many rows and columns of a table a selection covers, or `null` where it
 * does not start in one.
 *
 * What the controls beside a table count in their names, and what the drawn
 * document marks as cells rather than as text when it is more than one.
 */
export function tableSpanAt(
  value: string,
  start: number,
  end: number
): {
  top: number;
  bottom: number;
  left: number;
  right: number;
  rows: number;
  columns: number;
} | null {
  const span = spanAt(value, start, end);

  return span
    ? {
        top: span.top,
        bottom: span.bottom,
        left: span.left,
        right: span.right,
        rows: rowsIn(span),
        columns: span.right - span.left + 1
      }
    : null;
}

/**
 * Rows under the rows the selection covers, or over them, as many as it covers.
 * Never over the header.
 */
function addRow(state: EditState, below: boolean): EditState | null {
  const span = spanAt(state.value, state.start, state.end);

  if (!span || (!below && span.top === 0)) {
    return null;
  }

  const { value } = state;
  const { table } = span;
  // Under the header is under the delimiter row, which belongs to it.
  const next = table.lines[below ? Math.max(span.bottom, 1) : span.top];
  const text = Array.from(
    { length: rowsIn(span) },
    () => `${table.prefix}${emptyRow(table.columns)}`
  ).join('\n');
  const at = below ? next.end : next.lineStart;
  const written = below ? `\n${text}` : `${text}\n`;
  const opens = below ? at + 1 : at;
  const caret = opens + table.prefix.length + 3 + 3 * span.left;

  return { value: value.slice(0, at) + written + value.slice(at), start: caret, end: caret };
}

/** The rows the selection covers, taken out. Never the header. */
function removeRow(state: EditState): EditState | null {
  const span = spanAt(state.value, state.start, state.end);

  if (!span || span.top === 0) {
    return null;
  }

  const { value } = state;
  const { table } = span;
  const next =
    value.slice(0, table.lines[span.top].lineStart - 1) + value.slice(table.lines[span.bottom].end);
  // The row that moved up into its place, or the one above where there is none.
  const row = span.bottom < table.lines.length - 1 ? span.top : span.top - 1;

  return caretAfter(next, table.lines[0].start, row === 1 ? 0 : row, span.left);
}

/** One empty column put into every line of the table beside `column`. */
function columnPutIn(value: string, anchor: number, column: number, after: boolean): string {
  const table = tableAt(value, anchor);

  if (!table) {
    return value;
  }

  return rewriteLines(value, table.lines, (text, line, index) => {
    const cell = line.cells[column];

    // A row shorter than the column is already empty there.
    if (!cell) {
      return text;
    }

    const content = index === 1 ? '---' : '';
    const last = column === line.cells.length - 1;
    // A row with no pipe on the side the cell goes on has to be given one, or
    // an empty cell at either end is read as no cell at all.
    const at = (after ? cell.to : cell.from) - line.start;
    const written = after
      ? !last || line.closed
        ? `| ${content} `
        : ` | ${content} |`
      : column > 0 || line.opened
        ? ` ${content} |`
        : `| ${content} | `;

    return text.slice(0, at) + written + text.slice(at);
  });
}

/** Columns after the columns the selection covers, or before them, as many as it covers. */
function addColumn(state: EditState, after: boolean): EditState | null {
  const span = spanAt(state.value, state.start, state.end);

  if (!span) {
    return null;
  }

  const anchor = span.table.lines[0].start;
  let next = state.value;

  for (let count = span.left; count <= span.right; count += 1) {
    next = columnPutIn(next, anchor, after ? span.right : span.left, after);
  }

  return caretAfter(next, anchor, span.table.row, after ? span.right + 1 : span.left);
}

/** One column taken out of every line of the table. */
function columnTakenFrom(value: string, anchor: number, column: number): string {
  const table = tableAt(value, anchor);

  if (!table) {
    return value;
  }

  return rewriteLines(value, table.lines, (text, line) => {
    const cell = line.cells[column];

    if (!cell) {
      return text;
    }

    const from = cell.from - line.start;
    const to = cell.to - line.start;
    let out: string;

    if (line.cells.length === 1) {
      // A short row with nothing else in it keeps a pipe, or it would be a
      // blank line and the end of the table.
      out = text.slice(0, from) + (line.opened || line.closed ? ' ' : '|') + text.slice(to);
    } else if (column < line.cells.length - 1 || line.closed) {
      // The cell and the pipe after it, and at the open front of a row the
      // space the next cell's words were set off from that pipe with.
      const rest = text.slice(to + 1);

      out = text.slice(0, from) + (column === 0 && !line.opened ? rest.trimStart() : rest);
    } else {
      out = text.slice(0, from - 1).trimEnd() + text.slice(to);
    }

    // A line with no pipe left in it is not a line of the table any more: a
    // header without one is a paragraph, the delimiter row under it the
    // underline of a heading, and a row of `-` a list item. A row written with
    // no outer pipes is down to one when its second-last cell goes.
    return /(?:^|[^\\])\|/.test(out) ? out : `${out.trimEnd()} |`;
  });
}

/** The columns the selection covers, taken out. Never every column. */
function removeColumn(state: EditState): EditState | null {
  const span = spanAt(state.value, state.start, state.end);

  if (!span || span.right - span.left + 1 >= span.table.columns) {
    return null;
  }

  const anchor = span.table.lines[0].start;
  let next = state.value;

  for (let count = span.left; count <= span.right; count += 1) {
    next = columnTakenFrom(next, anchor, span.left);
  }

  return caretAfter(next, anchor, span.table.row, Math.max(0, span.left - 1));
}

/**
 * What is written in the cells the selection covers, taken out, and the cells
 * left where they are.
 *
 * What `Delete` does to cells selected on the drawn document. Deleting the
 * characters between two places in a table takes the pipes between them and
 * the line endings between its rows, which is a table cut in half rather than
 * cells emptied. A cell at the open edge of a row written without its outer
 * pipe is given the pipe, or an empty cell there is no cell.
 */
function clearCells(state: EditState): EditState | null {
  const span = spanAt(state.value, state.start, state.end);

  if (!span) {
    return null;
  }

  const { table } = span;
  const next = rewriteLines(state.value, table.lines, (text, line, index) => {
    if (index === 1 || index < span.top || index > span.bottom || !line.cells.length) {
      return text;
    }

    let out = text;
    const last = Math.min(span.right, line.cells.length - 1);

    for (let column = last; column >= span.left; column -= 1) {
      const cell = line.cells[column];

      out = out.slice(0, cell.from - line.start) + '  ' + out.slice(cell.to - line.start);
    }

    if (span.left === 0 && !line.opened) {
      out = `|${out}`;
    }

    if (last === line.cells.length - 1 && span.right >= last && !line.closed) {
      out = `${out}|`;
    }

    return out;
  });

  return caretAfter(next, table.lines[0].start, span.top, span.left);
}

/**
 * `Shift`+`Enter`: a break inside the block rather than a block of its own.
 *
 * Two spaces and a line ending, which is the hard break nearly every Markdown
 * file in the world is written with, however invisible it is. In a table cell
 * it is `<br>`, because a row of a table is one line of the file and a line
 * ending would end the row; that is what every GitHub table writes instead, and
 * what this library draws in a cell under every `html` policy. Inside a code
 * block a line ending is a line ending and nothing else, since everything in
 * there is the characters it is.
 *
 * The line it starts opens with whatever the containers the caret is in write
 * on every line of themselves: a quotation's `>`, the indentation a list item
 * holds its later lines at. Without it the break took the words out of the
 * quotation they were in — the second line was only a lazy continuation of the
 * first, so the drawn document still showed them quoted and the file said
 * something else, and a `>` typed after it was a second quotation rather than
 * more of the first. Inside a code block the prefix is read off where the
 * block's own line begins rather than out of the line, since a `> ` among the
 * words in there is code and not a quotation. See `containerOf` and `codeAt`.
 *
 * The drawn document answers `insertLineBreak` with the same three, read off
 * the element the caret is in rather than off the document, and the source had
 * only the browser's own answer: a bare line ending, which Markdown reads as
 * one space in the middle of a paragraph. So the same key said two different
 * things on the two surfaces.
 *
 * On a line with nothing written on it yet the break is a backslash instead.
 * Two spaces there are a line of spaces and nothing else, which is a blank line
 * and ends the paragraph: the key pressed twice in a row ended the paragraph
 * on the second press and wrote one more blank line on every press after it,
 * and the caret, on a line no paragraph held, was drawn at the top of the
 * paragraph and under it by turns. A backslash at the end of a line is the
 * other hard break CommonMark has, and the one that can stand on a line of its
 * own, so the key makes as many empty lines as it is pressed. Left at the end of
 * a paragraph with nothing after it, a backslash is drawn as one, where two
 * spaces would be nothing at all — the cost of the empty lines.
 */
export function hardBreak(state: EditState): EditState {
  const { value, start, end } = state;
  const document = documentOf(value);
  const blocks = [...document.root.children, ...document.footnotes];
  const from = lineStartOf(value, start);
  const code = codeAt(blocks, start);
  const line = containerOf(value.slice(from, start));
  const mark = tableNodeAt(blocks, start)
    ? '<br>'
    : code
      ? `\n${insideOf(value, code, from)}`
      : `${line.mark.trim() ? '  ' : '\\'}\n${line.carry}`;
  const at = start + mark.length;

  return { value: value.slice(0, start) + mark + value.slice(end), start: at, end: at };
}

/**
 * What the line a code block's own characters sit on opens with, which is the
 * prefix of every container the block is inside.
 *
 * Read off `lines`, which says where each line of the code begins in the
 * document, so the answer is the characters between the start of the line and
 * the start of the code on it — `> ` for a block in a quotation, the item's
 * indentation for one in a list, nothing for one at the top of the document.
 * A caret on a fence has no line of code to read, and the fence's own line is
 * the next best thing; there is nothing left to read for a block with neither.
 */
function insideOf(value: string, code: MdCode, from: number): string {
  const anchor = [code.range.start, ...code.lines].find(
    (place) => lineStartOf(value, place) === from
  );

  return anchor === undefined ? '' : value.slice(from, anchor);
}

/**
 * The code block a place is inside, read at the edges the way `verbatimAt`
 * reads them, or `null`.
 *
 * That one answers for raw HTML as well, and raw HTML is not this question: the
 * drawn document writes it out as an ordinary run of characters with the caret
 * in it, and gives it the hard break every other run of characters gets.
 */
function codeAt(nodes: readonly MdNode[], offset: number): MdCode | null {
  for (const node of nodes) {
    const { start, end } = node.range;

    if (offset <= start || offset > end) {
      continue;
    }

    if (node.type === 'code') {
      const open = node.content.end === end && node.content.start > start;

      if (offset < end || open) {
        return node;
      }

      continue;
    }

    const inside = 'children' in node ? codeAt(node.children as MdNode[], offset) : null;

    if (inside) {
      return inside;
    }
  }

  return null;
}

/** What a keystroke was refused for: a second space, or a second blank line. */
export type MawyCrowding = 'space' | 'break';

/**
 * Whether what a keystroke is about to write leaves a longer run of spaces, or
 * of blank lines, than a document written here holds, and which of the two it
 * is. `null` for a keystroke with nothing wrong with it.
 *
 * Markdown draws a run of spaces as one space, and the drawn document drew one;
 * the source beside it drew all three. So the same document said two different
 * things about itself, with nothing on either surface to say which of them the
 * file held. The answer is not to draw the characters — the drawn document
 * would be drawing whitespace the parser throws away — but to refuse the
 * keystroke that writes them, and to say so, so that both surfaces can only
 * ever show a document with one of each. A keystroke in front of the character
 * it would write moves the caret past it instead; see `steppedOver`.
 *
 * Two line endings in a row are the blank line two blocks are separated by, so
 * that is as long as a run of them may be; a third is a second blank line, and
 * an empty paragraph nobody can see the height of. A run of spaces may be one.
 *
 * Not in a code block or in raw HTML, where every character is the character it
 * is, and not in the whitespace a line opens with, which is what nests a list
 * item and what an indented code block is written with. Only a keystroke is
 * asked: a document that arrives with a run in it — pasted, opened, loaded from
 * an application — is left exactly as it came.
 */
export function crowdedBy(next: { value: string; caret: number }): MawyCrowding | null {
  const { value, caret } = next;
  const breaks = runAround(value, caret, '\n');

  if (breaks.to - breaks.from > 2) {
    return literalAt(value, caret) ? null : 'break';
  }

  const spaces = runAround(value, caret, ' ');
  const lead = value.slice(lineStartOf(value, spaces.from), spaces.from);

  if (spaces.to - spaces.from < 2 || !lead.trim()) {
    return null;
  }

  return literalAt(value, caret) ? null : 'space';
}

/**
 * Where the caret goes in place of a space or an `Enter` that `crowdedBy`
 * refuses, or `null` where the keystroke is refused and said out loud.
 *
 * A key pressed with the caret in front of the very character it would write —
 * a space in front of a space, `Enter` at the end of a line with a blank line
 * under it — is read as a press for the far side of that character, which is
 * where a second one would have put the caret anyway. So the caret steps over
 * it, and only a press with nothing of the kind left in front of it is refused.
 * `Enter` walks a caret down a run of blank lines a line at a time and is
 * refused on the last of them; a second space after the one a run may have is
 * refused the same way.
 *
 * Only for a caret. A selection is replaced by what is typed, and stepping past
 * a character would leave what was selected in place.
 */
export function steppedOver(state: EditState, typed: string): number | null {
  const { value, start, end } = state;

  return start === end && (typed === ' ' || typed === '\n') && value[start] === typed
    ? start + 1
    : null;
}

/** The run of one character a place is inside, from where it starts to where it ends. */
function runAround(value: string, at: number, mark: string): { from: number; to: number } {
  let from = at;
  let to = at;

  while (from > 0 && value[from - 1] === mark) {
    from -= 1;
  }

  while (to < value.length && value[to] === mark) {
    to += 1;
  }

  return { from, to };
}

/**
 * Whether a run of whitespace at a place is the characters it is rather than a
 * run nothing draws.
 *
 * Inside a code block or raw HTML, where every character is itself, and inside
 * a table, whose cells are set off from their pipes by spaces this editor
 * writes for them: a space typed at the end of a cell's words is beside one of
 * those, and refusing it would be refusing the word.
 */
function literalAt(value: string, at: number): boolean {
  const document = documentOf(value);
  const blocks = [...document.root.children, ...document.footnotes];

  return verbatimAt(blocks, at) || tableNodeAt(blocks, at) !== null;
}

/**
 * A block taken out of the document, and the caret where it was.
 *
 * The lines it is written on go whole, a container's prefix with them, so a
 * table inside a quotation leaves no `>` behind on a line of its own. Of the
 * blank lines that set it off from the blocks either side, one stays where
 * there was one on both sides, since two blocks still need it between them; at
 * the start or the end of the document there is nothing on one side to be set
 * off from, and it goes too.
 */
export function removeBlock(value: string, start: number, end: number): EditState {
  const blank = (line: string) => /^[ \t>]*$/.test(line);
  const from = lineStartOf(value, start);
  const newline = value.indexOf('\n', end);
  let to = newline === -1 ? value.length : newline + 1;

  if (to < value.length) {
    const stop = value.indexOf('\n', to);
    const after = value.slice(to, stop === -1 ? value.length : stop);
    const before = from > 0 ? value.slice(lineStartOf(value, from - 1), from - 1) : null;

    if (blank(after) && (before === null || blank(before))) {
      to = stop === -1 ? value.length : stop + 1;
    }
  }

  const head =
    to >= value.length
      ? value.slice(0, from).replace(/(?:\n[ \t>]*)*\n$/, '')
      : value.slice(0, from);

  return { value: head + value.slice(to), start: head.length, end: head.length };
}

/** How a delimiter cell aligns its column. */
function alignOf(cell: string): MawyColumnAlign {
  const text = cell.trim();
  const left = text.startsWith(':');
  const right = text.length > 1 && text.endsWith(':');

  return left && right ? 'center' : left ? 'left' : right ? 'right' : 'none';
}

/**
 * How every column a selection covers is aligned, where they are all aligned
 * the same way, or `null` where they are not or there is no table.
 *
 * What the controls beside a table draw as pressed.
 */
export function tableAlignAt(value: string, start: number, end: number): MawyColumnAlign | null {
  const span = value.includes('|') ? spanAt(value, start, end) : null;
  const delimiter = span?.table.lines[1];

  if (!span || !delimiter) {
    return null;
  }

  let shared: MawyColumnAlign | null = null;

  for (let column = span.left; column <= span.right; column += 1) {
    const cell = delimiter.cells[column];
    const align = cell ? alignOf(value.slice(cell.from, cell.to)) : 'none';

    if (shared !== null && align !== shared) {
      return null;
    }

    shared = align;
  }

  return shared;
}

/**
 * The columns a selection covers aligned one way, or back to no alignment where
 * every one of them already is.
 *
 * A colon on that side of the dashes in the delimiter row, or on both for the
 * middle. GitHub aligns a column and never a cell, so a column is the narrowest
 * thing there is to align. The dashes stay as many as they were, and what is
 * written around them stays as it was.
 */
function alignColumns(state: EditState, align: Exclude<MawyColumnAlign, 'none'>): EditState | null {
  const { value } = state;
  const span = spanAt(value, state.start, state.end);
  const delimiter = span?.table.lines[1];

  if (!span || !delimiter) {
    return null;
  }

  const target = tableAlignAt(value, state.start, state.end) === align ? 'none' : align;
  const edits: { from: number; to: number; text: string }[] = [];

  for (
    let column = span.left;
    column <= Math.min(span.right, delimiter.cells.length - 1);
    column += 1
  ) {
    const cell = delimiter.cells[column];
    const text = value.slice(cell.from, cell.to);
    const from = cell.from + text.length - text.trimStart().length;
    const to = Math.max(from, cell.to - (text.length - text.trimEnd().length));
    const dashes = value.slice(from, to).replace(/:/g, '') || '-';
    const written =
      target === 'center'
        ? `:${dashes}:`
        : target === 'left'
          ? `:${dashes}`
          : target === 'right'
            ? `${dashes}:`
            : dashes;

    edits.push({ from, to, text: written });
  }

  let next = value;

  for (let index = edits.length - 1; index >= 0; index -= 1) {
    const edit = edits[index];

    next = next.slice(0, edit.from) + edit.text + next.slice(edit.to);
  }

  const move = (at: number): number => {
    let shift = 0;

    for (const edit of edits) {
      if (at < edit.from) {
        break;
      }

      if (at < edit.to) {
        return edit.from + shift + Math.min(at - edit.from, edit.text.length);
      }

      shift += edit.text.length - (edit.to - edit.from);
    }

    return at + shift;
  };

  return { value: next, start: move(state.start), end: move(state.end) };
}

/** One line of a cell, between its edges and the `<br>`s in it. */
interface CellLine {
  from: number;
  to: number;
  /** The cell it is a line of. */
  cell: { from: number; to: number };
  /** Whether it starts the cell, and whether it ends it. */
  first: boolean;
  last: boolean;
  /** Whether the cell starts its row with no pipe in front of it. */
  bare: boolean;
}

/** What a cell writes a second line with. See `cellContents` in `render.tsx`. */
const CELL_BREAK = /<br\s*\/?>/gi;

/** A list item's marker at the start of a line of a cell, by the command that writes it. */
const CELL_MARKERS: Record<ListCommand, RegExp> = {
  bulletList: /^[-*+] (?!\[[ xX]\] )/,
  taskList: /^[-*+] \[[ xX]\] /,
  orderedList: /^\d{1,9}[.)] /
};

/** Any of those. */
const CELL_MARKER = /^(?:[-*+] (?:\[[ xX]\] )?|\d{1,9}[.)] )/;

/** Every line of a cell. */
function linesOfCell(value: string, cell: { from: number; to: number }, bare: boolean): CellLine[] {
  const text = value.slice(cell.from, cell.to);
  const lines: CellLine[] = [];
  let at = 0;

  for (const found of text.matchAll(CELL_BREAK)) {
    lines.push({
      from: cell.from + at,
      to: cell.from + found.index,
      cell,
      first: at === 0,
      last: false,
      bare
    });
    at = found.index + found[0].length;
  }

  lines.push({ from: cell.from + at, to: cell.to, cell, first: at === 0, last: true, bare });

  return lines;
}

/**
 * The lines of cells a selection covers: the line of the cell the caret is on,
 * the lines a selection inside one cell touches, and every line of cells
 * selected across a table. `null` outside a table.
 */
function cellLinesAt(state: EditState): CellLine[] | null {
  const { value, start, end } = state;
  const lineStart = lineStartOf(value, start);
  const lineEnd = value.indexOf('\n', start);

  // The toolbar asks at every step of the caret, and a line with no pipe on it
  // is not worth a parse to find out it is no row.
  if (
    start === end &&
    !value.slice(lineStart, lineEnd === -1 ? undefined : lineEnd).includes('|')
  ) {
    return null;
  }

  const span = spanAt(value, start, end);

  if (!span) {
    return null;
  }

  const one = span.top === span.bottom && span.left === span.right;
  const lines: CellLine[] = [];

  for (let row = span.top; row <= span.bottom; row += 1) {
    const line = span.table.lines[row];

    if (row === 1 || !line) {
      continue;
    }

    for (
      let column = span.left;
      column <= Math.min(span.right, line.cells.length - 1);
      column += 1
    ) {
      for (const each of linesOfCell(value, line.cells[column], column === 0 && !line.opened)) {
        if (!one || (each.from <= end && start <= each.to)) {
          lines.push(each);
        }
      }
    }
  }

  return lines;
}

/** The marker a command writes, numbered where it is a number. */
function cellMarker(command: ListCommand, number: number): string {
  return command === 'orderedList' ? `${number}. ` : command === 'taskList' ? '- [ ] ' : '- ';
}

/**
 * A list's markers written at the start of the lines of the cells a selection
 * covers, or taken off them.
 *
 * A cell of a GitHub table holds one line of the file and no block, so a list
 * cannot be put in one. What can be is the way a list reads: each line of the
 * cell, between the `<br>`s it is written with, opening with the marker an item
 * would, which every renderer draws as those characters at the start of lines
 * of their own. So that is what a list command writes in a cell rather than
 * nothing, and `Enter` on the drawn document carries the marker down a cell the
 * way it carries one down a list.
 *
 * A line with nothing on it takes a marker only where it is the only line, the
 * way `togglePrefix` has it, and a number carries on from the line above it in
 * the same cell. A marker is set off from a pipe by a space on either side, or
 * the space after it is trimmed away with the cell's padding.
 */
function toggleCellList(state: EditState, command: ListCommand): EditState {
  const lines = cellLinesAt(state);

  if (!lines?.length) {
    return state;
  }

  const { value } = state;
  const texts = lines.map((line) => value.slice(line.from, line.to).trimStart());
  const content = texts.filter((text) => text.trim());
  const on = content.length > 0 && content.every((text) => CELL_MARKERS[command].test(text));
  const edits: { from: number; to: number; text: string; blank: boolean }[] = [];
  let number = 0;

  if (command === 'orderedList' && lines.length === 1 && !lines[0].first) {
    const above = value.slice(lines[0].cell.from, lines[0].from).split(CELL_BREAK);
    const ordinal = /^(\d{1,9})[.)] /.exec(above[above.length - 2]?.trimStart() ?? '');

    number = ordinal ? Number.parseInt(ordinal[1], 10) : 0;
  }

  lines.forEach((line, index) => {
    const text = texts[index];
    const from = line.to - text.length;
    const old = CELL_MARKER.exec(text)?.[0] ?? '';
    // A row that opens with a marker rather than a pipe is a list item, and the
    // end of the table, so a row written without its outer pipes is given one.
    const pipe = line.first && line.bare ? '| ' : '';

    // Numbered again in every cell.
    if (index > 0 && lines[index - 1].cell !== line.cell) {
      number = 0;
    }

    if (on) {
      if (old) {
        edits.push({ from, to: from + old.length, text: '', blank: false });
      }

      return;
    }

    if (!text.trim()) {
      if (lines.length === 1) {
        number += 1;
        edits.push({
          from: line.from,
          to: line.to,
          text: `${pipe || (line.first ? ' ' : '')}${cellMarker(command, number)}${line.last ? ' ' : ''}`,
          blank: true
        });
      }

      return;
    }

    number += 1;
    edits.push({
      from,
      to: from + old.length,
      text: `${pipe}${cellMarker(command, number)}`,
      blank: false
    });
  });

  let next = value;

  for (let index = edits.length - 1; index >= 0; index -= 1) {
    const edit = edits[index];

    next = next.slice(0, edit.from) + edit.text + next.slice(edit.to);
  }

  // A place after a marker is after the one written in its place, and a place
  // on a line with nothing on it is after the marker it was given.
  const move = (at: number): number => {
    let shift = 0;

    for (const edit of edits) {
      if (edit.blank && edit.from <= at && at <= edit.to) {
        return edit.from + shift + edit.text.trimEnd().length + 1;
      }

      if (at < edit.from) {
        break;
      }

      if (at < edit.to) {
        return edit.from + shift + edit.text.length;
      }

      shift += edit.text.length - (edit.to - edit.from);
    }

    return at + shift;
  };

  return { value: next, start: move(state.start), end: move(state.end) };
}

/**
 * `Tab` and `Shift`+`Tab` in a table: the lines of the cells a selection covers
 * that open with a list item's marker, nested two spaces further in or brought
 * two back out. `null` where the selection is not all in one table, or covers
 * no such line, and `Tab` is what it is everywhere else.
 *
 * Two spaces in front of the marker, which is how a nested item is written
 * everywhere else. The first line of a cell has no line above it to nest under, and the parser
 * takes its spaces off anyway.
 */
function indentCells(state: EditState, out: boolean): EditState | null {
  const { value, start, end } = state;
  const lines = cellLinesAt(state);
  const table = lines ? tableAt(value, start) : null;

  if (
    !lines ||
    !table ||
    (start !== end && tableAt(value, end)?.lines[0].start !== table.lines[0].start)
  ) {
    return null;
  }

  const edits: { from: number; to: number; text: string }[] = [];
  let listed = false;

  for (const line of lines) {
    const text = value.slice(line.from, line.to);
    const lead = text.length - text.replace(/^ +/, '').length;

    if (!CELL_MARKER.test(text.slice(lead).trimStart())) {
      continue;
    }

    // An item with nowhere to go takes the key and does nothing, as the first
    // item of a list does.
    listed = true;

    if (line.first) {
      continue;
    }

    if (!out) {
      edits.push({ from: line.from, to: line.from, text: INDENT });
    } else if (lead) {
      edits.push({ from: line.from, to: line.from + Math.min(lead, INDENT.length), text: '' });
    }
  }

  if (!listed) {
    return null;
  }

  let next = value;

  for (let index = edits.length - 1; index >= 0; index -= 1) {
    const edit = edits[index];

    next = next.slice(0, edit.from) + edit.text + next.slice(edit.to);
  }

  const move = (at: number): number => {
    let shift = 0;

    for (const edit of edits) {
      if (at < edit.from) {
        break;
      }

      if (at < edit.to) {
        return edit.from + shift;
      }

      shift += edit.text.length - (edit.to - edit.from);
    }

    return at + shift;
  };

  return { value: next, start: move(start), end: move(end) };
}

/** Whether every line with words on it, of the cells a selection covers, is an item of this list. */
function cellListActive(state: EditState, command: ListCommand): boolean {
  const lines = cellLinesAt(state);
  const content = (lines ?? [])
    .map((line) => state.value.slice(line.from, line.to).trimStart())
    .filter((text) => text.trim());

  return content.length > 0 && content.every((text) => CELL_MARKERS[command].test(text));
}

/**
 * A table of this many columns and rows, the header counted among the rows,
 * where the caret is — or `null` where `insertTable` has nowhere to put one.
 *
 * What the toolbar's grid inserts. The keyboard's `Mod`+`Alt`+`T` is the two by
 * two `insertTable` writes.
 */
export function tableOfSize(state: EditState, columns: number, rows: number): EditState | null {
  return insertTable(state, columns, rows);
}

/**
 * Where the table a place is inside starts and ends, or `null` outside one.
 *
 * What the editor hangs the table's own controls from. Answered without a parse
 * for a document with no pipe in it, which is most of them.
 */
export function tableRangeAt(value: string, offset: number): { start: number; end: number } | null {
  if (!value.includes('|')) {
    return null;
  }

  const document = documentOf(value);
  const table = tableNodeAt([...document.root.children, ...document.footnotes], offset);

  return table ? { start: table.range.start, end: table.range.end } : null;
}

/** A table command, or `null` where it has nothing to do. */
export function runTableCommand(command: MawyTableCommand, state: EditState): EditState | null {
  switch (command) {
    case 'insertTable':
      return insertTable(state);
    case 'addRowBelow':
      return addRow(state, true);
    case 'addRowAbove':
      return addRow(state, false);
    case 'addColumnAfter':
      return addColumn(state, true);
    case 'addColumnBefore':
      return addColumn(state, false);
    case 'removeRow':
      return removeRow(state);
    case 'removeColumn':
      return removeColumn(state);
    case 'clearCells':
      return clearCells(state);
    case 'alignLeft':
      return alignColumns(state, 'left');
    case 'alignCenter':
      return alignColumns(state, 'center');
    case 'alignRight':
      return alignColumns(state, 'right');
    case 'removeTable': {
      const table = tableAt(state.value, state.start);

      return (
        table &&
        removeBlock(state.value, table.lines[0].start, table.lines[table.lines.length - 1].end)
      );
    }
    default:
      return null;
  }
}
