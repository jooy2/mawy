/**
 * What typing into the drawn document does to the Markdown behind it.
 *
 * The document on screen is a drawing of a string, and the string is what is
 * true. So every `beforeinput` is refused, turned into an edit to that string,
 * and the document is drawn again from what the string became. Nothing is ever
 * read back out of the tree the browser would have changed, which is the whole
 * point: there is one parser, one renderer, and no second implementation
 * turning a page back into Markdown and disagreeing with the first.
 *
 * Everything here works in the two coordinate systems at once — a place on the
 * page and a place in the document — and `position.ts` is what moves between
 * them. The rules that look odd are the ones where those two disagree: the
 * character before a caret at the start of a paragraph is in the paragraph
 * above, and the thing between them is a blank line rather than a character, so
 * backspace there removes a separator rather than a letter.
 */

import {
  carryQuote,
  continueList,
  countedOn,
  countedWithout,
  fencedAt,
  hardBreak,
  indent,
  itemIn,
  keptList,
  ordinalOf,
  removeBlock,
  renumbered,
  runCommand,
  runTableCommand,
  tableSpanAt,
  type MawyCommand
} from './commands.js';
import type { MdNode, MdRange, MdTable, MdTableRow } from './markdown/ast.js';
import type { MarkdownOptions } from './markdown/parse.js';
import { documentOf } from './markdown/parsed.js';
import { markdownFromHtml, wrappedPlainText } from './markdown/paste.js';
import { rangeOf, sourceAt } from './position.js';
import { ruleFor } from './rules.js';

/**
 * A caret the page had nowhere to draw, and the place it settled for.
 *
 * Markdown does not keep the whitespace at the end of a line, so a space typed
 * at the end of a paragraph is in the file and is drawn nowhere at all. The
 * caret comes back in front of it, because in front of it is the only place on
 * the page there is — and read back from there, the next thing typed goes in
 * front of the space as well, which leaves the space at the end for good and
 * makes `One two` impossible to type a word at a time.
 *
 * So the place the caret was *meant* to be is kept beside the place it went,
 * and is answered with instead for as long as the caret has not moved off that
 * spot and the document is still the one it was measured against.
 *
 * The spaces at the end of a block or a cell are drawn now while the caret is
 * after them (see `spaces` in `render.tsx`). This is still the answer for the
 * places the page has nothing to draw: the end of a line a paragraph goes on
 * after, and the far side of a run of formatting's closing marker.
 */
export interface MawyAim {
  /** The document this was measured against. */
  value: string;
  /** Where the caret was meant to be, in that document. */
  at: number;
  node: Node;
  offset: number;
}

/**
 * A run of text a drag has taken out of the document but not yet put back.
 *
 * Dragging a run from one place in the drawn document to another arrives as
 * two input events, one after the other and both measured against the document
 * as it stands: the taking out, and then the putting in. Answering them one at
 * a time means answering the second against a document the first had already
 * changed — so the second wins, nothing is taken out, and the run is copied
 * rather than moved.
 *
 * So the first is written down here instead of done, and the two become one
 * edit when the second arrives. Anything else that happens first clears it,
 * which is what keeps a drag that ended somewhere else from taking a bite out
 * of the document later.
 */
export interface MawyDrag {
  taken: { start: number; end: number } | null;
}

/** A document after an edit, and where the caret goes once it is drawn again. */
export interface MawyEdit {
  value: string;
  caret: number;
  /**
   * The caret ended up between two blocks, where nothing is drawn yet. Markdown
   * has no way to write an empty paragraph — a blank line is a separator and
   * two of them are the same separator — so the surface draws one, in that one
   * place, until there is something in it.
   */
  betweenBlocks?: boolean;
  /** Formatting the caret goes on holding after this edit. See `heldText`. */
  holds?: readonly MawyCommand[];
  /** The caret was left in a fence just opened with nothing in it. See `namedFence`. */
  fence?: boolean;
}

/**
 * The smallest thing on the page that holds a run of text of its own.
 *
 * Not the outermost block: a list item is one of these and so is each paragraph
 * inside a loose one, because what this answers is "are these two places in the
 * same run of text", and backspace at the start of the second of them is a
 * question about the boundary rather than about a character.
 */
const BLOCKS =
  'p, h1, h2, h3, h4, h5, h6, li, dt, dd, td, th, blockquote, pre, .mawy-md-html-source, ' +
  '.mawy-md-directive-source, .mawy-md-source, .mawy-md-directive-label';

/**
 * A directive's `[label]`, which is one line of words inside the brackets on
 * the line that opens the directive. See `labelToEdit` in `render.tsx`.
 */
const LABEL = '.mawy-md-directive-label';

/**
 * Where an edit cannot go, whatever it is.
 *
 * Raw HTML that is being *drawn* rather than shown reached the page through
 * `dangerouslySetInnerHTML`, which means React does not know what is inside it
 * and could not put it back. The caret does not rest in one — the drawn surface
 * writes out whatever it is inside, and markup written out is
 * `.mawy-md-source`, which is on the list above — but a click lands in the
 * drawn form for the render it takes to notice, and this is what says no in the
 * meantime.
 *
 * `.mawy-md-html-source` and `.mawy-md-directive-source` are on that list for
 * the better reason: what is drawn there is the characters of the source, one
 * for one, so a position inside it is a position inside the document and an
 * edit lands exactly where it was typed.
 *
 * The name over an alert is the other thing on the page that is not the
 * document: `Note` is this library's word for `[!NOTE]`. It is drawn with no
 * editing inside it, and this is what keeps `Backspace` at the start of the
 * alert's first line from reaching into it for a character to take.
 */
const INERT = '.mawy-md-html, .mawy-md-alert-label';

/** What is drawn as the characters it was written with, one for one. */
const WRITTEN_OUT = '.mawy-md-html-source, .mawy-md-directive-source, .mawy-md-source';

/**
 * Blocks nothing joins across: the edge of one is not a character.
 *
 * A directive's label among them, since what lies between it and the line
 * before or after it is the directive's own `:::name[` or `]{…}`, and taking
 * that out to join the two takes the directive apart.
 */
const CLOSED = `td, th, pre, ${LABEL}`;

export function blockAt(root: HTMLElement, node: Node): HTMLElement | null {
  const from = node.nodeType === 1 ? (node as HTMLElement) : node.parentElement;

  if (!from || from.closest(INERT)) {
    return null;
  }

  const block = from.closest<HTMLElement>(BLOCKS);

  return block && root.contains(block) ? block : null;
}

/**
 * Words written into a directive's label: on the one line the label is, with
 * each bracket escaped, or it would close the label or open one inside it and
 * the rest of the line would stop being the directive.
 */
export function forLabel(text: string): string {
  return text.replace(/\r?\n/g, ' ').replace(/[[\]]/g, '\\$&');
}

/** Whether a place on the page is inside a directive's label. See `forLabel`. */
export function inLabel(root: HTMLElement, node: Node): boolean {
  return Boolean(blockAt(root, node)?.matches(LABEL));
}

/** Whether what lies between two blocks is something to delete. */
function joins(here: HTMLElement | null, there: HTMLElement | null): boolean {
  return Boolean(
    here &&
    there &&
    !here.matches(CLOSED) &&
    !there.matches(CLOSED) &&
    // A note's words are written somewhere else altogether, and what lies
    // between them and the document's last words is not a blank line.
    Boolean(here.closest(NOTES)) === Boolean(there.closest(NOTES))
  );
}

/** What the document's notes are drawn inside. */
const NOTES = '.mawy-md-footnotes';

function splice(value: string, start: number, end: number, text: string): MawyEdit {
  return { value: value.slice(0, start) + text + value.slice(end), caret: start + text.length };
}

/** Whether a character is one a line can open or end with and the page not draw. */
const isBlank = (character: string | undefined) => character === ' ' || character === '\t';

/** Where the line a place in a document is on starts. */
const startOfLine = (value: string, at: number) =>
  at > 0 ? value.lastIndexOf('\n', at - 1) + 1 : 0;

/**
 * All a line can open with that draws no character of its own: a quotation's
 * marker, a list item's, a heading's, a task's box and the indentation between.
 */
const OPENING = /^[ \t]*(?:(?:>|[-*+]|\d{1,9}[.)]|#{1,6})[ \t]+)*(?:\[[ xX]\][ \t]+)?$/;

/**
 * Where the blank lines between the document's blocks are drawn as empty
 * paragraphs, as the offsets a caret in each of them is at.
 *
 * Markdown has no empty paragraph, and a drawn document that only ever showed
 * one — where the caret had just been left — disagreed with its own source:
 * `Enter` three times wrote six line endings and drew one paragraph, and the
 * one it drew was gone as soon as the caret went anywhere else. So the blank
 * lines are what is drawn. A blank line between two blocks is the separator
 * they need and is nothing on the page; every second blank line past that is
 * a paragraph with nothing in it, which is exactly the shape `Enter` at the end
 * of a paragraph writes — a line to type on and a blank line under it.
 *
 * At the start and at the end of the document there is nothing on one side to
 * be separated from, so the first blank line counts, and a document that is
 * nothing but blank lines is a paragraph on every other one of them. The line
 * ending a file closes with is not a paragraph, and neither is a second blank
 * line somebody left between two sections by hand: an even count past the
 * separator is the only one read as an empty paragraph.
 *
 * Only lines outside every block count. A blank line inside a list or a code
 * block is that block's own, and the parser has already said where each block
 * starts and ends.
 */
export function blankParagraphs(value: string, blocks: readonly { range: MdRange }[]): number[] {
  const out: number[] = [];
  let run: number[] = [];
  let block = 0;
  /** Whether anything that is not a blank line came before the run. */
  let before = false;

  const close = (after: boolean) => {
    const count =
      !before && !after
        ? Math.ceil(run.length / 2)
        : before && after
          ? Math.floor((run.length - 1) / 2)
          : Math.floor(run.length / 2);

    for (let index = 0; index < count; index += 1) {
      out.push(run[(before ? 1 : 0) + index * 2]);
    }

    run = [];
  };

  for (let start = 0; ;) {
    const newline = value.indexOf('\n', start);
    const end = newline === -1 ? value.length : newline;

    while (block < blocks.length && blocks[block].range.end <= start) {
      block += 1;
    }

    const inside = block < blocks.length && blocks[block].range.start <= end;

    if (!inside && !value.slice(start, end).trim()) {
      run.push(start);
    } else {
      close(true);
      before = true;
    }

    if (newline === -1) {
      break;
    }

    start = newline + 1;
  }

  close(false);

  return out;
}

/** The element drawn straight under the document that holds this node. */
function topOf(root: HTMLElement, node: Node): HTMLElement | null {
  let at: Node | null = node;

  while (at && at.parentNode !== root) {
    at = at.parentNode;
  }

  return at?.nodeType === 1 ? (at as HTMLElement) : null;
}

/**
 * Where an empty paragraph drawn straight under the document is, or `null` for
 * anything else — which is what a blank line and the caret's own room are both
 * drawn as. See `blankParagraphs`.
 */
function emptyAt(element: Element | null): number | null {
  if (element?.tagName !== 'P' || element.firstChild) {
    return null;
  }

  const range = rangeOf(element);

  return range && range.start === range.end ? range.start : null;
}

/**
 * What a block drawn straight under the document was drawn from.
 *
 * Its own range, or the first one inside it for the box a wide table scrolls
 * inside, which the renderer put in and which says nothing.
 */
function topRange(element: Element | null): MdRange | null {
  if (!element) {
    return null;
  }

  const inner = rangeOf(element) ? element : element.querySelector('[data-mawy-range]');

  return inner ? rangeOf(inner) : null;
}

/**
 * Where words typed at the outer edge of a link go — beside it rather than
 * into it — or `null` where the caret is not at one of those edges.
 *
 * A link is drawn as its words and written as `[words](address)`, so the caret
 * at the end of the words is at one place on the page and at two in the
 * document: after the last letter of the words, and after the `)`. It was
 * always the first of those, and there was no way to reach the second. A space
 * typed there went inside the link, where Markdown throws away the whitespace
 * at either end of the words, so the key looked as though it had done nothing
 * and everything typed after it became part of the link's words. The words go
 * after the link now, and before it at the other edge, which is otherwise the
 * one place in a paragraph nothing can be typed at all: a link that opens a
 * paragraph had no room in front of it either.
 *
 * Changing the words themselves is the caret among them, or the field in the
 * bar beside the link, which is what that field is for.
 */
export function besideLink(
  root: HTMLElement,
  node: Node,
  offset: number,
  at: number
): number | null {
  const host = node.nodeType === 1 ? (node as Element) : node.parentElement;
  const link = host?.closest('a[data-mawy-range]');
  const range = link && root.contains(link) ? rangeOf(link) : null;

  // Already outside, which is where `MawyAim` leaves the caret after a link is
  // written, and there is nothing to move.
  if (!link || !range || at <= range.start || at >= range.end) {
    return null;
  }

  const owner = link.ownerDocument;
  const before = owner.createRange();

  before.selectNodeContents(link);
  before.setEnd(node, offset);

  if (!before.toString()) {
    return range.start;
  }

  const after = owner.createRange();

  after.selectNodeContents(link);
  after.setStart(node, offset);

  return after.toString() ? null : range.end;
}

/**
 * A place in an empty paragraph, with whatever blank lines it needs to stay one
 * once something is written into it.
 *
 * One drawn for a blank line has them already, and comes back unchanged. One
 * drawn only for the caret may not: a list item given up leaves the caret on
 * the line under the list, and `x` written there is the item's lazy
 * continuation rather than a paragraph — the letter lands in the list the
 * reader just left.
 */
export function openedAt(
  root: HTMLElement,
  node: Node,
  value: string,
  at: number,
  options: MarkdownOptions
): { value: string; at: number } {
  const lineStart = at > 0 ? value.lastIndexOf('\n', at - 1) + 1 : 0;

  // After a container's own prefix — a quotation's `> `, a list item's
  // indentation — the caret was put there to write inside that container, and
  // what is written belongs on that line as it is.
  if (lineStart !== at || emptyAt(topOf(root, node)) === null) {
    return { value, at };
  }

  // A blank line inside a list is that list's own separator, and the room
  // drawn on it is the caret's way out of the middle of one. What the first
  // letter typed there has to write as well is `keptList`, which both surfaces
  // follow; opening the line here too would write a blank line the source
  // surface does not, and the same keystroke would mean two things.
  if (
    documentOf(value, options).root.children.some(
      (block) => block.type === 'list' && block.range.start <= at && at <= block.range.end
    )
  ) {
    return { value, at };
  }
  const above =
    lineStart > 0 ? value.slice(value.lastIndexOf('\n', lineStart - 2) + 1, lineStart - 1) : '';
  const newline = value.indexOf('\n', at);
  const rest = value.slice(at, newline === -1 ? value.length : newline);
  const next = newline === -1 ? -1 : value.indexOf('\n', newline + 1);
  const below = newline === -1 ? '' : value.slice(newline + 1, next === -1 ? value.length : next);
  const prefix = above.trim() ? '\n' : '';
  const suffix = rest.trim() ? '\n\n' : below.trim() ? '\n' : '';

  if (!prefix && !suffix) {
    return { value, at };
  }

  return {
    value: value.slice(0, at) + prefix + suffix + value.slice(at),
    at: at + prefix.length
  };
}

/**
 * An edit that leaves the caret between blocks, moved onto an empty paragraph.
 *
 * `Enter` on an item still empty gives its marker up and leaves the caret on
 * the line under the list, where nothing is drawn, because one line ending is
 * not a blank line to be a paragraph on. One more makes it one, and the drawn
 * paragraph is then the document's own rather than a room kept for as long as
 * the caret stays. Where no number of line endings makes one — inside a list
 * that goes on below — the edit is left as it was, and the caret's room is what
 * is drawn.
 */
function settle(edit: MawyEdit, options: MarkdownOptions): MawyEdit {
  const lineStart = edit.caret > 0 ? edit.value.lastIndexOf('\n', edit.caret - 1) + 1 : 0;

  // A caret after a container's prefix was left inside that container on
  // purpose, and a blank line would take it out.
  if (!edit.betweenBlocks || lineStart !== edit.caret) {
    return edit;
  }

  for (const extra of ['', '\n', '\n\n']) {
    const value = edit.value.slice(0, edit.caret) + extra + edit.value.slice(edit.caret);
    const blocks = documentOf(value, options).root.children;

    if (
      !extra &&
      blocks.some((block) => block.range.start <= edit.caret && edit.caret <= block.range.end)
    ) {
      return edit;
    }

    const blanks = blankParagraphs(value, blocks);

    // On the far side of what was added, or in front of it where what comes
    // next is a list straight under the line, which wants its blank line below
    // the caret rather than above.
    for (const caret of [edit.caret + extra.length, edit.caret]) {
      if (blanks.includes(caret)) {
        return { value, caret, betweenBlocks: true };
      }
    }
  }

  return edit;
}

/**
 * The run of text drawn on the other side of this node, either way.
 *
 * Stepped to rather than collected: a walker put down on the node and moved one
 * place answers in the distance between the two, which for backspace at the
 * start of a paragraph is the end of the one above it. Building the list first
 * would make every one of those cost the length of the document.
 *
 * Runs with nothing in them are stepped over. React leaves empty text nodes
 * behind, and a caret cannot be put inside one.
 */
function neighbour(root: HTMLElement, node: Node, back: boolean): Text | null {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const step = () => (back ? walker.previousNode() : walker.nextNode());

  walker.currentNode = node;

  for (let at = step(); at; at = step()) {
    if ((at as Text).data.length) {
      return at as Text;
    }
  }

  return null;
}

/**
 * The first run of text inside a child, or the last, or the run on the far side
 * of it where it has none of its own.
 *
 * A place between two children of an element is not a place in a run of text,
 * and it is where the caret is either side of a picture or a line break. Walked
 * from the element itself, as a text node is, the walk left the element at once
 * going back and went through it from the top going forwards: `Backspace` after
 * words typed in front of a picture took the paragraph above, and `Delete` after
 * a picture took the first letter of its own paragraph.
 */
function runBeside(root: HTMLElement, child: Node, back: boolean): Text | null {
  const walker = root.ownerDocument.createTreeWalker(child, NodeFilter.SHOW_TEXT);
  let found: Text | null = null;

  for (let at = walker.nextNode(); at; at = walker.nextNode()) {
    if ((at as Text).data.length) {
      found = at as Text;

      if (!back) {
        break;
      }
    }
  }

  return (
    found ??
    (child.nodeType === 3 && (child as Text).data.length
      ? (child as Text)
      : neighbour(root, child, back))
  );
}

/** What says where one character a reader sees ends, where the platform has one. */
const GRAPHEMES =
  typeof Intl !== 'undefined' && 'Segmenter' in Intl
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

/**
 * The one character a reader sees at an offset into a run of text.
 *
 * An offset counts UTF-16 units, and an emoji is two of them at the least. A key
 * that took one unit took half an emoji, and what was left is not a character:
 * the document had a lone surrogate in it from then on. Without a segmenter the
 * two halves of a pair are still told apart by hand.
 */
function characterAt(data: string, offset: number): { start: number; end: number } {
  if (GRAPHEMES) {
    // Walked rather than asked with `containing`, which WebKit answers wrongly
    // at the start of a character: with the character before it as well, so
    // `Delete` in front of an emoji took the letter in front of that too.
    for (const { index, segment } of GRAPHEMES.segment(data)) {
      if (offset < index + segment.length) {
        return { start: index, end: index + segment.length };
      }
    }
  }

  const code = data.charCodeAt(offset);
  const low = code >= 0xdc00 && code <= 0xdfff;
  const high = code >= 0xd800 && code <= 0xdbff;

  return { start: offset - (low ? 1 : 0), end: offset + (high ? 2 : 1) };
}

/** One drawn character in a run of text: where it starts and where it ends. */
interface MawyDrawnCharacter {
  node: Text;
  offset: number;
  end: number;
}

/** The drawn character before this place, or `null` at the very start. */
function before(root: HTMLElement, node: Node, offset: number): MawyDrawnCharacter | null {
  if (node.nodeType === 3 && offset > 0) {
    const character = characterAt((node as Text).data, offset - 1);

    return { node: node as Text, offset: character.start, end: character.end };
  }

  const child = node.nodeType === 1 ? node.childNodes[offset - 1] : null;
  const previous = child ? runBeside(root, child, true) : neighbour(root, node, true);

  if (!previous) {
    return null;
  }

  const character = characterAt(previous.data, previous.data.length - 1);

  return { node: previous, offset: character.start, end: character.end };
}

/** The drawn character after this place, or `null` at the very end. */
function after(root: HTMLElement, node: Node, offset: number): MawyDrawnCharacter | null {
  if (node.nodeType === 3 && offset < (node as Text).data.length) {
    const character = characterAt((node as Text).data, offset);

    return { node: node as Text, offset: character.start, end: character.end };
  }

  const child = node.nodeType === 1 ? node.childNodes[offset] : null;
  let next = child ? runBeside(root, child, false) : null;

  if (!child) {
    // Off the end of an element: the walk starts from its last descendant, or
    // it would go through what the place is already after.
    let last: Node = node;

    while (last.lastChild) {
      last = last.lastChild;
    }

    next = neighbour(root, last, false);
  }

  if (!next) {
    return null;
  }

  return { node: next, offset: 0, end: characterAt(next.data, 0).end };
}

/**
 * A drawn thing with no text in it, next to a place on the page.
 *
 * An image and a hard break are one character to a reader and none at all to a
 * walk over the runs of text — so without this, backspace beside an image would
 * find the letter on the other side of it and take that instead.
 */
function atomAt(root: HTMLElement, node: Node, offset: number, back: boolean): HTMLElement | null {
  const beside =
    node.nodeType === 3
      ? (back ? offset === 0 : offset === (node as Text).data.length)
        ? back
          ? node.previousSibling
          : node.nextSibling
        : null
      : node.nodeType === 1
        ? node.childNodes[back ? offset - 1 : offset]
        : null;

  // The marker a line of a cell written as a list item is drawn with has a
  // glyph in it, and is one thing all the same: `Backspace` after it takes the
  // marker and the spaces in front of it, the way it gives up a list item.
  return beside?.nodeType === 1 &&
    (!beside.textContent || (beside as HTMLElement).hasAttribute('data-mawy-atom')) &&
    (beside as HTMLElement).hasAttribute('data-mawy-range') &&
    root.contains(beside)
    ? (beside as HTMLElement)
    : null;
}

/** Everything an atom was written with, taken out in one go. */
function removeAtom(value: string, atom: HTMLElement): MawyEdit | null {
  const range = rangeOf(atom);

  return range
    ? { value: value.slice(0, range.start) + value.slice(range.end), caret: range.start }
    : null;
}

/**
 * Backspace.
 *
 * One drawn character goes, which is not the same as one written character:
 * the `d` at the end of `**bold**` is one of eight, and taking the two before
 * the caret would leave the emphasis unclosed. When the character before the
 * caret turns out to be in another block, what lies between the two is the
 * blank line separating them and this block's own markers, and taking *that*
 * out is what joins them — which is what backspace at the start of a paragraph
 * is for.
 */
/** How many line endings a run of the document holds. */
function lines(value: string, from: number, to: number): number {
  let count = 0;

  for (let at = value.indexOf('\n', from); at !== -1 && at < to; at = value.indexOf('\n', at + 1)) {
    count += 1;
  }

  return count;
}

/**
 * A divider beside an empty paragraph taken away, with the caret left on that
 * paragraph.
 *
 * `Backspace` in an empty paragraph takes the paragraph away and puts the caret
 * at the end of whatever is above it. A divider has no end for a caret to be
 * at — it draws no characters of its own — so the paragraph came away and the
 * caret stayed where it was, which is a key that looks as though it did
 * nothing; and between two dividers there was no way to take either of them
 * out at all. The divider goes instead, which is the only thing the key can
 * mean there, and the caret goes on the blank line the two blocks either side
 * of it are left with. `Delete` is the same, read the other way.
 */
function asideRule(value: string, rule: MdRange): MawyEdit {
  const gone = removeBlock(value, rule.start, rule.end);

  return { value: gone.value, caret: Math.max(0, gone.start - 1), betweenBlocks: true };
}

/**
 * `Backspace` at the start of a block, or `Delete` at the end of one, beside
 * a block that has no words of its own or none at that edge. `undefined` where
 * the block beside it does have them, and the walk over the runs of text is
 * right; `null` for a key that has nothing to do.
 *
 * A walk over the runs of text steps straight over a picture, a divider and
 * drawn HTML, which have none. So the key found the words on the far side of
 * them and took everything in between: `Backspace` under a picture joined that
 * line to the paragraph over the picture, and the picture went with the blank
 * lines.
 *
 * A picture at that edge is one more thing on a line, so the two are joined
 * with the picture kept. A divider is what the key takes, and the line the
 * caret is on stays what it is, as it does in an empty paragraph beside one.
 * Anything else is left alone.
 */
function wordless(
  value: string,
  root: HTMLElement,
  top: HTMLElement,
  found: Node | null,
  back: boolean,
  caret: number
): MawyEdit | null | undefined {
  const beside = back ? top.previousElementSibling : top.nextElementSibling;
  const range = topRange(beside);

  if (!beside || !range || beside.closest(NOTES)) {
    return undefined;
  }

  if (beside.tagName === 'HR') {
    const gone = removeBlock(value, range.start, range.end);

    return { value: gone.value, caret: back ? caret - (value.length - gone.value.length) : caret };
  }

  const pictures = [...beside.querySelectorAll('img[data-mawy-range]')].map(rangeOf);
  const picture = back ? pictures[pictures.length - 1] : pictures[0];

  if (picture && (back ? picture.end === range.end : picture.start === range.start)) {
    return back
      ? { value: value.slice(0, range.end) + value.slice(caret), caret: range.end }
      : { value: value.slice(0, caret) + value.slice(range.start), caret };
  }

  // Something drawn with no text in it, past which the walk found words.
  return found && beside.contains(found) ? undefined : root.contains(beside) ? null : undefined;
}

/**
 * Whether the blank line at `at` is a list's own separator, with items either
 * side of it.
 *
 * `Enter` on an empty item in the middle of a list gives the marker up and
 * leaves that line behind. One blank line does not end a list, so what is left
 * is one loose list with the caret between two of its items — drawn as the two
 * lists and the empty paragraph the first letter typed will make. See
 * `withRoom`.
 *
 * Taking the line away is what puts the list back the way it was, and it is
 * the only thing a delete on that paragraph can mean: it has nothing in it and
 * no blank line of its own to give up.
 */
export function betweenItems(value: string, at: number, options: MarkdownOptions): boolean {
  return documentOf(value, options).root.children.some(
    (block) =>
      block.type === 'list' &&
      block.range.start < at &&
      at < block.range.end &&
      !block.children.some((item) => item.range.start <= at && at <= item.range.end)
  );
}

/**
 * `Backspace` in front of the first words of a document, where there is nothing
 * above to join to and the marker is what the key takes. A heading that opens a
 * document would otherwise be a heading for good, with the key that takes one
 * away anywhere else doing nothing here.
 */
function markerGivenUp(value: string, caret: number): MawyEdit | null {
  const from = startOfLine(value, caret);
  const marker = value.slice(from, caret);

  if (!marker.trim() || !OPENING.test(marker)) {
    return null;
  }

  // A number under a line of words is that line going on, so the items below a
  // first item given up are parted from it, or they stop being a list.
  const stop = value.indexOf('\n', caret);
  const below = stop === -1 ? '' : value.slice(stop + 1).split('\n', 1)[0];
  const edit = splice(value, from, caret, '');
  const end = stop - marker.length;

  return /^\d{1,9}[.)][ \t]/.test(below)
    ? { value: `${edit.value.slice(0, end)}\n${edit.value.slice(end)}`, caret: from }
    : edit;
}

/**
 * The same, asked from a keydown. WebKit sends no `beforeinput` for a key it has
 * decided has nothing to delete, and in front of the first words is one of those.
 */
export function firstMarkerGone(
  root: HTMLElement,
  value: string,
  aim: MawyAim | null,
  options: MarkdownOptions = {}
): MawyEdit | null {
  const place = placeOf(root, value, aim);

  // Nothing drawn in front of the caret is not nothing written there: an empty
  // item above draws no run of text either, and `Backspace` takes that item.
  return place &&
    place.start === place.end &&
    !value.slice(0, startOfLine(value, place.start)).trim() &&
    !before(root, place.node, place.offset) &&
    !atomAt(root, place.node, place.offset, true)
    ? (lifted(value, place.start, options) ?? markerGivenUp(value, place.start))
    : null;
}

/** What a quotation writes in front of each of its lines. */
const QUOTES = /^(?:[ \t]*>[ \t]?)*/;

/**
 * The empty list item next to the line a place is on, above it or below it, as
 * the run of the document that taking it out takes; or `null`.
 *
 * An item with nothing in it has no run of text, so the walk over the runs that
 * `Backspace` and `Delete` take their character from stepped straight over it,
 * and over every other empty item in a row, and the key then took everything
 * up to the words on the far side. Three empty items `Enter` had pushed a word
 * down past went in one press, and the word's own item with them, into the end
 * of the item above. One press takes one item now, the nearest.
 *
 * Next to means on the line beside, or with one blank line between: a loose
 * list writes one between its items. Two blank lines are an empty paragraph of
 * their own (see `blankParagraphs`), which a press takes first. The parser has
 * the last word on whether a line that looks like an empty item is one, since
 * inside a code block it is the characters it is.
 */
function emptyItemBeside(
  value: string,
  at: number,
  back: boolean,
  options: MarkdownOptions
): { start: number; end: number; marker: number } | null {
  let edge = back ? startOfLine(value, at) : value.indexOf('\n', at);

  for (let step = 0; step < 2; step += 1) {
    if (back ? edge === 0 : edge === -1) {
      return null;
    }

    const start = back ? startOfLine(value, edge - 1) : edge + 1;
    const stop = back ? edge - 1 : value.indexOf('\n', start);
    const end = stop === -1 ? value.length : stop;
    const text = value.slice(start, end);
    const bare = text.slice(QUOTES.exec(text)?.[0].length ?? 0);

    if (!bare.trim()) {
      edge = back ? start : stop;
      continue;
    }

    if (!EMPTY_ITEM.test(bare)) {
      return null;
    }

    const marker = end - bare.trimStart().length;
    const { root, footnotes } = documentOf(value, options);
    const item = itemAt([...root.children, ...footnotes], marker);

    if (
      item?.type !== 'listItem' ||
      item.range.start !== marker ||
      (item.children as MdNode[]).length
    ) {
      return null;
    }

    // The line and the line ending after it, or the one before it where the
    // item is the last line of the document.
    return stop === -1 ? { start: start - 1, end, marker } : { start, end: stop + 1, marker };
  }

  return null;
}

/**
 * A run of the document taken out, and the line endings either side of it
 * brought back to one blank line where taking it out left more.
 *
 * An empty item with a blank line either side of it, in a loose list, leaves
 * two blank lines in a row once it goes, which is a run neither surface writes.
 */
function takenOut(value: string, run: { start: number; end: number }): string {
  const out = value.slice(0, run.start) + value.slice(run.end);
  let from = run.start;
  let to = run.start;

  while (out[from - 1] === '\n') {
    from -= 1;
  }

  while (out[to] === '\n') {
    to += 1;
  }

  return to - from > 2 ? `${out.slice(0, from)}\n\n${out.slice(to)}` : out;
}

/** The list items a place is inside, outermost first. */
function itemsAt(nodes: readonly MdNode[], at: number, found: MdNode[] = []): MdNode[] {
  for (const node of nodes) {
    if (at < node.range.start || at > node.range.end) {
      continue;
    }

    if (node.type === 'listItem') {
      found.push(node);
    }

    if ('children' in node) {
      itemsAt(node.children as MdNode[], at, found);
    }

    return found;
  }

  return found;
}

/**
 * An item's marker, held in by spaces, with nothing but the marker and a box
 * between the start of the line and a place: the start of a nested item's words.
 */
const NESTED_OPENING = /^ +(?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?$/;

/**
 * `Backspace` in front of the words of an item inside another item: the item a
 * level out, its words kept, or `null` where the caret is not there.
 *
 * The walk took the character before the caret, which is the last of the
 * parent item's own words, and joined the two: `- one` over `  - two` became
 * `- onetwo`, a nested item's words run on into its parent's. Every editor with
 * nested lists steps an item out a level from here instead, which is also what
 * `Enter` on an empty nested item does (see `movedOut`), so the two keys leave a
 * list the way it was written into. At the outermost level there is nowhere
 * further out, and the item leaves the list instead (see `lifted`).
 */
function outdented(value: string, caret: number, options: MarkdownOptions): MawyEdit | null {
  const lineStart = startOfLine(value, caret);
  const stop = value.indexOf('\n', caret);

  if (
    !NESTED_OPENING.test(value.slice(lineStart, caret)) ||
    !value.slice(caret, stop === -1 ? value.length : stop).trim()
  ) {
    return null;
  }

  const { root, footnotes } = documentOf(value, options);
  const items = itemsAt([...root.children, ...footnotes], caret);

  if (items.length < 2 || startOfLine(value, items[items.length - 1].range.start) !== lineStart) {
    return null;
  }

  return stepOut(value, caret, options);
}

/**
 * The item a place is in, a level out, and the place moved with it; or `null`
 * where what that writes is not an item the parser reads.
 */
function stepOut(value: string, at: number, options: MarkdownOptions): MawyEdit | null {
  const next = indent({ value, start: at, end: at }, true);

  if (next.value === value) {
    return null;
  }

  const moved = startOfLine(next.value, next.start);
  const item = itemAt(documentOf(next.value, options).root.children, next.start);

  return item && item.range.start >= moved ? { value: next.value, caret: next.start } : null;
}

/**
 * An empty item taken out, as `emptyItemBeside` found it, with the numbers of a
 * numbered list under it counted down into its place. See `countedInto`.
 *
 * `back` is `Backspace`, whose caret is in front of the words of the item under
 * the one taken out, and whose own number may lose a digit in front of it.
 */
function itemGone(
  value: string,
  run: { start: number; end: number; marker: number },
  caret: number,
  back: boolean,
  options: MarkdownOptions
): MawyEdit {
  const own = /^\d{1,9}/.exec(value.slice(run.marker, run.marker + 10));
  const out = takenOut(value, run);
  const at = back ? caret - (value.length - out.length) : caret;
  const stop = out.indexOf('\n', at);
  const line = back ? startOfLine(out, at) : stop + 1;

  if (!own || (!back && stop === -1)) {
    return { value: out, caret: at };
  }

  const text = out.slice(
    line,
    out.indexOf('\n', line) === -1 ? out.length : out.indexOf('\n', line)
  );
  const counted = countedInto(
    out,
    line + (/^(?:[ \t]*>[ \t]?)*[ \t]*/.exec(text)?.[0].length ?? 0),
    Number.parseInt(own[0], 10),
    options
  );

  return { value: counted, caret: back ? keptFromEnd(out, at, counted) : at };
}

/**
 * A numbered list with the item at `at` and those under it counted on from the
 * item above it, as far as they counted on from `was`, which is the number of
 * an item that is no longer there. With no item above, the list goes on
 * starting from `was`, as it did. See `renumbered`.
 */
function countedInto(value: string, at: number, was: number, options: MarkdownOptions): string {
  const document = documentOf(value, options);
  const place = itemIn([...document.root.children, ...document.footnotes], at);

  if (!place?.list.ordered) {
    return value;
  }

  if (place.index > 0) {
    const above = ordinalOf(value, place.list.children[place.index - 1]);

    return above === null ? value : countedOn(value, place.list, place.index - 1, above, was, 0);
  }

  const own = ordinalOf(value, place.list.children[0]);

  return own === was + 1
    ? renumbered(value.slice(0, at) + was + value.slice(at + String(own).length), at, own)
    : value;
}

/**
 * Where a place is after an edit that left as many lines above it and the rest
 * of its own line as they were, counted from the end of that line: a number in
 * front of it may have lost a digit.
 */
function keptFromEnd(was: string, at: number, now: string): number {
  const index = was.slice(0, at).split('\n').length - 1;
  const end = (text: string) => {
    let start = 0;

    for (let count = 0; count < index; count += 1) {
      start = text.indexOf('\n', start) + 1;
    }

    const stop = text.indexOf('\n', start);

    return stop === -1 ? text.length : stop;
  };

  return end(now) - (end(was) - at);
}

/** What carries a list item's line, its indentation, and its marker with a box. */
const ITEM_OPENING =
  /^((?:[ \t]*>[ \t]?)*)([ \t]*)((?:[-*+]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)$/;

/**
 * `Backspace` in front of the words of an item of a list that is inside no other
 * item: the item a paragraph, its words kept, or `null` where the caret is not
 * there.
 *
 * The walk took the character before the caret, which is the last of the item
 * above, and joined the two: `- one` over `- two` became `- onetwo`, so the only
 * way to turn an item back into words was to retype them. A word processor
 * takes the bullet off first, and a second press joins what is left to the line
 * above, which is what happens here: the words of the item a paragraph of their
 * own, parted from the items either side of it by the blank lines a paragraph
 * needs, and a second `Backspace` at its start joins it to the item above (see
 * `joinedOnto`). A box goes with the marker. The item's other lines move back by
 * the width of its marker, so a second paragraph of it is a paragraph and a
 * list inside it a list. The numbers of a numbered list under it count on from
 * the item above it, as they would in a word processor. A nested item steps out
 * a level instead (see `outdented`).
 */
function lifted(value: string, caret: number, options: MarkdownOptions): MawyEdit | null {
  const start = startOfLine(value, caret);
  const opening = ITEM_OPENING.exec(value.slice(start, caret));
  const stop = value.indexOf('\n', caret);

  if (!opening || !value.slice(caret, stop === -1 ? value.length : stop).trim()) {
    return null;
  }

  const [, quotes, indentation, marker] = opening;
  const at = start + quotes.length + indentation.length;
  const document = documentOf(value, options);
  const blocks = [...document.root.children, ...document.footnotes];
  const place = itemIn(blocks, at);

  if (!place || itemsAt(blocks, at).length !== 1) {
    return null;
  }

  const item = place.list.children[place.index];
  // The items under it first, which leaves every offset above them as it was.
  const counted = countedWithout(value, at);
  const close = value.indexOf('\n', item.range.end);
  const last = close === -1 ? value.length : close;
  const body = value
    .slice(start, last)
    .split('\n')
    .map((line, index) => {
      if (index === 0) {
        return (
          quotes + indentation + line.slice(quotes.length + indentation.length + marker.length)
        );
      }

      const carried = QUOTES.exec(line)?.[0] ?? '';
      const rest = line.slice(carried.length);
      const lead = (/^[ \t]*/.exec(rest)?.[0].length ?? 0) - indentation.length;

      return lead > 0
        ? carried +
            rest.slice(0, indentation.length) +
            rest.slice(indentation.length + Math.min(lead, marker.length))
        : line;
    })
    .join('\n');
  const line = (from: number) => {
    const end = counted.indexOf('\n', from);

    return counted.slice(from, end === -1 ? counted.length : end);
  };
  const said = (text: string) => Boolean(text.slice(QUOTES.exec(text)?.[0].length ?? 0).trim());
  const blank = `${quotes.trimEnd()}\n`;
  // A line of words straight under an item, or straight over one that may not
  // interrupt a paragraph, is that item's words run on.
  const gap = start > 0 && said(line(startOfLine(counted, start - 1))) ? blank : '';
  let next = counted.slice(0, start) + gap + body + counted.slice(last);
  const end = start + gap.length + body.length;
  const caretAt = start + gap.length + quotes.length + indentation.length;

  if (end < next.length) {
    const under = line(last + 1);
    const carried = QUOTES.exec(under)?.[0].length ?? 0;
    const words = under.slice(carried);
    const after = documentOf(next, options);
    const kept =
      ITEM_OPENS.test(words) &&
      itemIn(
        [...after.root.children, ...after.footnotes],
        end + 1 + carried + (/^[ \t]*/.exec(words)?.[0].length ?? 0)
      );

    if (words.trim() && !kept) {
      next = `${next.slice(0, end)}\n${blank.slice(0, -1)}${next.slice(end)}`;
    }
  }

  const read = documentOf(next, options);

  return itemsAt([...read.root.children, ...read.footnotes], caretAt).length
    ? null
    : { value: next, caret: caretAt };
}

/**
 * A paragraph joined onto the list item above it, with the blank line under it
 * taken out as well where that would make two lists one loose one.
 *
 * Between two lists of the same kind, a paragraph is what keeps them two, and
 * the blank lines either side of it are what it needs. Joined to the item
 * above, which is what a second `Backspace` does to an item `lifted` made a
 * paragraph, the blank line under it was left between two items of what was
 * now one list, and one blank line between two items is a loose list: every
 * item a paragraph and further from the next. Taken out where what is left is
 * a tight list, which it is only where both were, and the numbers under it
 * counted on from the item it joined.
 */
function joinedOnto(edit: MawyEdit, options: MarkdownOptions): MawyEdit {
  const { value, caret } = edit;
  const document = documentOf(value, options);
  const blocks = [...document.root.children, ...document.footnotes];
  const items = itemsAt(blocks, caret);
  const item = items[items.length - 1];
  const place = item ? itemIn(blocks, item.range.start) : null;
  const under = place?.list.children[place.index + 1];

  if (!place?.list.loose || !under) {
    return edit;
  }

  const close = value.indexOf('\n', item.range.end);
  const opening = startOfLine(value, under.range.start);

  if (close === -1 || close >= opening || value.slice(close, opening).replace(/[\s>]/g, '')) {
    return edit;
  }

  const next = value.slice(0, close + 1) + value.slice(opening);
  const read = documentOf(next, options);
  const joined = itemIn([...read.root.children, ...read.footnotes], item.range.start);
  const number = joined ? ordinalOf(next, joined.list.children[joined.index + 1] ?? item) : null;

  if (!joined || joined.list.loose) {
    return edit;
  }

  return {
    value:
      joined.list.ordered && number !== null
        ? renumbered(next, item.range.start, number - 1)
        : next,
    caret
  };
}

function deleteBefore(
  root: HTMLElement,
  value: string,
  node: Node,
  offset: number,
  caret: number,
  options: MarkdownOptions
): MawyEdit | null {
  const drawn = sourceAt(root, node, offset, value);

  if (drawn !== null && drawn < caret) {
    // The caret is past the last character the page can draw — the whitespace
    // at the end of a line, which Markdown does not keep and which is therefore
    // in the file and nowhere else. There is no drawn character to take, so the
    // written one goes. See `MawyAim`.
    return splice(value, caret - 1, caret, '');
  }

  const atom = atomAt(root, node, offset, true);

  if (atom) {
    return removeAtom(value, atom);
  }

  // At the start of a code block the fences go, and what was in the block is a
  // paragraph — which is what `Backspace` at the start of any other block with
  // a marker does to the marker. There is no joining a code block to what is
  // above it, and with nothing to join and nothing to take, a block with
  // nothing in it could not be got rid of at all.
  const block = blockAt(root, node);

  if (block?.tagName === 'PRE') {
    const back = before(root, node, offset);

    if (!back || !block.contains(back.node)) {
      return fencedAt(value, caret) ? unfenced(value, caret) : null;
    }
  }

  const top = topOf(root, node);
  const empty = emptyAt(top);

  // In an empty paragraph, the paragraph goes: what lies between the end of
  // whatever is drawn above it and the paragraph itself, which is its blank line
  // and its separator. The caret lands at that end. Joining the paragraph to
  // the text above, which is what the walk below does, would take every other
  // empty paragraph between the two with it.
  if (top && empty !== null) {
    const previous = top.previousElementSibling;
    const above = topRange(previous);

    if (!above || above.end >= empty) {
      return null;
    }

    if (previous?.tagName === 'HR') {
      return asideRule(value, above);
    }

    // Only where the paragraph has a blank line of its own to give up. A
    // paragraph `room` is drawing for a caret with nowhere else to be has none
    // — the one line ending between it and the block above is the separator
    // those two blocks need — and taking that away joins them: a paragraph
    // over a divider is that paragraph underlined, which is a heading.
    //
    // Between two items of one list, joining them is the whole point: the line
    // is the list's own separator and the list goes back to what it was. See
    // `betweenItems`.
    return lines(value, above.end, empty) > 1 || betweenItems(value, empty, options)
      ? { value: value.slice(0, above.end) + value.slice(empty), caret: above.end }
      : null;
  }

  // In front of a block's words, an empty item above goes on its own, a nested
  // item's words step out a level, and any other item's words leave the list.
  // See `emptyItemBeside`, `outdented` and `lifted`.
  if (block && !block.matches(CLOSED) && atStartOf(block, node, offset)) {
    const item = emptyItemBeside(value, caret, true, options);

    if (item) {
      return itemGone(value, item, caret, true, options);
    }

    const out = outdented(value, caret, options) ?? lifted(value, caret, options);

    if (out) {
      return out;
    }
  }

  const back = before(root, node, offset);

  // At the start of a block with an empty paragraph above it, the empty
  // paragraph goes and the block stays what it is.
  if (top && (!back || !top.contains(back.node))) {
    const above = emptyAt(top.previousElementSibling);
    const range = topRange(top);

    if (above !== null && range && above < range.start) {
      return {
        value: value.slice(0, above) + value.slice(range.start),
        caret: caret - (range.start - above)
      };
    }

    // What is above draws no words of its own, so the run of text the walk
    // found is on the far side of it. See `wordless`.
    const beside = range ? wordless(value, root, top, back?.node ?? null, true, caret) : undefined;

    if (beside !== undefined) {
      return beside;
    }
  }

  if (!back) {
    return markerGivenUp(value, caret);
  }

  const from = sourceAt(root, back.node, back.offset, value);
  const to = sourceAt(root, back.node, back.end, value);

  if (from === null || to === null) {
    return null;
  }

  const here = blockAt(root, node);
  const there = blockAt(root, back.node);

  // Markup written out as its characters is a block to the walk and a run of
  // the same line to the document, with nothing between the two to join.
  if (here !== there && to !== caret) {
    return joins(here, there) && to < caret
      ? joinedOnto(splice(value, to, caret, ''), options)
      : null;
  }

  // `deleted` for the last character of a bold word, which takes the markers
  // with it. `**` left on a line of its own is neither bold nor nothing.
  return deleted(value, from, Math.max(to, from + 1));
}

/** Delete, which is the same rule read the other way. */
function deleteAfter(
  root: HTMLElement,
  value: string,
  node: Node,
  offset: number,
  caret: number,
  options: MarkdownOptions
): MawyEdit | null {
  const atom = atomAt(root, node, offset, false);

  if (atom) {
    return removeAtom(value, atom);
  }

  const top = topOf(root, node);
  const empty = emptyAt(top);

  // `Backspace`'s two rules for an empty paragraph, read from the other side:
  // in one, it goes and the caret is where the next block starts; at the end
  // of a block with one under it, that one goes.
  if (top && empty !== null) {
    const next = top.nextElementSibling;
    const below = topRange(next);

    if (!below || below.start <= empty) {
      return null;
    }

    if (next?.tagName === 'HR') {
      return asideRule(value, below);
    }

    return lines(value, empty, below.start) > 1 || betweenItems(value, empty, options)
      ? { value: value.slice(0, empty) + value.slice(below.start), caret: empty }
      : null;
  }

  // After a block's words, an empty item below goes on its own. See
  // `emptyItemBeside`.
  const block = blockAt(root, node);

  if (block && !block.matches(CLOSED) && atEndOf(block, node, offset)) {
    const item = emptyItemBeside(value, caret, false, options);

    if (item) {
      return itemGone(value, item, caret, false, options);
    }
  }

  const ahead = after(root, node, offset);

  if (top && (!ahead || !top.contains(ahead.node))) {
    const below = emptyAt(top.nextElementSibling);
    const range = topRange(top);
    const from = range ? Math.max(caret, range.end) : caret;

    if (below !== null && below > from) {
      return { value: value.slice(0, from) + value.slice(below), caret };
    }

    const beside = range
      ? wordless(value, root, top, ahead?.node ?? null, false, caret)
      : undefined;

    if (beside !== undefined) {
      return beside;
    }
  }

  if (!ahead) {
    return null;
  }

  const from = sourceAt(root, ahead.node, ahead.offset, value);
  const to = sourceAt(root, ahead.node, ahead.end, value);

  if (from === null || to === null) {
    return null;
  }

  const here = blockAt(root, node);
  const there = blockAt(root, ahead.node);

  if (here !== there && from !== caret) {
    return joins(here, there) && from > caret
      ? joinedOnto({ value: value.slice(0, caret) + value.slice(from), caret }, options)
      : null;
  }

  return deleted(value, from, Math.max(to, from + 1));
}

/** The fenced code block a caret is in, taken off, with the caret kept among its characters. */
function unfenced(value: string, caret: number): MawyEdit {
  const after = runCommand('codeBlock', { value, start: caret, end: caret });

  return { value: after.value, caret: after.start };
}

/** The run of fence characters a line opens a fenced block with. */
const FENCE_OPEN = /^[ \t>]*(`{3,}|~{3,})/;

/**
 * A line that is a run of fence characters and nothing else, which is what
 * closes a fence.
 *
 * Whatever carries the line is stepped over, and so is any indentation, rather
 * than the three spaces a closing fence is allowed: a line indented further is
 * not a fence, so reading one as a fence only ever writes a longer fence around
 * code that did not need it, and reading a fence as words loses the code under
 * it. A block nested deep enough to be indented that far is the case that costs.
 */
const FENCE_RUN = /^[ \t>]*(`{3,}|~{3,})[ \t]*$/;

/**
 * The block a caret is in kept fenced, when what went into it holds a fence.
 *
 * Everything in a code block is the characters it is, so three backticks typed
 * into one are three characters somebody wants in their code. To the parser the
 * same three close the block, and everything under them stopped being code — a
 * document again, halfway down what was being written.
 *
 * So the fences grow instead: a block holding a run of three is written with
 * four, which is what the notation has for exactly this, and what every file
 * that shows Markdown inside Markdown is written with. The caret moves with
 * them, since the opening fence is in front of everything the block holds.
 *
 * The edit is left alone wherever it did not turn out to be an edit inside one
 * block's characters — a `Backspace` at the start that took the fences off, or
 * anything else that moved the opening line.
 */
export function fenceKept(was: string, at: number, edit: MawyEdit): MawyEdit {
  const code = fencedAt(was, at);
  const head = code ? was.indexOf('\n', code.range.start) : -1;

  if (!code || head === -1) {
    return edit;
  }

  const line = was.slice(code.range.start, head);
  const open = FENCE_OPEN.exec(line);

  if (!open || edit.value.slice(code.range.start, head) !== line) {
    return edit;
  }

  const marker = open[1];
  const delta = edit.value.length - was.length;
  const to = code.content.end + delta;

  if (to < code.content.start) {
    return edit;
  }

  let longest = 0;

  for (const inside of edit.value.slice(code.content.start, to).split('\n')) {
    const run = FENCE_RUN.exec(inside);

    if (run && run[1][0] === marker[0] && run[1].length >= marker.length) {
      longest = Math.max(longest, run[1].length);
    }
  }

  if (!longest) {
    return edit;
  }

  const grown = marker[0].repeat(longest + 1 - marker.length);
  // The closing fence, which is the block's last line where it has one: a block
  // the document ends inside has none to grow. Written first, so that the
  // opening fence's own place is still where it was.
  const end = code.range.end + delta;
  const from = edit.value.lastIndexOf('\n', end - 1) + 1;
  const closing = FENCE_RUN.exec(edit.value.slice(from, end));
  const shut = closing
    ? from + edit.value.slice(from, end).indexOf(closing[1]) + closing[1].length
    : -1;
  const value =
    shut === -1 ? edit.value : edit.value.slice(0, shut) + grown + edit.value.slice(shut);
  const opened = code.range.start + line.indexOf(marker) + marker.length;

  return {
    ...edit,
    value: value.slice(0, opened) + grown + value.slice(opened),
    caret: edit.caret + grown.length
  };
}

/** A quotation carries its own marker down the way a list carries a bullet. */
const QUOTED = /^((?:[ \t]*>[ \t]?)+)(.*)$/;

/** A line that opens a list item, with whatever carries it taken off. */
const ITEM_OPENS = /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]/;

function continueQuote(value: string, caret: number): MawyEdit | null {
  const from = value.lastIndexOf('\n', caret - 1) + 1;
  const quote = QUOTED.exec(value.slice(from, caret));

  if (!quote) {
    return null;
  }

  const [, marker, content] = quote;
  const stop = value.indexOf('\n', caret);

  // A list inside the quotation goes on as a list. See `carryQuote`.
  if (ITEM_OPENS.test(content)) {
    const carried = carryQuote({ value, start: caret, end: caret });

    return carried && { value: carried.value, caret: carried.start };
  }

  if (!content.trim() && value.slice(caret, stop === -1 ? value.length : stop).trim()) {
    // In front of the words of a quoted line, which is the line pushed down
    // rather than an empty one given up. Over the quotation's first line there
    // is no quoted line to leave blank, so a paragraph is opened above it.
    return from > 0 && QUOTED.test(value.slice(startOfLine(value, from - 1), from - 1))
      ? splice(value, caret, caret, `\n${marker}`)
      : { value: `${value.slice(0, from)}\n\n${value.slice(from)}`, caret: caret + 2 };
  }

  if (!content.trim()) {
    // An empty quoted line: the marker goes, the same way an empty list item
    // gives its bullet up rather than making another one. With the blank quoted
    // line `Enter` wrote above it, which has nothing left to separate.
    const above = from > 0 ? startOfLine(value, from - 1) : from;
    const start = /^[ \t>]+$/.test(value.slice(above, Math.max(above, from - 1))) ? above : from;

    return { value: value.slice(0, start) + value.slice(caret), caret: start, betweenBlocks: true };
  }

  // Two lines rather than one, and the middle one blank. A quotation's lines
  // run on into a single paragraph, so `> a` under `> b` is one paragraph with
  // a soft break in it — and `Enter` in a drawn document is meant to end the
  // paragraph, not wrap it.
  const text = `\n${marker}\n${marker}`;

  return {
    value: value.slice(0, caret) + text + value.slice(caret),
    caret: caret + text.length,
    // The line it opens is a `>` with nothing after it, which the parser reads
    // as blank and gives no block of its own. So the caret is left where the
    // page draws nothing, and the drawn surface is asked for the room to put
    // it in. See `withRoom`.
    betweenBlocks: true
  };
}

/** A document with a footnote written in it somewhere, which is most of none. */
const ANY_NOTE = /^\[\^[^\]]+\]:/m;

/** How far a footnote's later paragraphs are indented, which is what GitHub reads. */
export const NOTE_INDENT = '    ';

/**
 * A footnote carried down the way a list carries its bullet, or `null` where
 * the caret is not in one.
 *
 * A footnote's later paragraphs are written indented under its first line, and
 * `Enter` in one had no rule of its own: the press fell through to the one that
 * ends a block, which wrote the blank lines a paragraph is made of at the end
 * of the document and took the caret out of the note with them. So a note could
 * be opened and never added to.
 *
 * The blank line and the indentation together are what keeps the next paragraph
 * inside the note. The caret goes after the indentation, on a line the parser
 * reads as blank, and the paragraph drawn for it is the one `withRoom` gives a
 * caret with nowhere else to be.
 */
function continueNote(value: string, caret: number, options: MarkdownOptions): MawyEdit | null {
  if (!ANY_NOTE.test(value)) {
    return null;
  }

  const note = documentOf(value, options).footnotes.find(
    (each) => each.range.start <= caret && caret <= each.range.end
  );

  if (!note) {
    return null;
  }

  const text = `\n\n${NOTE_INDENT}`;

  return {
    value: value.slice(0, caret) + text + value.slice(caret),
    caret: caret + text.length,
    betweenBlocks: true
  };
}

/**
 * The document with a task's box ticked or unticked, from the place the task's
 * item starts, or its line of a table cell. `null` where there is no box.
 *
 * The first `[ ]` or `[x]` on the line after that place, which is the box: the
 * marker comes before it, and the words that could hold brackets of their own
 * come after it.
 */
export function toggledTask(value: string, at: number): string | null {
  const stop = value.indexOf('\n', at);
  const found = /\[([ xX])\]/.exec(value.slice(at, stop === -1 ? value.length : stop));

  if (!found) {
    return null;
  }

  const box = at + found.index + 1;

  return value.slice(0, box) + (found[1] === ' ' ? 'x' : ' ') + value.slice(box + 1);
}

/** A list item's marker at the start of a line of a cell. See `toggleCellList` in `commands.ts`. */
const CELL_ITEM = /^(?:([-*+])( \[[ xX]\])?|(\d{1,9})([.)])) /;

/**
 * `Enter` in a table cell: a line break, and on a line of the cell that opens
 * with a list item's marker, the marker carried down onto the line the break
 * starts, the way it is carried down a list.
 *
 * On a line with nothing after its marker the marker goes instead, which is the
 * way out of a list in a cell as it is the way out of a list. A caret in front
 * of the marker, or a selection, is only a break.
 */
function cellBreak(value: string, start: number, end: number): MawyEdit {
  let from = start;

  while (
    from > 0 &&
    value[from - 1] !== '\n' &&
    !(value[from - 1] === '|' && value[from - 2] !== '\\') &&
    !/<br\s*\/?>$/i.test(value.slice(Math.max(0, from - 6), from))
  ) {
    from -= 1;
  }

  let to = start;

  while (
    to < value.length &&
    value[to] !== '\n' &&
    !(value[to] === '|' && value[to - 1] !== '\\') &&
    !/^<br\s*\/?>/i.test(value.slice(to, to + 6))
  ) {
    to += 1;
  }

  const line = value.slice(from, to);
  const marker = from + line.length - line.trimStart().length;
  const item = start === end ? CELL_ITEM.exec(value.slice(marker, to)) : null;

  if (!item || start < marker + item[0].length) {
    return splice(value, start, end, '<br>');
  }

  const rest = value.slice(marker + item[0].length, to);

  if (!rest.trim()) {
    // The space after the marker stays where nothing else is left to set the
    // cell off from its pipe.
    return splice(value, marker, marker + item[0].length - (rest ? 0 : 1), '');
  }

  const next = item[3]
    ? `${Number.parseInt(item[3], 10) + 1}${item[4]} `
    : `${item[1]}${item[2] ? ' [ ]' : ''} `;

  return splice(value, start, end, `<br>${next}`);
}

/**
 * `Enter`, which is a different thing in every container it is pressed in.
 *
 * A blank line separates two blocks, and that is the answer only where the
 * caret is between blocks to begin with. Inside a list it is a new item with
 * the marker carried down; inside a quotation it is a new quoted line; inside a
 * code block it is a newline and nothing else, because everything in there is
 * the characters it is. In a table cell it is a line break inside the cell.
 */
function breakAt(
  root: HTMLElement,
  value: string,
  start: number,
  end: number,
  node: Node,
  options: MarkdownOptions
): MawyEdit | null {
  const block = blockAt(root, node);
  const tag = block?.tagName;

  // A directive's label is on the line the directive opens with, and a line
  // ending in it would end that line and the label with it.
  if (block?.matches(LABEL)) {
    return null;
  }

  // A line break, the one way a cell holds a second line. A row of a table is
  // one line of the file, so the line ending `Enter` writes everywhere else
  // would end the row; `<br>` is what every GitHub table writes instead, and
  // the renderer reads one in a cell as the break it is. `Mod`+`Enter` is the
  // row under this one, and `Tab` the next cell.
  if (tag === 'TD' || tag === 'TH') {
    return cellBreak(value, start, end);
  }

  // Everything in a code block is the characters it is, so `Enter` is a line
  // ending and never a way out: a block is left by `ArrowDown` past its last
  // line, which opens a paragraph under it where the block ends the document.
  // See `opened` in `MawyEditorDocument`. Leaving on a second `Enter` was the
  // list's rule read across — an empty last line given up the way an empty item
  // gives up its marker — and a code block is where that rule does not hold:
  // two blank lines in the middle of one are two blank lines somebody typed.
  if (tag === 'PRE') {
    const code = start === end ? fencedAt(value, start) : null;

    // Three backticks open the block with the caret already on its first line,
    // and the `Enter` a hand presses after them out of habit has nothing to do.
    // Written, it put a blank line in front of the code being typed.
    return code && code.content.start === code.content.end
      ? { value, caret: start }
      : splice(value, start, end, '\n');
  }

  // What is selected goes first, and the press is then a press at the place it
  // left. A picture selected is the exception: it is one thing, and pressing a
  // picture and then `Enter` means a line under it rather than losing it.
  const taken =
    start === end
      ? null
      : PICTURE.test(value.slice(start, end))
        ? { value, caret: end }
        : deleted(value, start, end);
  const cut = cutAt(taken?.value ?? value, taken?.caret ?? start, options);
  const edit = brokenAt(root, cut.value, cut.at, node, options);

  // In front of the markers opened again after the break, on the words they
  // open, so what is typed next is in the formatting those words are in.
  return { ...edit, caret: edit.caret + cut.opening };
}

/** What a fence's language can be written as. */
const LANGUAGE = /^[a-zA-Z][\w+#.-]*$/;

/**
 * `Enter` after a word typed straight behind the three backticks that opened a
 * fence, which moves the word onto the fence as the block's language.
 *
 * Three backticks open the block at once, with the caret inside it, because a
 * fence left open turns everything under it into code. So the `js` of a hand
 * typing a fence the way it is written in a file went in as the first line of
 * the code. `Enter` is what says the word was on the fence's line all along.
 *
 * `start` is where the block's words start, written down by the keystroke that
 * opened it and let go of by anything but more of the word. `Enter` first and
 * the word is code, and so is one typed into a block the toolbar made, which is
 * why this is not asked of every block with one word in it. `null` where there
 * is one line of something else, or the caret has moved.
 */
export function namedFence(value: string, start: number, at: number): MawyEdit | null {
  const code = fencedAt(value, at);

  if (!code || code.content.start !== start || code.content.end !== at) {
    return null;
  }

  const name = value.slice(start, at);
  const head = value.indexOf('\n', code.range.start);

  return LANGUAGE.test(name)
    ? { value: value.slice(0, head) + name + value.slice(head, start) + value.slice(at), caret: at }
    : null;
}

/**
 * The hard break a caret is under where nothing has been written after it yet,
 * or `null`.
 *
 * A break at the end of a block is no break to CommonMark, so `Shift`+`Enter`
 * after the last words of a paragraph wrote two spaces and a line ending and
 * drew nothing, and the caret stayed up on the line it was on. What opens the
 * line it was left on is whatever the containers around it write on every line
 * of themselves. See `hardBreak`.
 *
 * A backslash there is no break either, and is drawn as the character it is:
 * the second press in a row writes one on a line of its own, which drew a `\`
 * where the key had asked for an empty line. The range starts at the backslash,
 * so that what is drawn in its place is the break. See `withBreak`.
 */
export function trailingBreak(value: string, at: number): MdRange | null {
  const line = startOfLine(value, at);
  const stop = value.indexOf('\n', at);

  if (
    line === 0 ||
    !/^[ \t>]*$/.test(value.slice(line, at)) ||
    value.slice(at, stop === -1 ? value.length : stop).trim()
  ) {
    return null;
  }

  // A backslash the line above ends with, which is the break `hardBreak` writes
  // on a line with nothing else on it. Not one escaped by a backslash before it,
  // which is a backslash and nothing more.
  if (value[line - 2] === '\\' && value[line - 3] !== '\\') {
    return { start: line - 2, end: at };
  }

  let from = line - 1;

  while (value[from - 1] === ' ') {
    from -= 1;
  }

  return line - 1 - from >= 2 && from > 0 && value[from - 1] !== '\n'
    ? { start: from, end: at }
    : null;
}

/** A picture and nothing else, as it is written. */
const PICTURE = /^!\[[^\]]*\]\([^\n]*\)$/;

/**
 * The words either side of a place, made ready for `Enter` to come between them.
 *
 * The caret is at one place on the page and the document is written in markers
 * that have to pair up, and a line ending does not leave a pair alone:
 *
 * - At the outer edge of a run of formatting or a link the place is on the far
 *   side of its markers, which is where a press there means. It was on the near
 *   side, so `Enter` after a bold word left `**word` above and `**` drawn as
 *   characters below.
 * - Inside one the run is closed in front of the break and opened again after
 *   it, and a link keeps its address on both halves.
 * - The spaces either side go, because a line draws neither. A space left on
 *   the new line was not a paragraph's first character but a line the caret
 *   could not be on, so the press drew an empty paragraph as well as the break,
 *   which read as `Enter` going off twice.
 * - Where the paragraph goes on, on the next line of the file, that line ending
 *   is the one the break writes over. The press ends a line; it does not add
 *   one to the two the next paragraph is already written below.
 * - In front of a heading's words the heading goes down whole. The press has
 *   nothing to end, and `#` with nothing after it is not a heading.
 */
function cutAt(
  value: string,
  at: number,
  options: MarkdownOptions
): { value: string; at: number; opening: number } {
  // On the line a hard break started, with nothing on it. The break is what the
  // press replaces.
  const held = trailingBreak(value, at);

  if (held) {
    return {
      value: value.slice(0, held.start) + value.slice(held.end),
      at: held.start,
      opening: 0
    };
  }

  const document = documentOf(value, options);
  let head = at;
  let closing = '';
  let opening = '';

  for (const { node, words } of runsCut(value, document, at)) {
    if (!closing && head >= words.end) {
      head = node.range.end;
    } else if (!closing && head <= words.start) {
      head = node.range.start;
    } else {
      closing += value.slice(words.end, node.range.end);
      opening = value.slice(node.range.start, words.start) + opening;
    }
  }

  const start = startOfLine(value, head);
  const before = value.slice(start, head);
  const opens = OPENING.test(before);

  if (opens && /^ {0,3}#/.test(before) && value[head] !== undefined && value[head] !== '\n') {
    return { value, at: start, opening: 0 };
  }

  let from = head;
  let to = head;

  while (!opens && from > start && isBlank(value[from - 1])) {
    from -= 1;
  }

  while (isBlank(value[to])) {
    to += 1;
  }

  const block = document.root.children.find(
    (each) => each.type === 'paragraph' && each.range.start <= at && at <= each.range.end
  );

  if (block && value[to] === '\n' && to + 1 < block.range.end) {
    to += 1;

    while (isBlank(value[to])) {
      to += 1;
    }
  } else if (block && value[from - 1] === '\n' && from - 1 > block.range.start) {
    from -= 1;

    while (isBlank(value[from - 1])) {
      from -= 1;
    }
  }

  return {
    value: value.slice(0, from) + closing + opening + value.slice(to),
    at: from + closing.length,
    opening: opening.length
  };
}

/** The runs of formatting and the links a place is inside, innermost first, with their words. */
function runsCut(
  value: string,
  document: ReturnType<typeof documentOf>,
  at: number
): { node: MdNode; words: MdRange }[] {
  if (!/[*_~`[]/.test(value)) {
    return [];
  }

  const blocks = [...document.root.children, ...document.footnotes];

  return markedAt(blocks, at, [])
    .reverse()
    .flatMap((node) => {
      const words = wordsOf(value, node);

      return words ? [{ node, words }] : [];
    });
}

/**
 * The place a hard break goes for a caret at the outer edge of a run: on the far
 * side of the run's markers, for the reason `cutAt` gives. A break among the
 * run's words is one the run can hold, so it stays where the caret is.
 */
function pastRun(value: string, at: number, options: MarkdownOptions): number {
  let head = at;

  for (const { node, words } of runsCut(value, documentOf(value, options), at)) {
    if (head < words.end) {
      break;
    }

    head = node.range.end;
  }

  return head;
}

/** `Enter` at one place, once `cutAt` has made the place ready. See `breakAt`. */
function brokenAt(
  root: HTMLElement,
  value: string,
  at: number,
  node: Node,
  options: MarkdownOptions
): MawyEdit {
  const outward = movedOut(value, at, options);

  if (outward) {
    return outward;
  }

  const item = continueList({ value, start: at, end: at }, options.definitionLists ?? true);

  if (item) {
    return settle(
      {
        value: item.value,
        caret: item.start,
        // A marker given up leaves the caret where nothing is drawn any more,
        // which is the whole point of giving it up.
        betweenBlocks: item.value.length < value.length
      },
      options
    );
  }

  const quoted = continueQuote(value, at);

  if (quoted) {
    return settle(quoted, options);
  }

  // After the two containers written with a marker on every line, because a
  // list or a quotation inside a note is that list's or that quotation's line
  // first, and the note's only where neither answered.
  const note = continueNote(value, at, options);

  if (note) {
    return settle(note, options);
  }

  const opened = openedAt(root, node, value, at, options);

  return settle(
    { ...splice(opened.value, opened.at, opened.at, '\n\n'), betweenBlocks: true },
    options
  );
}

/**
 * An edit to a line under a list, with the list above kept the shape it had.
 *
 * `keptList` in `commands.ts` is the rule, and both packages follow it; this is
 * the drawn surface asking, in the shape its edits are written in.
 */
export function listKept(
  was: string,
  at: number,
  edit: MawyEdit,
  options: MarkdownOptions
): MawyEdit {
  const next = keptList(was, at, edit, options.definitionLists ?? true);

  return partedBelow(was, at, next ? next : edit, options);
}

/**
 * Words written on the blank line between two items of a list, parted from the
 * item under them as well as from the one above.
 *
 * The paragraph drawn on that line is drawn as the document the first letter
 * will make, `- one`, the words, `- two` (see `withRoom`), and the blank line
 * above the words is already written. Under them there was none, which is the
 * same document for a bullet, since a bullet may interrupt a paragraph, and
 * another one for a number other than one, which may not: `3. three` straight
 * under the words was read as more of their paragraph, and the rest of the list
 * was drawn as words at the end of it. Only where the parser would not read the
 * line below as the item it was, so a bullet list is written as it was before.
 */
function partedBelow(was: string, at: number, edit: MawyEdit, options: MarkdownOptions): MawyEdit {
  const { value, caret } = edit;
  const stop = value.indexOf('\n', caret);

  if (
    stop === -1 ||
    !value.slice(startOfLine(value, caret), stop).trim() ||
    !betweenItems(was, at, options)
  ) {
    return edit;
  }

  const next = value.indexOf('\n', stop + 1);
  const below = value.slice(stop + 1, next === -1 ? value.length : next);

  if (!ITEM_OPENS.test(below)) {
    return edit;
  }

  const marker = stop + 1 + (below.length - below.trimStart().length);
  const item = itemAt(documentOf(value, options).root.children, marker);

  return item?.range.start === marker
    ? edit
    : { ...edit, value: `${value.slice(0, stop)}\n${value.slice(stop)}` };
}

/** The line a place in a document is on, without its line ending. */
function lineAround(value: string, at: number): string {
  const start = at > 0 ? value.lastIndexOf('\n', at - 1) + 1 : 0;
  const stop = value.indexOf('\n', at);

  return value.slice(start, stop === -1 ? value.length : stop);
}

/** A list item's marker with nothing written after it yet. */
const EMPTY_ITEM = /^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]+\[[ xX]\])?[ \t]*$/;

/** The innermost list item a place is inside. */
function itemAt(nodes: readonly MdNode[], at: number): MdNode | null {
  for (const node of nodes) {
    if (at < node.range.start || at > node.range.end) {
      continue;
    }

    const inside = 'children' in node ? itemAt(node.children as MdNode[], at) : null;

    if (inside) {
      return inside;
    }

    if (node.type === 'listItem') {
      return node;
    }
  }

  return null;
}

/**
 * Whether `Tab` on a list item has to wait for the item's first words before it
 * is written, given what it would write.
 *
 * An item with nothing in it cannot begin a list inside the item above it.
 * CommonMark does not let an empty item interrupt a paragraph, so the line the
 * item was moved in to is read as the end of that paragraph instead: `- one`
 * over `  - ` is `one` underlined, which is a heading, and `1. one` over
 * `   1. ` is `one 1.`. On the drawn document that was a heading or a stray
 * number appearing in the item above, with the caret nowhere to be seen.
 *
 * So on the drawn document the item is held a level in until something is
 * written in it, the way formatting is held for what is typed next, and drawn
 * where it is held; the first letter writes the item where it was moved to and
 * the letter in it, which the parser reads as the item it looks like. Only
 * where the parser would not read it: an empty item that joins a list already
 * inside the item above is an item as it is, and is written straight away.
 */
export function nestingWaits(
  state: { value: string; start: number; end: number },
  next: { value: string; start: number },
  options: MarkdownOptions
): boolean {
  const lineStart = state.start > 0 ? state.value.lastIndexOf('\n', state.start - 1) + 1 : 0;
  const line = lineAround(state.value, state.start);

  if (
    state.start !== state.end ||
    next.value === state.value ||
    !EMPTY_ITEM.test(line) ||
    state.start !== lineStart + line.length
  ) {
    return false;
  }

  const moved = next.start > 0 ? next.value.lastIndexOf('\n', next.start - 1) + 1 : 0;
  const item = itemAt(documentOf(next.value, options).root.children, next.start);

  return !item || item.range.start < moved;
}

/**
 * `Enter` on an item with nothing in it inside another item: the item a level
 * out rather than given up, or `null` where it is not one of those.
 *
 * Giving an item up takes the caret out of the list altogether, which from
 * three levels in is three levels at once; every editor with nested lists
 * steps out one level at a time instead, so a list is left the way it was
 * written into. At the outermost level there is nowhere further out, and the
 * marker is given up as it was. Only where what the item is moved out to is an
 * item the parser reads, and only for an item indented by spaces, which is the
 * only kind `Tab` writes.
 */
function movedOut(value: string, at: number, options: MarkdownOptions): MawyEdit | null {
  const lineStart = at > 0 ? value.lastIndexOf('\n', at - 1) + 1 : 0;
  const line = lineAround(value, at);

  if (!/^ +\S/.test(line) || !EMPTY_ITEM.test(line) || at !== lineStart + line.length) {
    return null;
  }

  return stepOut(value, at, options);
}

/**
 * The document with the empty item the caret is in moved a level in, where
 * that is what is being held for it, and the caret after its marker there; or
 * `null`. See `nestingWaits`.
 */
function movedIn(
  value: string,
  place: { start: number; end: number },
  nested: number | null
): { value: string; start: number } | null {
  if (nested === null || place.start !== place.end || place.start !== nested) {
    return null;
  }

  const next = indent({ value, start: place.start, end: place.end }, false);

  return next.value === value ? null : next;
}

/** The formatting that is written around the words it covers, by command. */
const WRAPS: Partial<Record<MawyCommand, MdNode['type']>> = {
  bold: 'strong',
  italic: 'emphasis',
  strikethrough: 'delete',
  code: 'inlineCode'
};

/** Whether a command is one of those, and so one a caret can hold until it types. */
export function wraps(command: MawyCommand): boolean {
  return command in WRAPS;
}

/**
 * The inlines whose markers are written in the document rather than drawn in
 * it, which are the ones a selection can cut through without anybody seeing
 * where.
 *
 * A `text` is its own characters and a `break` has nothing between two ends, so
 * neither is here. Every other inline is a pair of markers around some words:
 * the `[` and `](url)` of a link, a code span's backticks, the asterisks of a
 * bold run.
 */
const MARKED: ReadonlySet<MdNode['type']> = new Set<MdNode['type']>([
  'emphasis',
  'strong',
  'delete',
  'inlineCode',
  'link',
  'image',
  'footnoteReference',
  'textDirective'
]);

/**
 * The selection a wrap command is run over on the drawn document, widened out
 * of any inline whose markers it would cut through.
 *
 * The drawn document shows a link as its words and writes it as
 * `[words](address)`, so a selection that starts among those words and ends
 * after the link starts, in the document, between the `[` and the `]`. Wrapping
 * that put the opening marker inside the brackets and the closing one past the
 * address — `one [**link](https://example.org) two**` — which is neither a link
 * nor bold. A code span, a bold run and every other inline with markers of its
 * own broke the same way, because every one of them is drawn shorter than it is
 * written.
 *
 * So an end that sits between an inline's markers while the other end is
 * outside that inline is moved out to the inline's own edge: bolding a link and
 * the words after it bolds the whole link. An end inside an inline the other end
 * is inside too is left where it is, since `[**link**](url)` is a bold word in a
 * link's words and exactly what was asked for.
 *
 * Only the drawn document asks. On the source the markers are characters a
 * writer can see and put a selection through on purpose.
 */
export function wrapRange(
  value: string,
  start: number,
  end: number,
  options: MarkdownOptions = {}
): { start: number; end: number } {
  if (start === end) {
    return { start, end };
  }

  const document = documentOf(value, options);
  const blocks = [...document.root.children, ...document.footnotes];
  const opens = markedAt(blocks, start, []).filter((node) => end > node.range.end);
  const closes = markedAt(blocks, end, []).filter((node) => start < node.range.start);

  return {
    start: Math.min(start, ...opens.map((node) => node.range.start)),
    end: Math.max(end, ...closes.map((node) => node.range.end))
  };
}

/**
 * Every marked inline a place sits strictly between the markers of, outermost
 * first.
 *
 * Strictly, because an end at an inline's own edge is already outside it and
 * has nothing to be moved out of. Blocks are walked through rather than
 * collected: a paragraph's range is not a pair of markers and a wrap widened to
 * one would be a wrap around the paragraph.
 */
function markedAt(nodes: readonly MdNode[], at: number, found: MdNode[]): MdNode[] {
  for (const node of nodes) {
    if (at <= node.range.start || at >= node.range.end) {
      continue;
    }

    if (MARKED.has(node.type)) {
      found.push(node);
    }

    if ('children' in node) {
      markedAt(node.children as MdNode[], at, found);
    }
  }

  return found;
}

/**
 * The runs of formatting a place is inside, each with where its words start
 * and end — after its opening marker and before its closing one.
 *
 * Inside is between those two, inclusive: a caret at the end of a bold word is
 * in it, because what is typed there is bold. After the closing marker it is
 * not, which is where `ArrowRight` takes a caret. See `MawyEditorDocument`.
 */
function runsAt(value: string, offset: number): MawyRun[] {
  return runsAround(value, offset).filter((run) => run.start <= offset && offset <= run.end);
}

/** A run of formatting, as `runsAt` answers with it. */
interface MawyRun {
  command: MawyCommand;
  range: MdRange;
  start: number;
  end: number;
  marker: string;
}

/** The runs of formatting whose markers reach a place, whether or not it is among their words. */
function runsAround(value: string, offset: number): MawyRun[] {
  const out: MawyRun[] = [];
  const document = documentOf(value);

  const walk = (nodes: readonly MdNode[]) => {
    for (const node of nodes) {
      if (offset < node.range.start || offset > node.range.end || node.type === 'code') {
        continue;
      }

      const command = (Object.keys(WRAPS) as MawyCommand[]).find(
        (each) => WRAPS[each] === node.type
      );

      if (command) {
        const character = value[node.range.start];
        let width = 0;

        while (
          width < node.range.end - node.range.start &&
          value[node.range.start + width] === character &&
          (command !== 'bold' || width < 2) &&
          (command !== 'italic' || width < 1)
        ) {
          width += 1;
        }

        const start = node.range.start + width;

        out.push({
          command,
          range: node.range,
          start,
          end: node.range.end - width,
          marker: value.slice(node.range.start, start)
        });
      }

      if ('children' in node) {
        walk(node.children as MdNode[]);
      }
    }
  };

  walk([...document.root.children, ...document.footnotes]);

  return out;
}

/** The formatting commands already in force at a place. See `runsAt`. */
export function marksAt(value: string, offset: number): Set<MawyCommand> {
  return new Set(/[*_~`]/.test(value) ? runsAt(value, offset).map((run) => run.command) : []);
}

/**
 * Words typed where a caret was told to hold some formatting, with that
 * formatting written around them.
 *
 * A formatting button pressed with nothing selected used to write its markers
 * with the caret between them, which is a source editor's answer and the wrong
 * one on a drawn document: `****` on a line of its own is a divider, `~~~~` is
 * a code fence, and on any other line the four characters sat there drawn as
 * themselves until something was typed. So on the drawn document the caret
 * holds the command instead, and the markers are written with the first thing
 * typed — `**x**`, with the caret after the `x`, so what is typed next is bold
 * as well because it is inside the bold run.
 *
 * A command already in force where the caret is turns off the same way. At
 * the end of the run the words go after its closing marker; at the start,
 * before its opening one; in the middle the run is closed in front of them and
 * opened again after, which is the same `**x**` read the other way round. A
 * button pressed in the middle of a run takes the run off rather than holding
 * it (see `formattedRun`), so a press no longer holds anything there; the
 * middle is still answered, for a hold that arrives there some other way.
 *
 * Italic is written with `*` where a letter is either side, since `_` inside a
 * word is not emphasis to CommonMark. `null` where nothing is held.
 */
export function heldText(
  value: string,
  at: number,
  text: string,
  held: readonly MawyCommand[]
): MawyEdit | null {
  const commands = held.filter(wraps);

  if (!commands.length || !text) {
    return null;
  }

  const runs = runsAt(value, at);

  // A space with no words yet to go around. Written with markers it is
  // `** **`, which is neither bold nor anything else, so it goes in as itself
  // and the caret goes on holding what it was holding.
  if (!text.trim() && !runs.some((run) => commands.includes(run.command))) {
    return { ...splice(value, at, at, text), holds: commands };
  }

  const joined = joinedRun(value, at, text, commands);

  if (joined) {
    return joined;
  }

  let point = at;
  let before = '';
  let after = '';

  // What is being turned off first, innermost first, so a run the caret is
  // leaving by its edge moves the point before anything is wrapped around it.
  for (const run of [...runs].reverse()) {
    if (!commands.includes(run.command)) {
      continue;
    }

    if (!before && point === run.end) {
      point = run.range.end;
    } else if (!before && point === run.start) {
      point = run.range.start;
    } else {
      before += run.marker;
      after = run.marker + after;
    }
  }

  for (const command of commands) {
    if (runs.some((run) => run.command === command)) {
      continue;
    }

    const word = /\w/.test(value[point - 1] ?? '') || /\w/.test(value[point] ?? '');
    const marker =
      command === 'bold'
        ? '**'
        : command === 'strikethrough'
          ? '~~'
          : command === 'code'
            ? '`'
            : word
              ? '*'
              : '_';

    before += marker;
    after = marker + after;
  }

  return {
    value: value.slice(0, point) + before + text + after + value.slice(point),
    caret: point + before.length + text.length
  };
}

/**
 * A backtick typed against a code span, which goes on with the span rather than
 * being written.
 *
 * Two code spans cannot be written side by side. A run of backticks closes a
 * span only where it is as long as the one that opened it, so `` `a``b` `` is
 * one span with two backticks in the middle of it, to CommonMark and to GitHub.
 * A backtick typed straight after a span was a character that undid it, since
 * `` `a`` `` is no span at all, and the next span typed made the two one, with
 * both backticks drawn inside it. An editor that draws its formatting treats
 * code as something the words carry, and two runs of it side by side are one
 * run; so straight after a span the backtick puts the caret back at the end of
 * its words, where what is typed next is code, and there the backtick that
 * would close it steps over the backticks that already do. A space typed first
 * keeps two spans two, as it does in the file.
 */
function codeEdge(value: string, at: number, text: string): MawyEdit | null {
  if (text !== '`') {
    return null;
  }

  const code = runsAround(value, at).find((run) => run.command === 'code');

  if (!code) {
    return null;
  }

  return at === code.range.end
    ? { value, caret: code.end }
    : at === code.end
      ? { value, caret: code.range.end }
      : null;
}

/** The formatting a space at the end of its words cannot stay inside. See `spaceOut`. */
const FLANKED: ReadonlySet<MawyCommand> = new Set<MawyCommand>(['bold', 'italic', 'strikethrough']);

/**
 * A space typed at the end of a bold run's words, written after the run.
 *
 * `**word **` is not bold: a closing marker has to come straight after a
 * character that is not a space. So between the space and the next letter the
 * run came undone and was drawn as its markers, and the next letter put it back,
 * which flashed `**` on the page at every word. Written after the closing marker
 * the run stays what it is, and the caret holds the formatting so that the next
 * letter goes on inside the run. See `joinedRun`.
 */
function spaceOut(value: string, at: number): MawyEdit | null {
  if (!/[*_~]/.test(value)) {
    return null;
  }

  const runs = runsAt(value, at).filter((run) => run.end === at && FLANKED.has(run.command));

  if (!runs.length) {
    return null;
  }

  const point = Math.max(...runs.map((run) => run.range.end));

  return { ...splice(value, point, point, ' '), holds: runs.map((run) => run.command) };
}

/**
 * Words typed after the space `spaceOut` wrote, written inside the run the space
 * came out of so that it is one run rather than two side by side. `null` where
 * the caret is not after that space, or holds something the run is not.
 */
function joinedRun(
  value: string,
  at: number,
  text: string,
  commands: readonly MawyCommand[]
): MawyEdit | null {
  let point = at;

  while (value[point - 1] === ' ') {
    point -= 1;
  }

  const ending =
    point < at ? runsAround(value, point).filter((run) => run.range.end === point) : [];

  if (!ending.length || !commands.every((each) => ending.some((run) => run.command === each))) {
    return null;
  }

  const words = Math.max(...ending.map((run) => run.end));
  const written = value.slice(point, at) + text;

  return {
    value: value.slice(0, words) + written + value.slice(words, point) + value.slice(at),
    caret: words + written.length
  };
}

/**
 * Where a place on the page is in the document, preferring the caret's own
 * answer over the page's wherever it has one. See `MawyAim`.
 */
export function documentAt(
  root: HTMLElement,
  node: Node,
  offset: number,
  value: string,
  aim: MawyAim | null
): number | null {
  return aim && aim.value === value && aim.node === node && aim.offset === offset
    ? aim.at
    : sourceAt(root, node, offset, value);
}

/**
 * The run an input event had decided to change, in the document's own offsets.
 *
 * `getTargetRanges` is the browser saying what it was about to do before it was
 * told no, and it is the only honest answer for a deletion that is not one
 * character: what a word is, and where a line ends on a screen, are the
 * platform's questions rather than this library's. Writing those rules again
 * here would be writing them differently from the keyboard the reader is
 * actually using.
 *
 * `null` where the browser offered nothing, which is a deletion that does not
 * happen rather than one that guesses.
 */
function targetOf(
  event: InputEvent,
  root: HTMLElement,
  value: string,
  aim: MawyAim | null
): { start: number; end: number } | null {
  const [range] = event.getTargetRanges();

  if (!range || !root.contains(range.startContainer) || !root.contains(range.endContainer)) {
    return null;
  }

  const head = documentAt(root, range.startContainer, range.startOffset, value, aim);
  const tail = documentAt(root, range.endContainer, range.endOffset, value, aim);

  if (head === null || tail === null) {
    return null;
  }

  return { start: Math.min(head, tail), end: Math.max(head, tail) };
}

/** Whether nothing at all is drawn between the start of a block and a place in it. */
function atStartOf(block: HTMLElement, node: Node, offset: number): boolean {
  const range = block.ownerDocument.createRange();

  range.selectNodeContents(block);
  range.setEnd(node, offset);

  return !range.toString() && !range.cloneContents().querySelector('img, br, hr');
}

/** Whether nothing at all is drawn between a place in a block and the end of it. */
function atEndOf(block: HTMLElement, node: Node, offset: number): boolean {
  const range = block.ownerDocument.createRange();

  range.selectNodeContents(block);
  range.setStart(node, offset);

  return !range.toString() && !range.cloneContents().querySelector('img, br, hr');
}

/**
 * A selection that reaches the very start of a later block and stops, which is
 * what a triple press leaves in Chromium and WebKit, and `Shift` with an arrow.
 *
 * On the page nothing of that block is selected. In the document its end is past
 * the block's markers, so what was read as the selection took them: deleting the
 * paragraph over a heading left the heading's words as a paragraph, typing over
 * it joined the two, and bold went round both with a blank line inside.
 *
 * `last` is where the words selected end. `from` and `to` are the run a deletion
 * takes, which is the blank line as well, the whole of the first block where the
 * selection starts at its start, and none of the markers of the block below.
 */
export function reachedBlock(
  root: HTMLElement,
  range: AbstractRange,
  value: string
): { last: number; from: number; to: number } | null {
  const first = blockAt(root, range.startContainer);
  const block = blockAt(root, range.endContainer);

  if (
    !first ||
    !block ||
    first === block ||
    first.matches(CLOSED) ||
    block.matches(CLOSED) ||
    !atStartOf(block, range.endContainer, range.endOffset)
  ) {
    return null;
  }

  const below = rangeOf(block);
  const start = sourceAt(root, range.startContainer, range.startOffset, value);
  const top = topOf(root, block);
  const above = top && top !== topOf(root, first) ? topRange(top.previousElementSibling) : null;
  const back = above ? null : before(root, range.endContainer, range.endOffset);
  const last = above?.end ?? (back && sourceAt(root, back.node, back.end, value));

  if (!below || start === null || last === null || last === undefined || last < start) {
    return null;
  }

  const whole = atStartOf(first, range.startContainer, range.startOffset);
  const opens = whole ? (rangeOf(first)?.start ?? start) : start;
  const line = startOfLine(value, opens);

  return {
    last,
    // What a quotation writes in front of its paragraph is that block's too.
    from: whole && OPENING.test(value.slice(line, opens)) ? line : opens,
    to: below.start
  };
}

/** Where the caret is, in the document and on the page, or `null` for nowhere. */
function placeOf(
  root: HTMLElement,
  value: string,
  aim: MawyAim | null
): {
  start: number;
  end: number;
  node: Node;
  offset: number;
  reached?: { from: number; to: number };
} | null {
  const selection = root.ownerDocument.getSelection();

  if (!selection?.rangeCount) {
    return null;
  }

  const range = selection.getRangeAt(0);

  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) {
    return null;
  }

  if (range.collapsed) {
    const at = blockAt(root, range.startContainer)
      ? documentAt(root, range.startContainer, range.startOffset, value, aim)
      : null;

    return at === null
      ? null
      : { start: at, end: at, node: range.startContainer, offset: range.startOffset };
  }

  // Everything the document draws, from before its first character to after its
  // last, is the whole document: the heading's `#` in front of the first word
  // and the fence after the last line as well, which the drawn characters on
  // their own would have left behind. `Mod`+`A` selects this, and it ends
  // wherever the browser likes — on the document itself, or in the last note's
  // way back, which is in no block at all — so it is asked about by what is on
  // either side of it rather than by where it ends.
  if (
    !textBeside(root, range.startContainer, range.startOffset, true) &&
    !textBeside(root, range.endContainer, range.endOffset, false)
  ) {
    const first = textBeside(root, range.startContainer, range.startOffset, false);

    if (first) {
      return { start: 0, end: value.length, node: first, offset: 0 };
    }

    // No words anywhere, which is a document of pictures: one selected there
    // was no selection at all, so nothing could be done to it from the keyboard.
    if (!blockAt(root, range.startContainer) || !blockAt(root, range.endContainer)) {
      return { start: 0, end: value.length, node: range.startContainer, offset: 0 };
    }
  }

  // An end that is in no block is moved in, to the nearest run of text that is,
  // so a selection dragged out past a note or onto the document's own edge
  // still deletes what it covers.
  const head = endOf(root, range.startContainer, range.startOffset, value, aim, false);
  const tail = endOf(root, range.endContainer, range.endOffset, value, aim, true);

  if (!head || !tail) {
    return null;
  }

  const reached = reachedBlock(root, range, value);

  return {
    start: Math.min(head.at, tail.at),
    end: reached?.last ?? Math.max(head.at, tail.at),
    node: head.node,
    offset: head.offset,
    reached: reached ?? undefined
  };
}

/** Whether a selection covers more than one cell of one table. */
function cellsSelected(value: string, start: number, end: number): boolean {
  const span = value.includes('|') ? tableSpanAt(value, start, end) : null;

  return Boolean(span && span.rows * span.columns > 1 && tableSpanAt(value, end, end));
}

/**
 * What an input does to cells selected on the drawn document.
 *
 * A deletion of any kind, a cut among them, empties the cells and leaves the
 * table its shape: the characters between two cells are pipes and line endings,
 * and taking those out was a table cut in half. Words typed over the cells
 * empty them and are written into the first, the way a cell is typed into with
 * nothing in it. Anything else, a drop or a line break, is refused.
 */
function inCells(event: InputEvent, value: string, start: number, end: number): MawyEdit | null {
  const cleared = runTableCommand('clearCells', { value, start, end });

  if (!cleared) {
    return null;
  }

  if (event.inputType.startsWith('delete') && event.inputType !== 'deleteByDrag') {
    return { value: cleared.value, caret: cleared.start };
  }

  const text =
    (event.inputType === 'insertText' || event.inputType === 'insertReplacementText') && event.data
      ? event.data
      : null;

  return text ? intoClearedCell(cleared.value, cleared.start, text) : null;
}

/**
 * Words written into a cell with nothing in it, between its spaces rather than
 * after them. `|  |` is where the parser says an empty cell's caret is, and a
 * letter typed there as it stands would be `|  a|`.
 */
function intoClearedCell(value: string, caret: number, text: string): MawyEdit {
  let from = caret;

  while (from > 0 && (value[from - 1] === ' ' || value[from - 1] === '\t')) {
    from -= 1;
  }

  return {
    value: `${value.slice(0, from)} ${text} ${value.slice(caret)}`,
    caret: from + 1 + text.length
  };
}

/**
 * The kind of clipboard data that holds cells copied off the drawn document: a
 * JSON array of rows, each an array of what is written in each cell.
 *
 * What the browser puts on the clipboard for cells selected on a page is the
 * table they are in, drawn, and pasting that back read it as Markdown: a whole
 * table, pipes and delimiter row, written as the words of the one cell the caret
 * was in. The cells themselves, written as they are written, are what a paste
 * into a table wants, the way a range of cells is pasted in a spreadsheet. See
 * `copiedCells` and `cellsPasted`.
 */
export const MAWY_CELLS = 'application/x-mawy-cells';

/** The table a place in the document is inside, if it is inside one. */
function tableIn(nodes: readonly MdNode[], at: number): MdTable | null {
  for (const node of nodes) {
    if (at < node.range.start || at > node.range.end) {
      continue;
    }

    if (node.type === 'table') {
      return node;
    }

    const inside = 'children' in node ? tableIn(node.children as MdNode[], at) : null;

    if (inside) {
      return inside;
    }
  }

  return null;
}

/** The table a place is inside, read with the parser. */
function tableAround(value: string, at: number, options: MarkdownOptions): MdTable | null {
  const { root, footnotes } = documentOf(value, options);

  return tableIn([...root.children, ...footnotes], at);
}

/**
 * The row a line of a table is, counted the way `tableSpanAt` counts lines: the
 * header is line `0`, the delimiter row line `1`, and the body from line `2`.
 */
const rowOn = (table: MdTable, line: number): MdTableRow | undefined =>
  table.children[line === 0 ? 0 : line - 1];

/** The lines of a table a run of rows is written on, from `line`, skipping the delimiter row. */
function linesFrom(line: number, count: number): number[] {
  return Array.from({ length: count }, (_, index) =>
    line === 0 ? (index === 0 ? 0 : index + 1) : line + index
  );
}

/** Whether a row's last character is a pipe that closes it rather than an escaped one. */
const closedRow = (text: string) => /(?:^|[^\\])\|$/.test(text);

/**
 * The cells selected on the drawn document, ready for the clipboard: what each is
 * written with, for a paste back into a table; the words each draws, a tab
 * between cells and a line between rows, for a field that takes plain text; and
 * a table of what each draws, for anywhere that reads markup, which is how a
 * spreadsheet takes a range. `null` where the selection is not more than one
 * cell of one table, which the browser copies as it always has.
 */
export function copiedCells(
  root: HTMLElement,
  value: string,
  aim: MawyAim | null,
  options: MarkdownOptions
): { start: number; end: number; cells: string[][]; text: string; html: string } | null {
  const selection = root.ownerDocument.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;

  if (!range || range.collapsed || !value.includes('|')) {
    return null;
  }

  const one = documentAt(root, range.startContainer, range.startOffset, value, aim);
  const other = documentAt(root, range.endContainer, range.endOffset, value, aim);

  if (one === null || other === null) {
    return null;
  }

  const start = Math.min(one, other);
  const end = Math.max(one, other);
  const span = cellsSelected(value, start, end) ? tableSpanAt(value, start, end) : null;
  const table = span ? tableAround(value, start, options) : null;

  if (!span || !table) {
    return null;
  }

  const owner = root.ownerDocument;
  const drawn = owner.createElement('table');
  const cells: string[][] = [];
  const text: string[] = [];

  for (let line = span.top; line <= span.bottom; line += 1) {
    const row = line === 1 ? undefined : rowOn(table, line);

    if (!row) {
      continue;
    }

    const shown = [...root.querySelectorAll('tr[data-mawy-range]')].find((each) => {
      const at = rangeOf(each);

      return at?.start === row.range.start && at.end === row.range.end;
    });
    const out = owner.createElement('tr');
    const written: string[] = [];
    const words: string[] = [];

    for (let column = span.left; column <= span.right; column += 1) {
      const cell = row.children[column];
      const element = shown?.children[column] as HTMLElement | undefined;
      const copy = owner.createElement(row.header ? 'th' : 'td');

      written.push(cell ? value.slice(cell.range.start, cell.range.end) : '');
      words.push((element?.innerText ?? '').replace(/\s+/g, ' ').trim());

      for (const child of element ? [...element.childNodes] : []) {
        copy.append(plainCopy(child.cloneNode(true)));
      }

      out.append(copy);
    }

    cells.push(written);
    text.push(words.join('\t'));
    drawn.append(out);
  }

  return { start, end, cells, text: text.join('\n'), html: drawn.outerHTML };
}

/** The attributes markup copied out of the drawn document keeps. */
const KEPT = new Set(['href', 'src', 'alt', 'title']);

/**
 * A drawn node with everything the editor put on it for its own sake taken off:
 * ranges, classes, the state of a control. What is left is what it says.
 */
function plainCopy(node: Node): Node {
  if (node.nodeType !== 1) {
    return node;
  }

  for (const element of [node as Element, ...(node as Element).querySelectorAll('*')]) {
    for (const name of element.getAttributeNames()) {
      if (!KEPT.has(name)) {
        element.removeAttribute(name);
      }
    }
  }

  return node;
}

/**
 * The cells a clipboard is carrying, as what is written in each, or `null` for
 * a clipboard with no cells on it.
 *
 * Cells this editor copied are taken as they were written. A table anywhere
 * else — a range out of a spreadsheet, rows off a web page — is read as
 * Markdown first, and is cells only where that is one table and nothing else.
 * What comes in through either is written onto one line of a row, so a line
 * ending is the `<br>` a cell writes one with and a pipe is escaped, as in any
 * other paste into a cell.
 */
export function cellsOnClipboard(
  clipboard: { getData(kind: string): string } | null,
  options: MarkdownOptions
): string[][] | null {
  const own = clipboard?.getData(MAWY_CELLS);
  const inCell = (text: unknown) =>
    typeof text === 'string'
      ? text
          .replace(/\r?\n/g, '<br>')
          .replace(/(?<!\\)\|/g, '\\|')
          .trim()
      : '';

  if (own) {
    try {
      const rows: unknown = JSON.parse(own);

      if (Array.isArray(rows) && rows.length && rows.every((row) => Array.isArray(row))) {
        return (rows as unknown[][]).map((row) => row.map(inCell));
      }
    } catch {
      // Not ours after all: read as anything else on the clipboard is.
    }
  }

  const html = clipboard?.getData('text/html') ?? '';

  if (!/<table[\s>]/i.test(html)) {
    return null;
  }

  const markdown = markdownFromHtml(html);
  const blocks = documentOf(markdown, options).root.children;
  const table = blocks.length === 1 && blocks[0].type === 'table' ? blocks[0] : null;

  return table
    ? table.children.map((row) =>
        row.children.map((cell) => markdown.slice(cell.range.start, cell.range.end))
      )
    : null;
}

/**
 * Cells written into a table from the cell a place is in, rightwards and down,
 * the way a range is pasted into a spreadsheet; or `null` where the place is not
 * in a table.
 *
 * What does not fit is made room for: rows under the last one and columns after
 * the last, as many as the cells need. The header is written into like any other
 * row, and the delimiter row is stepped over, since it holds no cell. Each cell
 * written is written over, and the rest of the table is left exactly as it was,
 * spaces and all. The caret ends at the end of the last cell written.
 */
export function cellsPasted(
  value: string,
  at: number,
  cells: readonly (readonly string[])[],
  options: MarkdownOptions
): MawyEdit | null {
  const span = tableSpanAt(value, at, at);
  let table = span ? tableAround(value, at, options) : null;
  const width = Math.max(0, ...cells.map((row) => row.length));

  if (!span || !table || !cells.length || !width) {
    return null;
  }

  const anchor = table.range.start;
  const lines = linesFrom(span.top, cells.length);
  let next = value;

  // Rows first, written straight under the last one with whatever holds the
  // table in front of each: a quotation's `>`, a list item's indentation.
  const missing = lines[lines.length - 1] - table.children.length;

  if (missing > 0) {
    const last = table.children[table.children.length - 1];
    const prefix = next.slice(startOfLine(next, last.range.start), last.range.start);
    const row = `\n${prefix}|${'  |'.repeat(table.align.length)}`;

    next = next.slice(0, last.range.end) + row.repeat(missing) + next.slice(last.range.end);
  }

  // Then columns, one at a time after the last, which `addColumnAfter` already
  // writes into every line of the table, the delimiter row included.
  for (let count = span.left + width - table.align.length; count > 0; count -= 1) {
    table = tableAround(next, anchor, options);

    const header = table?.children[0];
    const cell = header?.children[header.children.length - 1];
    const added = cell
      ? runTableCommand('addColumnAfter', {
          value: next,
          start: cell.range.start,
          end: cell.range.start
        })
      : null;

    if (!added) {
      return null;
    }

    next = added.value;
  }

  table = tableAround(next, anchor, options);

  if (!table) {
    return null;
  }

  // From the last row up, so that what is written into one row leaves every
  // row above it where the parse said it was.
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const row = rowOn(table, lines[index]);

    if (row) {
      next = rowWritten(next, row, span.left, cells[index], width);
    }
  }

  const written = tableAround(next, anchor, options);
  const last = written && rowOn(written, lines[lines.length - 1]);
  const cell = last?.children[Math.min(span.left + width - 1, last.children.length - 1)];

  return { value: next, caret: cell ? cell.range.end : at };
}

/**
 * One row of a table with cells from `left` on written over, `width` of them,
 * from what the clipboard had for that row; a cell it had nothing for is left
 * empty, as a spreadsheet leaves it.
 *
 * A cell the row was too short to have — the parser reads one in as empty, at
 * the end of the row — is written onto the end of it. A cell with nothing in it
 * is spaces between two pipes, and what goes in goes between them with a space
 * either side, the way a cell with something in it is written.
 */
function rowWritten(
  value: string,
  row: MdTableRow,
  left: number,
  cells: readonly string[] | undefined,
  width: number
): string {
  const { start, end } = row.range;
  let text = value.slice(start, end);
  const real = row.children.filter((cell) => cell.range.start !== end).length;
  const wanted = (column: number) => cells?.[column - left] ?? '';
  const right = left + width - 1;

  // The cells the row has not got, on its end, the rightmost thing written.
  if (right >= real) {
    const added = Array.from({ length: right - real + 1 }, (_, index) =>
      real + index >= left ? wanted(real + index) : ''
    );

    text = closedRow(text)
      ? text + added.map((each) => (each ? ` ${each} |` : '  |')).join('')
      : text + added.map((each) => ` | ${each}`).join('');
  }

  for (let column = Math.min(right, real - 1); column >= left; column -= 1) {
    const cell = row.children[column];
    const from = cell.range.start - start;
    const to = cell.range.end - start;
    const words = wanted(column);

    if (from !== to) {
      // A row opened with no pipe has its first cell at the very start, and
      // emptied there it would stop being a cell: the pipe goes in front.
      text =
        !words && from === 0 ? `| ${text.slice(to)}` : text.slice(0, from) + words + text.slice(to);
    } else if (words) {
      let before = from;
      let after = from;

      while (before > 0 && (text[before - 1] === ' ' || text[before - 1] === '\t')) {
        before -= 1;
      }

      while (after < text.length && (text[after] === ' ' || text[after] === '\t')) {
        after += 1;
      }

      text = `${text.slice(0, before)} ${words} ${text.slice(after)}`;
    }
  }

  return value.slice(0, start) + text + value.slice(end);
}

/** A run taken out, with the markers of anything it took whole. See `widened`. */
function deleted(value: string, start: number, end: number): MawyEdit {
  const run = widened(value, start, end);

  return replaced(value, run.start, run.end, '');
}

/** The heading a run of the document is inside, where it is inside one. */
function headingAround(nodes: readonly MdNode[], start: number, end: number): MdNode | null {
  for (const node of nodes) {
    if (start < node.range.start || end > node.range.end) {
      continue;
    }

    if (node.type === 'heading') {
      return node;
    }

    const inside = 'children' in node ? headingAround(node.children as MdNode[], start, end) : null;

    if (inside) {
      return inside;
    }
  }

  return null;
}

/**
 * A selection deleted, with the heading it took every word of taken as well.
 *
 * A heading's `#` is drawn as nothing, so a heading selected from its first word
 * to its last and deleted looked as though it had gone and had not: what was
 * left was `# `, a heading with nothing in it, which this surface draws as the
 * characters it is written with (see `emptyBlock` in `MawyEditorDocument`). The
 * words of a heading taken whole take its marker, as the words of a bold run
 * taken whole take its asterisks (see `widened`), and what is left is the empty
 * paragraph a line with nothing on it is. A single character is not a
 * selection and is not asked about: `Backspace` after the last letter leaves
 * the heading to be written into again.
 */
function cleared(value: string, start: number, end: number, options: MarkdownOptions): MawyEdit {
  const run = widened(value, start, end);
  const { root, footnotes } = documentOf(value, options);
  const heading = headingAround([...root.children, ...footnotes], run.start, run.end);
  const words = heading && 'children' in heading ? (heading.children as MdNode[]) : [];

  if (
    !heading ||
    !words.length ||
    run.start > words[0].range.start ||
    run.end < words[words.length - 1].range.end
  ) {
    return replaced(value, run.start, run.end, '');
  }

  const next = value.slice(0, heading.range.start) + value.slice(heading.range.end);
  const caret = heading.range.start;

  return settle({ value: next, caret, betweenBlocks: startOfLine(next, caret) === caret }, options);
}

/**
 * A run replaced, with the markers it cut through kept in pairs.
 *
 * The drawn document does not show a selection where its ends sit among the
 * markers, so one that starts in a bold word and ends after it took the closing
 * marker with it: `**bo` was left drawn as those characters, and the rest of
 * the paragraph with it. Whichever markers the run takes one of, the words left
 * on that side are closed or opened again; where both ends are in runs of the
 * same kind the two left are one run, and nothing is written between them.
 */
function replaced(value: string, start: number, end: number, text: string): MawyEdit {
  if (start === end || !/[*_~`[\]]/.test(value.slice(start, end))) {
    return splice(value, start, end, text);
  }

  const document = documentOf(value);
  const blocks = [...document.root.children, ...document.footnotes];
  const pieces = (nodes: MdNode[], piece: (words: MdRange, node: MdNode) => string) =>
    nodes.map((node) => {
      const words = wordsOf(value, node);

      return words ? piece(words, node) : '';
    });
  const closing = pieces(
    markedAt(blocks, start, []).filter((node) => node.range.end < end),
    (words, node) => (start <= words.end ? value.slice(words.end, node.range.end) : '')
  )
    .reverse()
    .join('');
  const opening = pieces(
    markedAt(blocks, end, []).filter((node) => node.range.start > start),
    (words, node) => (end >= words.start ? value.slice(node.range.start, words.start) : '')
  ).join('');
  const kept = closing === [...opening].reverse().join('') ? '' : closing + opening;

  return {
    value: value.slice(0, start) + text + kept + value.slice(end),
    caret: start + text.length
  };
}

/** Where the words of a run of formatting or a link are, between its markers. */
function wordsOf(value: string, node: MdNode): MdRange | null {
  if (node.type === 'inlineCode') {
    const ticks = /^`+/.exec(value.slice(node.range.start))?.[0].length ?? 1;

    return { start: node.range.start + ticks, end: node.range.end - ticks };
  }

  const children = 'children' in node ? (node.children as MdNode[]) : [];

  return (node.type === 'strong' ||
    node.type === 'emphasis' ||
    node.type === 'delete' ||
    node.type === 'link') &&
    children.length
    ? { start: children[0].range.start, end: children[children.length - 1].range.end }
    : null;
}

/**
 * The run of text drawn beside a place, going either way, that is inside a
 * block — or `null` where there is none.
 *
 * A place can be between two elements rather than inside a run of text: a
 * selection of everything starts and ends on the document itself. What is
 * beside it is then what is in the child after the place, or before it.
 */
function textBeside(root: HTMLElement, node: Node, offset: number, back: boolean): Text | null {
  const place = root.ownerDocument.createRange();
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let found: Text | null = null;

  place.setStart(node, offset);

  for (let at = walker.nextNode() as Text | null; at; at = walker.nextNode() as Text | null) {
    if (!at.data.length || !blockAt(root, at)) {
      continue;
    }

    const beside =
      at === node
        ? back
          ? offset > 0
          : offset < at.data.length
        : back
          ? place.comparePoint(at, at.data.length) < 0
          : place.comparePoint(at, 0) > 0;

    if (beside) {
      found = at;

      // Going forwards the first is the answer; going back it is the last.
      if (!back) {
        break;
      }
    } else if (back && found) {
      break;
    }
  }

  return found;
}

/** One end of a selection in the document's offsets, moved into a block where it is not in one. */
function endOf(
  root: HTMLElement,
  node: Node,
  offset: number,
  value: string,
  aim: MawyAim | null,
  back: boolean
): { at: number; node: Node; offset: number } | null {
  if (blockAt(root, node)) {
    const at = documentAt(root, node, offset, value, aim);

    if (at !== null) {
      return { at, node, offset };
    }
  }

  const text = textBeside(root, node, offset, back);
  const edge = text ? (back ? text.data.length : 0) : 0;
  const at = text ? sourceAt(root, text, edge, value) : null;

  return text && at !== null ? { at, node: text, offset: edge } : null;
}

/**
 * A run being deleted, grown to take the markers of any formatting whose words
 * it takes all of.
 *
 * The drawn characters of `**bold**` are four of its eight, and selecting the
 * word and deleting it took those four and left `****` behind, drawn as
 * itself, or as a divider on a line of its own. A link's words taken whole
 * leave `[](url)` the same way. Only what is taken whole grows the run: part of
 * a bold word deleted is part of a bold word, and the rest of it stays bold.
 */
function widened(value: string, start: number, end: number): { start: number; end: number } {
  if (!/[*_~`[]/.test(value.slice(Math.max(0, start - 3), Math.min(value.length, end + 3)))) {
    return { start, end };
  }

  const document = documentOf(value);
  let from = start;
  let to = end;

  const walk = (nodes: readonly MdNode[]) => {
    for (const node of nodes) {
      if (node.range.end < from || node.range.start > to) {
        continue;
      }

      const children = 'children' in node ? (node.children as MdNode[]) : [];
      const words = wordsOf(value, node);

      if (words && words.start >= from && words.end <= to) {
        from = Math.min(from, node.range.start);
        to = Math.max(to, node.range.end);
      }

      walk(children);
    }
  };

  walk([...document.root.children, ...document.footnotes]);

  return { start: from, end: to };
}

/**
 * What was put on the clipboard, as Markdown where there is any to be made.
 *
 * Inside a code block it is the plain text and nothing else: everything in
 * there is the characters it is, and a pasted heading is a line beginning with
 * a hash rather than a heading.
 *
 * And a document a browser was showing as plain text is the text it showed.
 * See `wrappedPlainText`: the markup on the clipboard is then one `<pre>` the
 * browser wrote around the file, and reading it as the preformatted block it
 * looks like put a Markdown file inside a fence, every heading in it included.
 */
export function markdownFor(
  clipboard: { getData(kind: string): string } | null,
  literal: boolean
): string {
  const plain = clipboard?.getData('text/plain') ?? '';

  if (literal || !clipboard) {
    return plain;
  }

  const html = clipboard.getData('text/html');

  return wrappedPlainText(html, plain) ? plain : markdownFromHtml(html) || plain;
}

/**
 * Text put in where the caret is, whatever brought it there.
 *
 * A paste arrives as its own event rather than through `beforeinput`, because
 * that is the one every browser puts the clipboard on.
 */
export function editForText(
  root: HTMLElement,
  current: string,
  text: string,
  aim: MawyAim | null,
  options: MarkdownOptions,
  nested: number | null = null
): MawyEdit | null {
  const found = placeOf(root, current, aim);

  if (!found || !text) {
    return null;
  }

  const inward = movedIn(current, found, nested);
  const value = inward ? inward.value : current;
  const place = inward ? { ...found, start: inward.start, end: inward.start } : found;

  if (place.start !== place.end) {
    return fenceKept(value, place.start, typedOver(value, place.start, place.end, text));
  }

  const opened = openedAt(root, place.node, value, place.start, options);

  return fenceKept(value, place.start, splice(opened.value, opened.at, opened.at, text));
}

/**
 * Words put in place of a selection, whatever brought them: a paste, or a
 * composition that began over one.
 *
 * Over cells selected on the drawn document the cells are emptied and the words
 * go into the first, the way a keystroke over them goes. See `inCells`.
 */
export function typedOver(value: string, start: number, end: number, text: string): MawyEdit {
  const cleared = cellsSelected(value, start, end)
    ? runTableCommand('clearCells', { value, start, end })
    : null;

  return cleared
    ? intoClearedCell(cleared.value, cleared.start, text)
    : replaced(value, start, end, text);
}

/**
 * Whether `Enter` at a place would make a second empty paragraph in a row: at
 * the start of a block with one drawn straight above it, where the caret stays
 * with the words and each press would write another under nobody's eye. The
 * empty paragraph itself is answered in `MawyEditorDocument`. See `crowdedBy`.
 */
export function blankAbove(root: HTMLElement, node: Node, offset: number): boolean {
  const block = blockAt(root, node);
  const top = topOf(root, node);

  return Boolean(
    block &&
    top &&
    emptyAt(top.previousElementSibling) !== null &&
    atStartOf(top as HTMLElement, node, offset)
  );
}

/**
 * Where `Enter` puts the caret instead of writing a second empty paragraph in a
 * row, or `null` where the press is answered as before.
 *
 * At the end of a paragraph or a heading with an empty paragraph drawn straight
 * under it, the caret goes down into that paragraph rather than writing another
 * above it. In an empty paragraph it goes down to the start of the block under
 * it. A press in front of the blank line it would write is read as a press for
 * the far side of that line, which is how the source answers it too, so a run
 * of empty paragraphs is walked down one at a time. Under the last block there
 * is nowhere to go, and there the press is refused. See `steppedOver`.
 *
 * A place in the document rather than a node, so that the caret is put down
 * the way any other edit puts it, scrolled to included.
 *
 * Not out of the paragraph drawn between two items of a list, which is not a
 * paragraph of the document yet: the blank line it stands on is the list's own,
 * and the paragraph is only the shape the first letter typed there will make.
 * Stepping down left the caret in the item below and the blank line where it
 * was, and one blank line between two items is a loose list, so the whole list
 * opened up to the spacing a loose one is drawn with. There the press is
 * refused like any other second empty paragraph. See `betweenItems`.
 */
export function stepDown(
  root: HTMLElement,
  node: Node,
  offset: number,
  value: string,
  aim: MawyAim | null,
  options: MarkdownOptions = {}
): number | null {
  const top = topOf(root, node);

  if (!top || blockAt(root, node) !== top) {
    return null;
  }

  const empty = emptyAt(top);

  if (empty !== null) {
    if (betweenItems(value, empty, options)) {
      return null;
    }

    for (let next = top.nextElementSibling; next; next = next.nextElementSibling) {
      const place = firstPlaceIn(next);

      if (place) {
        return documentAt(root, place.node, place.offset, value, aim);
      }
    }

    return null;
  }

  return /^(?:P|H[1-6])$/.test(top.tagName) && atEndOf(top, node, offset)
    ? emptyAt(top.nextElementSibling)
    : null;
}

/**
 * Where a caret arriving at a block from above is put: in front of its first
 * character, or inside the block itself where it has none, such as an empty
 * paragraph or a paragraph holding a picture. `null` for a block that holds no
 * caret, such as a divider or drawn HTML, which a caret moving down passes.
 */
function firstPlaceIn(element: Element): { node: Node; offset: number } | null {
  if (element.closest(INERT)) {
    return null;
  }

  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);

  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    if ((text as Text).data && !text.parentElement?.closest(INERT)) {
      return { node: text, offset: 0 };
    }
  }

  const block = element.matches(BLOCKS) ? element : element.querySelector(BLOCKS);

  return block ? { node: block, offset: 0 } : null;
}

/**
 * Whether a space typed at a place would be drawn.
 *
 * Inside a code block and in markup written out as its characters every
 * character is drawn. Anywhere else a space is drawn once there is something in
 * front of it on its line: what opens a line is the block's markers, and a table
 * cell's words are set off from its pipe by a space already.
 */
function spaceDrawn(value: string, at: number, block: HTMLElement | null): boolean {
  if (!block || block.tagName === 'PRE' || block.matches(WRITTEN_OUT)) {
    return true;
  }

  const line = value.slice(startOfLine(value, at), at);

  return /^T[DH]$/.test(block.tagName)
    ? !/\|[ \t]*$/.test(line)
    : !OPENING.test(line) && !NOTE_OPENING.test(line);
}

/** What a footnote's first line opens with, which draws its number somewhere else. */
const NOTE_OPENING = /^\[\^[^\]\n]+\]:[ \t]*$/;

/**
 * A space typed in front of a space, which steps the caret over it rather than
 * being refused. The source answers the same press the same way; see
 * `steppedOver`.
 *
 * The space may be one the page does not draw. `crowdedBy` reads the file, and
 * a space written at the end of a line is in the file and nowhere on the page:
 * the caret at the end of the line goes in front of it, because in front of it
 * is all the page has. Stepping past it is what typing it would have looked
 * like.
 *
 * The two spaces of a hard break are the line's way of ending, and stepping in
 * among them would leave one, which is not a break. There a space is written,
 * so what is typed next is in front of the break rather than taking it apart.
 *
 * `null` where there is no space after the caret, and the refusal stands: the
 * press after a step is the one that is refused.
 */
export function overSpaces(value: string, at: number): MawyEdit | null {
  let to = at;

  while (value[to] === ' ') {
    to += 1;
  }

  if (to === at) {
    return null;
  }

  return to - at > 1 && value[at - 1] !== ' ' && value[to] === '\n'
    ? splice(value, at, at, ' ')
    : { value, caret: at + 1 };
}

/**
 * What an input event does to the document, or `null` for "not this one yet".
 *
 * `null` is refused rather than allowed: the event has already been prevented
 * by the time this is called, so an input type nothing here understands changes
 * nothing at all. That is the right way round — a surface that let the browser
 * have its way with the tree whenever it met something new would be a surface
 * whose document and drawing quietly stopped being the same thing.
 */
export function editFor(
  event: InputEvent,
  root: HTMLElement,
  current: string,
  aim: MawyAim | null,
  options: MarkdownOptions = {},
  drag: MawyDrag = { taken: null },
  held: readonly MawyCommand[] = [],
  nested: number | null = null
): MawyEdit | null {
  const caret = placeOf(root, current, aim)?.start ?? null;
  const edit = editMade(event, root, current, aim, options, drag, held, nested);

  // Whatever the browser asked for, the block the caret is in is still a block
  // afterwards. See `fenceKept`.
  return edit && caret !== null ? fenceKept(current, caret, edit) : edit;
}

function editMade(
  event: InputEvent,
  root: HTMLElement,
  current: string,
  aim: MawyAim | null,
  options: MarkdownOptions,
  drag: MawyDrag,
  held: readonly MawyCommand[],
  nested: number | null
): MawyEdit | null {
  const found = placeOf(root, current, aim);
  // Whatever a drag left waiting is for the drop that follows it immediately,
  // and this is that drop or it is not. Read and cleared before anything else,
  // so that no later event can be answered with it.
  const dragged = drag.taken;

  drag.taken = null;

  if (!found) {
    return null;
  }

  // Words written into an empty item held a level in are written a level in,
  // and the item moved in with them. See `nestingWaits`.
  const inward = /^insert(?:Text|ReplacementText|FromDrop)$/.test(event.inputType)
    ? movedIn(current, found, nested)
    : null;
  const value = inward ? inward.value : current;
  const place = inward ? { ...found, start: inward.start, end: inward.start } : found;

  const { start, end } = place;
  const range = { startContainer: place.node, startOffset: place.offset };

  // More than one cell of a table selected: what is deleted or typed is about
  // the cells rather than about the pipes and line endings between them. See
  // `inCells`.
  if (start !== end && (start > 0 || end < value.length) && cellsSelected(value, start, end)) {
    return inCells(event, value, start, end);
  }

  switch (event.inputType) {
    case 'insertText': {
      if (event.data === null) {
        return null;
      }

      // A shorthand only means what it says where the line it is on is a line
      // of Markdown. Inside a code block every character is the character it
      // is, and a table cell has no room for a block of any kind.
      const block = blockAt(root, range.startContainer);
      const tag = block?.tagName;

      // A directive's label is words and nothing else, with its brackets
      // escaped. See `forLabel`.
      if (block?.matches(LABEL)) {
        const text = forLabel(event.data);

        return (
          (start === end ? heldText(value, start, text, held) : null) ??
          splice(value, start, end, text)
        );
      }

      // An empty cell is spaces between two pipes, and the parser puts it after
      // all of them. Typed there as it is, `|  |` becomes `|  a|`; so the
      // spaces are given back around the words instead, the way a cell with
      // something in it is written.
      if (start === end && (tag === 'TD' || tag === 'TH') && !block?.textContent) {
        let from = start;

        while (from > 0 && (value[from - 1] === ' ' || value[from - 1] === '\t')) {
          from -= 1;
        }

        return {
          value: `${value.slice(0, from)} ${event.data} ${value.slice(start)}`,
          caret: from + 1 + event.data.length
        };
      }

      // A backtick against a code span goes on with the span. See `codeEdge`.
      const edge = start === end && tag !== 'PRE' ? codeEdge(value, start, event.data) : null;

      if (edge) {
        return edge;
      }

      // At the outer edge of a link, where what is typed goes beside the link
      // rather than into its words. See `besideLink`.
      const beside =
        start === end ? besideLink(root, range.startContainer, range.startOffset, start) : null;

      // A space in front of everything a line draws, which the parser throws
      // away. It was written all the same, drawn nowhere, and with the caret not
      // moving; a few more made the paragraph a block of code. See `spaceDrawn`.
      if (event.data === ' ' && start === end && !spaceDrawn(value, beside ?? start, block)) {
        return null;
      }

      if (beside !== null) {
        return (
          heldText(value, beside, event.data, held) ?? splice(value, beside, beside, event.data)
        );
      }

      // Formatting the caret was told to hold, around what is typed. See
      // `heldText`.
      const formatted =
        start === end && tag !== 'PRE' ? heldText(value, start, event.data, held) : null;

      if (formatted) {
        return formatted;
      }

      const spaced = event.data === ' ' && start === end && tag !== 'PRE';
      const outside = spaced ? spaceOut(value, start) : null;

      if (outside) {
        return outside;
      }

      // Into an empty paragraph with the blank lines that keep it one, where it
      // has not got them. See `openedAt`.
      const opened =
        start === end
          ? openedAt(root, range.startContainer, value, start, options)
          : { value, at: start };
      const rule =
        start === end && tag !== 'PRE' && tag !== 'TD' && tag !== 'TH'
          ? ruleFor(opened.value, opened.at, event.data)
          : null;

      return listKept(
        value,
        start,
        rule ?? replaced(opened.value, opened.at, opened.at + (end - start), event.data),
        options
      );
    }

    case 'insertReplacementText':
      return event.data === null ? null : splice(value, start, end, event.data);

    case 'insertParagraph':
      return breakAt(root, value, start, end, range.startContainer, options);

    case 'insertLineBreak': {
      const block = blockAt(root, range.startContainer);

      if (block?.matches(LABEL)) {
        return null;
      }

      if (block?.tagName === 'TD' || block?.tagName === 'TH') {
        return splice(value, start, end, '<br>');
      }

      // A heading is one line of the file and holds no break, so what the key
      // can mean there is the end of the heading.
      if (/^H[1-6]$/.test(block?.tagName ?? '')) {
        return breakAt(root, value, start, end, range.startContainer, options);
      }

      // Two spaces and a newline: the hard break nearly every Markdown file in
      // the world is written with, however invisible it is. Inside a code block
      // a newline is just a newline, and either way the line it starts opens
      // with what the containers around it write on every line of themselves.
      // The source answers the same key with the same function, which is what
      // keeps one key one thing on the two surfaces. See `hardBreak`.
      const past = start === end ? pastRun(value, start, options) : start;
      const broken = hardBreak({ value, start: past, end: start === end ? past : end });

      return { value: broken.value, caret: broken.start };
    }

    case 'deleteContentBackward':
      return start === end
        ? deleteBefore(root, value, range.startContainer, range.startOffset, start, options)
        : cleared(value, place.reached?.from ?? start, place.reached?.to ?? end, options);

    case 'deleteContentForward':
      return start === end
        ? deleteAfter(root, value, range.startContainer, range.startOffset, start, options)
        : cleared(value, place.reached?.from ?? start, place.reached?.to ?? end, options);

    // The run is on the clipboard by the time this arrives — the browser puts
    // it there before it asks — so what is left is taking it out of the
    // document, which is the selection and nothing else. Without this the
    // event was refused like any other the switch did not name, and a cut was
    // a copy.
    case 'deleteByCut':
      return start === end
        ? null
        : cleared(value, place.reached?.from ?? start, place.reached?.to ?? end, options);

    // A word, a line, or whatever the platform means by those on the keyboard
    // in front of the reader. The browser has already worked out which
    // characters it meant and says so in `getTargetRanges`; all that is left is
    // reading that back into the document. `Alt`+`Backspace` and
    // `Ctrl`+`Backspace` were doing nothing at all before this.
    case 'deleteWordBackward':
    case 'deleteWordForward':
    case 'deleteSoftLineBackward':
    case 'deleteSoftLineForward':
    case 'deleteHardLineBackward':
    case 'deleteHardLineForward':
    case 'deleteEntireSoftLine': {
      const target =
        start === end
          ? targetOf(event, root, value, aim)
          : { start: place.reached?.from ?? start, end: place.reached?.to ?? end };

      return target && target.start !== target.end
        ? deleted(value, target.start, target.end)
        : null;
    }

    // Written down rather than done. The drop that goes with it is the very
    // next event and is measured against this same document, so the two are
    // answered together below. See `MawyDrag`.
    case 'deleteByDrag': {
      const taken = targetOf(event, root, value, aim) ?? (start === end ? null : { start, end });

      drag.taken = taken && taken.start !== taken.end ? taken : null;

      return null;
    }

    case 'insertFromDrop': {
      const block = blockAt(root, range.startContainer);
      const text = markdownFor(event.dataTransfer, block?.tagName === 'PRE');

      if (!text) {
        return null;
      }

      // A drop that came from somewhere else, or one held down as a copy: the
      // run is only put in, because nothing was taken out.
      //
      // A drop inside the run being dragged is the same answer. The browser
      // does not offer one, and a document that took the run out and then put
      // it back inside where it used to be would be a document with a hole in
      // it either way.
      if (!dragged || (start < dragged.end && dragged.start < end)) {
        return splice(value, start, end, text);
      }

      const short = value.slice(0, dragged.start) + value.slice(dragged.end);
      const gone = dragged.end - dragged.start;
      const from = start >= dragged.end ? start - gone : start;
      const to = end >= dragged.end ? end - gone : end;

      return splice(short, from, to, text);
    }

    default:
      return null;
  }
}
