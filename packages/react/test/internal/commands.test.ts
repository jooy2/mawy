import { describe, expect, it } from 'vitest';
import {
  commandActive,
  carryQuote,
  continueList,
  crowdedBy,
  hardBreak,
  headingActive,
  indent,
  keptList,
  renumbered,
  runCommand,
  runTableCommand,
  steppedOver,
  tableAlignAt,
  tableOfSize,
  type EditState,
  type MawyCommand,
  type MawyTableCommand
} from '../../src/internal/commands.js';

/**
 * The commands, as arithmetic on a string.
 *
 * They are pure functions of `{ value, start, end }` precisely so that this
 * file does not have to mount an editor to find out what Cmd+B does to a list
 * item.
 */

/**
 * `'a|b'` is the caret there; `'a«bc»d'` is that selection.
 *
 * Guillemets rather than square brackets, because half of what a Markdown
 * command is run on — a link, a task box, a reference — is made of square
 * brackets, and a notation that collides with its own subject matter reads
 * every one of those cases wrong.
 */
function at(marked: string): EditState {
  if (marked.includes('|')) {
    const start = marked.indexOf('|');

    return { value: marked.replace('|', ''), start, end: start };
  }

  const start = marked.indexOf('«');
  const end = marked.indexOf('»') - 1;

  return { value: marked.replace('«', '').replace('»', ''), start, end };
}

/** The result, written back in the same notation. */
function show(state: EditState): string {
  const { value, start, end } = state;

  return start === end
    ? `${value.slice(0, start)}|${value.slice(start)}`
    : `${value.slice(0, start)}«${value.slice(start, end)}»${value.slice(end)}`;
}

const run = (command: MawyCommand, marked: string): string => show(runCommand(command, at(marked)));

describe('wrapping', () => {
  it('wraps a selection, and leaves it around the same words', () => {
    expect(run('bold', 'one «two» three')).toBe('one **«two»** three');
    expect(run('italic', 'one «two» three')).toBe('one _«two»_ three');
    expect(run('strikethrough', 'one «two» three')).toBe('one ~~«two»~~ three');
    expect(run('code', 'one «two» three')).toBe('one `«two»` three');
  });

  it('leaves the caret between the markers when nothing is selected', () => {
    expect(run('bold', 'one | three')).toBe('one **|** three');
  });

  it('unwraps when the markers are inside the selection', () => {
    expect(run('bold', 'one «**two**» three')).toBe('one «two» three');
  });

  it('unwraps when the markers are outside it, which is what a double-click gives', () => {
    expect(run('bold', 'one **«two»** three')).toBe('one «two» three');
  });

  it('round-trips, so a second press undoes the first', () => {
    const once = runCommand('bold', at('one «two» three'));

    expect(show(runCommand('bold', once))).toBe('one «two» three');
  });

  it('puts the markers around the words and not the spaces either side of them', () => {
    // `** two**` is two asterisks and a word: a run cannot open before a space.
    expect(run('bold', 'one« two »three')).toBe('one **«two»** three');
    expect(run('strikethrough', 'one «two »three')).toBe('one ~~«two»~~ three');
  });

  it('writes italic with `*` beside a letter, where `_` is not emphasis', () => {
    expect(run('italic', 'one«two»three')).toBe('one*«two»*three');
    expect(run('italic', 'one «two» three')).toBe('one _«two»_ three');
  });

  it('takes the run a caret is among the words of off whole', () => {
    // A caret was given a pair of markers of its own, which in a code span is
    // a second span in the middle of the first.
    expect(run('code', 'Say `co|de` here')).toBe('Say co|de here');
    expect(run('bold', 'Say **bo|ld** here')).toBe('Say bo|ld here');
    expect(run('italic', '*it|al*')).toBe('it|al');
    expect(run('strikethrough', '~~|gone~~')).toBe('|gone');
  });

  it('takes the formatting off what is selected of a run, and leaves the rest', () => {
    expect(run('bold', 'x **bold «text»** y')).toBe('x **bold** «text» y');
    expect(run('bold', '**bo«l»d**')).toBe('**bo**«l»**d**');
    expect(run('italic', '_hel«l»o_')).toBe('*hel*«l»*o*');
    expect(run('bold', '**«bold»**')).toBe('«bold»');
  });

  it('is on wherever the selection is inside a run of it', () => {
    expect(commandActive('bold', at('A **bo«ld wo»rd** here'))).toBe(true);
    expect(commandActive('italic', at('*a «b» c*'))).toBe(true);
    expect(commandActive('code', at('`co|de`'))).toBe(true);
    expect(commandActive('bold', at('A «bold» **word**'))).toBe(false);
  });
});

describe('links', () => {
  it('puts the selection in the label and offers the destination to type over', () => {
    expect(run('link', 'see «the docs» here')).toBe('see [the docs](«url») here');
  });

  it('recognises a selected URL as the destination rather than the label', () => {
    expect(run('link', 'see «https://a.example» here')).toBe('see [|](https://a.example) here');
  });

  it('writes an image as the same thing with a `!` in front of it', () => {
    // The halves mean the same things: a URL selected is where it lives, and
    // anything else is what a reader who is not seeing it is told instead.
    expect(run('image', 'see «a cat» here')).toBe('see ![a cat](«url») here');
    expect(run('image', 'see «https://a.example/c.png» here')).toBe(
      'see ![|](https://a.example/c.png) here'
    );
    expect(run('image', 'here |')).toBe('here ![](«url»)');
  });
});

describe('line markers', () => {
  it('toggles a quotation over every line the selection touches', () => {
    expect(run('quote', 'a«\nb\nc»')).toBe('«> a\n> b\n> c»');
    expect(run('quote', '«> a\n> b»')).toBe('«a\nb»');
  });

  it('numbers an ordered list, and renumbers it', () => {
    expect(run('orderedList', 'a«\nb\nc»')).toBe('«1. a\n2. b\n3. c»');
  });

  it('replaces one marker with another rather than stacking them', () => {
    expect(run('bulletList', '«1. a\n2. b»')).toBe('«- a\n- b»');
    expect(run('taskList', '«- a»')).toBe('«- [ ] a»');
    expect(run('bulletList', '«- [ ] a»')).toBe('«- a»');
  });

  it('toggles a heading, and swaps one depth for another', () => {
    expect(run('heading2', 'Title|')).toBe('## Title|');
    expect(run('heading3', '## Ti|tle')).toBe('### Ti|tle');
    expect(run('heading2', '## Ti|tle')).toBe('Ti|tle');
    expect(run('paragraph', '### Ti|tle')).toBe('Ti|tle');
  });

  it('keeps a caret among the words it was among, and a whole line selected', () => {
    // A caret selected into the whole line was typed over by the next letter,
    // which on the drawn document is the marker and all.
    expect(run('bulletList', 'one t|wo')).toBe('- one t|wo');
    expect(run('taskList', '- one t|wo')).toBe('- [ ] one t|wo');
    expect(run('bulletList', '- o«ne t»wo')).toBe('o«ne t»wo');
    expect(run('orderedList', '|one')).toBe('1. |one');
    expect(run('heading1', '«Title»')).toBe('«# Title»');
  });

  it('sets a list item or a quoted line taken out of the middle apart from the rest', () => {
    // Straight under an item, a line of words is that item's lazy continuation,
    // so the line taken out went up into the item above it.
    expect(run('bulletList', '- one\n- t|wo\n- three')).toBe('- one\n\nt|wo\n\n- three');
    expect(run('bulletList', '- one\n- t|wo')).toBe('- one\n\nt|wo');
    expect(run('orderedList', '1. one\n2. t|wo\n3. three')).toBe('1. one\n\nt|wo\n\n3. three');
    expect(run('taskList', '- [ ] a\n- [x] |b\n- [ ] c')).toBe('- [ ] a\n\n|b\n\n- [ ] c');
    expect(run('quote', '> a\n> |b\n> c')).toBe('> a\n\n|b\n\n> c');
    // Where there is a blank line already, or nothing, nothing more is written.
    expect(run('bulletList', '- o|ne\n\nAfter')).toBe('o|ne\n\nAfter');
  });

  it('makes each item of a list taken off a paragraph of its own', () => {
    expect(run('bulletList', '«- one\n- two\n- three»')).toBe('«one\n\ntwo\n\nthree»');
    // A quotation's lines are one paragraph, and stay one.
    expect(run('quote', '«> one\n> two»')).toBe('«one\ntwo»');
  });

  it('writes a marker on an empty line, for the words still to come', () => {
    expect(run('bulletList', 'One.\n\n|')).toBe('One.\n\n- |');
    expect(run('taskList', '|')).toBe('- [ ] |');
    expect(run('orderedList', '|')).toBe('1. |');
    expect(run('quote', '|')).toBe('> |');
    expect(run('heading2', '|')).toBe('## |');
    expect(run('bulletList', '  |')).toBe('  - |');
  });

  it('keeps the indentation a line already had', () => {
    expect(run('quote', '  a|')).toBe('  > a|');
  });

  /**
   * A marker a blank line under an item it continues is more of that list, and
   * the blank line makes the whole of it loose: every item a paragraph, and a
   * task's box on the line over its words. Typing the marker there carries the
   * list on, and the button does the same.
   */
  it('carries a tight list on rather than opening it up', () => {
    expect(run('bulletList', '- [ ] one\n- [ ] two\n\n|')).toBe('- [ ] one\n- [ ] two\n- |');
    expect(run('taskList', '- one\n\n|')).toBe('- one\n- [ ] |');
    expect(run('bulletList', '- one\n\nt|wo')).toBe('- one\n- t|wo');
    expect(run('bulletList', '- one\n\n\n«two\nthree»')).toBe('- one\n«- two\n- three»');
    // Counted on from the item above, rather than from one again.
    expect(run('orderedList', '1. one\n2. two\n\n|')).toBe('1. one\n2. two\n3. |');
    expect(run('orderedList', '9. nine\n\n«a\nb»')).toBe('9. nine\n«10. a\n11. b»');
    expect(run('bulletList', '  - indented\n\n  |')).toBe('  - indented\n  - |');
    expect(run('bulletList', '- a\n  - nested\n\n  |')).toBe('- a\n  - nested\n  - |');
  });

  it('leaves a list that is another list, or loose already, as it was', () => {
    // Not one list: another bullet, another kind, another delimiter.
    expect(run('bulletList', '* one\n\n|')).toBe('* one\n\n- |');
    expect(run('bulletList', '1. one\n\n|')).toBe('1. one\n\n- |');
    expect(run('orderedList', '1) one\n\n|')).toBe('1) one\n\n1. |');
    // Loose before the button was pressed, which is the author's to decide.
    expect(run('bulletList', '- one\n\n- two\n\n|')).toBe('- one\n\n- two\n\n- |');
    expect(run('taskList', '- one\n\n- t|wo')).toBe('- one\n\n- [ ] t|wo');
    expect(run('bulletList', '- one\n\n  more\n\n|')).toBe('- one\n\n  more\n\n- |');
    // Loose for another reason after it, so the blank line was not all of it.
    expect(run('bulletList', '- one\n\n«a\n\nb»')).toBe('- one\n\n«- a\n\n- b»');
    // A paragraph above, which no marker continues.
    expect(run('bulletList', 'One.\n\n|')).toBe('One.\n\n- |');
  });

  /**
   * A blank line is a paragraph break, and what a marker on it means depends on
   * the marker. A quotation without one on it is two quotations; a list with one
   * on it is an empty item somebody has to delete.
   */
  it('marks a blank line inside a quotation and leaves one inside a list', () => {
    expect(run('quote', '«a\n\nb»')).toBe('«> a\n>\n> b»');
    expect(run('bulletList', '«a\n\nb»')).toBe('«- a\n\n- b»');
    expect(run('taskList', '«a\n\nb»')).toBe('«- [ ] a\n\n- [ ] b»');
    // Which is the answer an ordered list has always given.
    expect(run('orderedList', '«a\n\nb»')).toBe('«1. a\n\n2. b»');
  });

  it('carries a quoted line down the way a list carries a bullet', () => {
    const enter = (marked: string) => {
      const state = at(marked);
      const next = carryQuote(state);

      return next && `${next.value.slice(0, next.start)}|${next.value.slice(next.start)}`;
    };

    expect(enter('> one|')).toBe('> one\n> |');
    expect(enter('> > deep|')).toBe('> > deep\n> > |');
    expect(enter('> o|ne')).toBe('> o\n> |ne');
    expect(enter('> |one')).toBe('> \n> |one');
    // An empty quoted line gives its marker up, with a blank line under the
    // quotation so that the next word is not its lazy continuation.
    expect(enter('> one\n> |')).toBe('> one\n\n|');
    expect(enter('> |')).toBe('|');
    expect(enter('words|')).toBe(null);
  });

  it('carries a list inside a quotation as a list', () => {
    const state = at('> - one|');
    const next = carryQuote(state);

    expect(next?.value).toBe('> - one\n> - ');
    expect(next?.start).toBe(next?.value.length);
    expect(carryQuote(at('> 1. one|'))?.value).toBe('> 1. one\n> 2. ');
    expect(carryQuote(at('> - |'))?.value).toBe('> ');
  });

  it('leaves a `>` in a code block alone, unless the block is in the quotation', () => {
    expect(carryQuote(at('```\n> code|\n```'))).toBe(null);
    expect(carryQuote(at('> ```\n> code|\n> ```'))?.value).toBe('> ```\n> code\n> \n> ```');
  });

  it('pushes an item down from in front of its words rather than giving its marker up', () => {
    const enter = (value: string, start: number) =>
      continueList({ value, start, end: start })?.value;

    // What is before the caret is all the marker there is, and the words after
    // it are what makes it an item.
    expect(enter('- one\n- two', 2)).toBe('- \n- one\n- two');
    expect(enter('1. one', 3)).toBe('1. \n2. one');
    expect(enter('- ', 2)).toBe('');
  });

  /**
   * CommonMark reads only a list's first number, so `1.`, `2.`, `3.`, `3.` is
   * drawn counting right and reads wrong in the file, which is read as a file
   * as often as it is drawn. The parity check holds the Dart copy to the same.
   */
  it('counts the numbers under an item it writes on, as far as they counted on before', () => {
    const enter = (marked: string) => {
      const next = continueList(at(marked)) ?? carryQuote(at(marked));

      return next && show(next);
    };

    expect(enter('1. one\n2. two|\n3. three\n4. four')).toBe(
      '1. one\n2. two\n3. |\n4. three\n5. four'
    );
    expect(enter('1. one\n2. |two\n3. three')).toBe('1. one\n2. \n3. |two\n4. three');
    // Through the blank lines of a loose list, and inside a quotation.
    expect(enter('1. a|\n\n2. b')).toBe('1. a\n2. |\n\n3. b');
    expect(enter('> 1. a|\n> 2. b')).toBe('> 1. a\n> 2. |\n> 3. b');
    // A list written all in ones is written that way on purpose.
    expect(enter('1. a|\n1. b')).toBe('1. a\n2. |\n1. b');
    // Another kind of list, even another delimiter, is another list.
    expect(enter('1. a|\n2) b')).toBe('1. a\n2. |\n2) b');
    // A number a digit longer takes the item's own lines along with its words.
    expect(enter('9. |nine\n   - inside\n10. ten')).toBe('9. \n10. |nine\n    - inside\n11. ten');
  });

  it('counts the numbers under an item it gives up back to where it stopped', () => {
    const enter = (marked: string) => {
      const next = continueList(at(marked)) ?? carryQuote(at(marked));

      return next && show(next);
    };

    expect(enter('1. one\n2. |\n3. two')).toBe('1. one\n|\n2. two');
    expect(enter('1. |\n2. one')).toBe('|\n1. one');
    expect(enter('> 1. one\n> 2. |\n> 3. two')).toBe('> 1. one\n> |\n> 2. two');
  });

  it('counts a list on from an item of it, and leaves anything else alone', () => {
    expect(renumbered('1. a\n3. b\n4. c', 0, 2)).toBe('1. a\n2. b\n3. c');
    expect(renumbered('- a\n- b', 0, 2)).toBe('- a\n- b');
    // Not the start of an item.
    expect(renumbered('1. a\n3. b', 1, 2)).toBe('1. a\n3. b');
  });

  it('carries a definition marker down only where the parser reads one', () => {
    const at = (value: string) => ({ value, start: value.length, end: value.length });

    expect(continueList(at('Term\n: what it means'))?.value).toBe('Term\n: what it means\n: ');
    // An editor told not to read definition lists is editing a document where
    // that line is a paragraph, and `Enter` on a paragraph is `Enter`.
    expect(continueList(at('Term\n: what it means'), false)).toBe(null);
    // Every other marker is a marker either way.
    expect(continueList(at('- one'), false)?.value).toBe('- one\n- ');
  });

  it('leaves a quoted line under an item to the quotation', () => {
    const at = (value: string) => ({ value, start: value.length, end: value.length });

    // The line is the quotation's rather than the item's words run on, so the
    // marker `Enter` carries down is the quotation's. `continueQuote` writes
    // it; what this says is that the list does not answer first.
    expect(continueList(at('- aa\n  > bb'))).toBe(null);
    // A line of the item's own words still carries the bullet down.
    expect(continueList(at('- aa\n  bb'))?.value).toBe('- aa\n  bb\n- ');
    // And a line that opens an item is the item's, whatever it goes on with.
    expect(continueList(at('- > aa'))?.value).toBe('- > aa\n- ');
  });

  it('acts on a blank first line with the caret in front of everything', () => {
    // Asked to look from before the start, JavaScript's `lastIndexOf` looks at
    // the first character instead, so a document opening with a line ending
    // had its first line read as starting after that line ending and ending
    // before it, and the command wrote the line ending in twice.
    expect(run('bulletList', '|\nWords.')).toBe('- |\nWords.');
    expect(run('heading1', '|\nWords.')).toBe('# |\nWords.');
    expect(run('quote', '|\nWords.')).toBe('> |\nWords.');
    expect(run('codeBlock', '|\nWords.')).toBe('```\n|\n```\nWords.');
  });

  it('reads a heading off the lines with something on them', () => {
    // A blank line is not a heading that failed to be one, so a selection with
    // a paragraph break in it still toggles off.
    expect(run('heading2', '«## a\n\n## b»')).toBe('«a\n\nb»');
    expect(run('heading2', '«a\n\nb»')).toBe('«## a\n\n## b»');
  });
});

describe('cells selected in a table', () => {
  const v = '| a | b | c |\n| - | - | - |\n| d | e | f |\n| g | h | i |';
  const over = (from: string, to: string) => ({
    value: v,
    start: v.indexOf(from),
    end: v.indexOf(to) + 1
  });

  it('acts on as many rows and columns as the selection covers', () => {
    expect(runTableCommand('removeRow', over('d', 'h'))?.value).toBe(
      '| a | b | c |\n| - | - | - |'
    );
    expect(runTableCommand('addRowBelow', over('d', 'h'))?.value).toBe(
      `${v}\n|  |  |  |\n|  |  |  |`
    );
    expect(runTableCommand('removeColumn', over('b', 'f'))?.value).toBe(
      '| a |\n| - |\n| d |\n| g |'
    );
    expect(runTableCommand('addColumnBefore', over('e', 'f'))?.value).toBe(
      '| a |  |  | b | c |\n| - | --- | --- | - | - |\n| d |  |  | e | f |\n| g |  |  | h | i |'
    );
  });

  it('never takes the header or every column', () => {
    expect(runTableCommand('removeRow', over('b', 'e'))).toBeNull();
    expect(runTableCommand('removeColumn', over('a', 'i'))).toBeNull();
  });

  it('empties the cells it covers and leaves the table its shape', () => {
    expect(runTableCommand('clearCells', over('e', 'i'))?.value).toBe(
      '| a | b | c |\n| - | - | - |\n| d |  |  |\n| g |  |  |'
    );
    // A row written without its outer pipes is given them where a cell at its
    // edge is emptied, or the empty cell is no cell.
    const bare = 'a | b\n--- | ---\nc | d';

    expect(runTableCommand('clearCells', { value: bare, start: 0, end: bare.length })?.value).toBe(
      '|  |  |\n--- | ---\n|  |  |'
    );
  });
});

describe('in a table', () => {
  it('makes no block of a row, which a cell has no room for', () => {
    const state = { value: 'Intro.\n\n| a | b |\n| - | - |', start: 12, end: 12 };

    for (const command of ['heading1', 'paragraph', 'quote', 'codeBlock', 'rule'] as const) {
      expect(runCommand(command, state)).toBe(state);
    }

    // The words in a cell are still words.
    expect(runCommand('bold', { ...state, start: 10, end: 11 }).value).toBe(
      'Intro.\n\n| **a** | b |\n| - | - |'
    );
  });
});

describe('removing a table', () => {
  const removed = (marked: string): string | null => {
    const at = marked.indexOf('^');
    const after = runTableCommand('removeTable', {
      value: marked.replace('^', ''),
      start: at,
      end: at
    });

    return after && `${after.value.slice(0, after.start)}^${after.value.slice(after.start)}`;
  };

  it('takes its lines out, and one of the blank lines either side of it', () => {
    expect(removed('Intro.\n\n| a^ |\n| - |\n\nAfter.')).toBe('Intro.\n\n^After.');
    expect(removed('Intro.\n\n| a^ |\n| - |')).toBe('Intro.^');
    expect(removed('| a^ |\n| - |\n\nAfter.')).toBe('^After.');
    expect(removed('> Intro.\n>\n> | a^ |\n> | - |\n>\n> After.')).toBe('> Intro.\n>\n^> After.');
    expect(removed('Words.^')).toBe(null);
  });
});

describe('aligning columns', () => {
  const v = '| a | b | c |\n| :-- | --- | --: |\n| d | e | f |';
  const over = (from: string, to: string) => ({
    value: v,
    start: v.indexOf(from),
    end: v.indexOf(to) + (from === to ? 0 : 1)
  });

  it('writes the colons into the delimiter cell of the column the caret is in, and takes them back off', () => {
    expect(runTableCommand('alignCenter', over('e', 'e'))?.value).toBe(
      '| a | b | c |\n| :-- | :---: | --: |\n| d | e | f |'
    );
    expect(runTableCommand('alignLeft', over('d', 'd'))?.value).toBe(
      '| a | b | c |\n| -- | --- | --: |\n| d | e | f |'
    );
    expect(runTableCommand('alignLeft', over('f', 'f'))?.value).toBe(
      '| a | b | c |\n| :-- | --- | :-- |\n| d | e | f |'
    );
  });

  it('aligns every column the selection covers, and says how they are aligned', () => {
    expect(runTableCommand('alignRight', over('d', 'e'))?.value).toBe(
      '| a | b | c |\n| --: | ---: | --: |\n| d | e | f |'
    );
    expect(tableAlignAt(v, v.indexOf('f'), v.indexOf('f'))).toBe('right');
    expect(tableAlignAt(v, v.indexOf('e'), v.indexOf('e'))).toBe('none');
    expect(tableAlignAt(v, v.indexOf('d'), v.indexOf('e') + 1)).toBe(null);
    expect(tableAlignAt('No table.', 0, 0)).toBe(null);
  });
});

describe('lists in a cell', () => {
  const HEAD = '| h | i |\n| - | - |\n';
  /** A row under a header, with `^` for the caret and `«»` around a selection. */
  const row = (marked: string): EditState => {
    const value = HEAD + marked.replace(/[\^«»]/g, '');
    const caret = marked.indexOf('^');
    const start = caret === -1 ? marked.indexOf('«') : caret;
    const end = caret === -1 ? marked.indexOf('»') - 1 : caret;

    return { value, start: HEAD.length + start, end: HEAD.length + end };
  };
  const list = (command: MawyCommand, marked: string): string => {
    const { value, start, end } = runCommand(command, row(marked));
    const shown =
      start === end
        ? `${value.slice(0, start)}^${value.slice(start)}`
        : `${value.slice(0, start)}«${value.slice(start, end)}»${value.slice(end)}`;

    return shown.slice(HEAD.length);
  };

  it('writes a marker at the start of the line of the cell the caret is on, or takes it off', () => {
    // A list cannot be put in a cell, and the way one reads can: lines of the
    // cell, each opening with an item's marker.
    expect(list('bulletList', '| a^ | x |')).toBe('| - a^ | x |');
    expect(list('taskList', '| a<br>^b | x |')).toBe('| a<br>- [ ] ^b | x |');
    expect(list('bulletList', '| - a^ | x |')).toBe('| a^ | x |');
    expect(list('orderedList', '| - a^ | x |')).toBe('| 1. a^ | x |');
  });

  it('gives a line with nothing on it a marker, set off from the pipe after it', () => {
    expect(list('bulletList', '|  ^| x |')).toBe('| - ^ | x |');
    expect(list('orderedList', '| 1. a<br>^ | x |')).toBe('| 1. a<br>2. ^ | x |');
  });

  it('numbers the lines a selection covers, again in every cell', () => {
    expect(list('orderedList', '| «a<br><br>b | x» |')).toBe('| 1. «a<br><br>2. b | 1. x» |');
  });

  it('gives a row written without its outer pipes the one a marker would take', () => {
    expect(list('bulletList', 'a^ | x')).toBe('| - a^ | x');
  });

  it('nests the item on a line of a cell with Tab, and leaves the rest of a table to indent', () => {
    const nested = (marked: string, out = false): string => {
      const { value, start } = indent(row(marked), out);

      return `${value.slice(0, start)}^${value.slice(start)}`.slice(HEAD.length);
    };

    expect(nested('| - a<br>- b^ | x |')).toBe('| - a<br>  - b^ | x |');
    expect(nested('| - a<br>  - b^ | x |', true)).toBe('| - a<br>- b^ | x |');
    // The first line has nothing above it to nest under.
    expect(nested('| - a^<br>- b | x |')).toBe('| - a^<br>- b | x |');
    // And words that are not an item are indented the way words are.
    expect(nested('| a^ | x |')).toBe('| a  ^ | x |');
  });

  it('sees the list the lines of a cell are in', () => {
    expect(commandActive('orderedList', row('| 1. a<br>2. b^ | x |'))).toBe(true);
    expect(commandActive('bulletList', row('| 1. a<br>2. b^ | x |'))).toBe(false);
    expect(commandActive('bulletList', row('| a^ | - x |'))).toBe(false);
  });
});

describe('blocks', () => {
  it('fences a block and unfences it', () => {
    expect(run('codeBlock', 'a«\nb»')).toBe('«```\na\nb\n```»');
    expect(run('codeBlock', '«```\na\nb\n```»')).toBe('«a\nb»');
  });

  it('fences the line a caret is on with the caret inside, and unfences from inside', () => {
    expect(run('codeBlock', 'co|de')).toBe('```\nco|de\n```');
    expect(run('codeBlock', 'Above.\n\n|')).toBe('Above.\n\n```\n|\n```');
    // Anywhere inside the block is asking for it to stop being one, rather
    // than for a second block inside the first.
    expect(run('codeBlock', '```ts\none\ntw|o\n```')).toBe('one\ntw|o');
    expect(run('codeBlock', 'Above.\n\n```\n|\n```\n\nBelow.')).toBe('Above.\n\n|\n\nBelow.');
    expect(run('codeBlock', '- ```\n  co|de\n  ```')).toBe('- co|de');
  });

  it('gives a rule the blank lines it needs to be one', () => {
    expect(run('rule', 'text|')).toBe('text\n\n---\n|');
  });

  it('writes a footnote as its reference and its note, with the caret in the note', () => {
    // Both halves at once: the parser draws a footnote only where there is a
    // note to draw, so a reference on its own leaves the document as it was.
    expect(run('footnote', 'text|')).toBe('text[^1]\n\n[^1]: |');
    // The end of the selection is where a footnote's mark goes.
    expect(run('footnote', 'one «two» three')).toBe('one two[^1] three\n\n[^1]: |');
  });

  it('counts a footnote on from the numbers the document has taken', () => {
    expect(run('footnote', 'a[^1] b|\n\n[^1]: one')).toBe('a[^1] b[^2]\n\n[^1]: one\n[^2]: |');
    // A note nobody refers to yet still holds its number.
    expect(run('footnote', 'a|\n\n[^2]: two')).toBe('a[^1]\n\n[^2]: two\n[^1]: |');
    // A label that is not a number is in nobody's way.
    expect(run('footnote', 'a[^why] b|\n\n[^why]: because')).toBe(
      'a[^why] b[^1]\n\n[^why]: because\n[^1]: |'
    );
  });

  it('keeps the line ending a document ends with rather than writing another', () => {
    expect(run('footnote', 'text|\n')).toBe('text[^1]\n\n[^1]: |');
    expect(run('footnote', 'text|\n\n')).toBe('text[^1]\n\n[^1]: |');
  });
});

describe('what is already in force', () => {
  const active = (command: MawyCommand, marked: string) => commandActive(command, at(marked));

  it('sees a wrap from either side of the selection', () => {
    expect(active('bold', 'a «**b**» c')).toBe(true);
    expect(active('bold', 'a **«b»** c')).toBe(true);
    expect(active('bold', 'a «b» c')).toBe(false);
  });

  it('sees a code block from anywhere inside it', () => {
    expect(active('codeBlock', '```\nco|de\n```')).toBe(true);
    expect(active('codeBlock', 'co|de')).toBe(false);
    expect(active('codeBlock', '    co|de')).toBe(false);
  });

  it('sees a line marker only when every line has it', () => {
    expect(active('bulletList', '«- a\n- b»')).toBe(true);
    expect(active('bulletList', '«- a\nb»')).toBe(false);
    expect(active('heading2', '## a|')).toBe(true);
    expect(active('heading1', '## a|')).toBe(false);
  });
});

/**
 * Inside a code block, where everything is the characters it is and nothing is
 * formatting. See `commandWorks`.
 */
describe('a caret in a code block', () => {
  const active = (command: MawyCommand, marked: string) => commandActive(command, at(marked));

  it('leaves the document alone whatever command is run', () => {
    expect(run('quote', '```\n> co|de\n```')).toBe('```\n> co|de\n```');
    expect(run('bold', '```\n«code»\n```')).toBe('```\n«code»\n```');
    expect(run('heading1', '```\nco|de\n```')).toBe('```\nco|de\n```');
    expect(run('bulletList', '```\nco|de\n```')).toBe('```\nco|de\n```');
    expect(run('rule', '```\nco|de\n```')).toBe('```\nco|de\n```');
  });

  it('still takes the block off, which is the way out of one', () => {
    expect(run('codeBlock', '```\nco|de\n```')).toBe('co|de');
  });

  it('reads no marker in there as formatting', () => {
    // The very thing a reader sees: typing a `>` in code drew the quote button
    // pressed.
    expect(active('quote', '```\n> co|de\n```')).toBe(false);
    expect(active('heading1', '```\n# co|de\n```')).toBe(false);
    expect(active('bulletList', '```\n- co|de\n```')).toBe(false);
    expect(active('bold', '```\n**«a»**\n```')).toBe(false);
    expect(headingActive(at('```\n# co|de\n```'), 1)).toBe(false);
    // And the same markers outside a block are what they always were.
    expect(active('quote', '> co|de')).toBe(true);
    expect(headingActive(at('# co|de'), 1)).toBe(true);
  });

  it('answers for a fence a document never closed the same way', () => {
    expect(active('quote', '```\n> co|de')).toBe(false);
  });
});

describe('Enter, inside a list', () => {
  const enter = (marked: string) => {
    const next = continueList(at(marked));

    return next && show(next);
  };

  it('carries a definition marker down, and gives it up on an empty one', () => {
    // The `:` behaves exactly as a bullet does, which is why it is on the same
    // list rather than beside it.
    expect(enter('Apple\n: A fruit.|')).toBe('Apple\n: A fruit.\n: |');
    expect(enter('Apple\n: A fruit.\n: |')).toBe('Apple\n: A fruit.\n\n|');
  });

  it('carries a bullet down to the next line', () => {
    expect(enter('- one|')).toBe('- one\n- |');
  });

  it('counts an ordered list on', () => {
    expect(enter('1. one|')).toBe('1. one\n2. |');
    expect(enter('  9) nine|')).toBe('  9) nine\n  10) |');
  });

  it('carries an unticked box down, never a ticked one', () => {
    expect(enter('- [x] done|')).toBe('- [x] done\n- [ ] |');
  });

  it('takes the marker away when the item is still empty, and parts it from the list', () => {
    // A blank line between, or the letter typed where the bullet was is the
    // last item's lazy continuation and the next `Enter` carries the marker
    // back down. See `partedFrom`.
    expect(enter('- one\n- |')).toBe('- one\n\n|');
    expect(enter('- |')).toBe('|');
    // Nothing to be parted from, and nothing that would make a third line
    // ending in a row.
    expect(enter('\n- |')).toBe('\n|');
    expect(enter('- one\n- |\n- two')).toBe('- one\n|\n- two');
  });

  it('says nothing about a line the item above only carries on lazily', () => {
    // `- one` over `two` is one item to CommonMark, and the words were drawn
    // inside the bullet — but the bullet is given up a blank line away now, so
    // a document reaches this shape only by being written that way.
    expect(enter('- one\n\ntwo|')).toBeNull();
  });

  it('carries the marker down from the line an item runs on over', () => {
    // A hard break, or a line wrapped by hand: the second line has no marker
    // of its own and is still the item's.
    expect(enter('- one\n- two  \n  more|\n\nAfter.')).toBe(
      '- one\n- two  \n  more\n- |\n\nAfter.'
    );
    expect(enter('1. one\n   more|')).toBe('1. one\n   more\n2. |');
    expect(enter('- one\n  - two\n    more|')).toBe('- one\n  - two\n    more\n  - |');
    // Code inside an item is the characters it is.
    expect(enter('- one\n\n  ```\n  code|\n  ```')).toBeNull();
  });

  it('says nothing about a line that is not a list item', () => {
    expect(enter('just text|')).toBeNull();
    expect(enter('- one «two»')).toBeNull();
  });
});

/**
 * `Tab` and `Shift`+`Tab`.
 *
 * Two spaces rather than four, and that is a Markdown fact rather than a taste:
 * four spaces under a list that has ended is an indented code block, and two is
 * what every nested item already written is indented by.
 */
describe('indenting', () => {
  const tab = (marked: string, out = false): string => show(indent(at(marked), out));

  it('puts the indentation in where the caret is, with nothing selected', () => {
    expect(tab('one|')).toBe('one  |');
    expect(tab('o|ne')).toBe('o  |ne');
  });

  it('moves the lines a selection touches rather than replacing it', () => {
    // A `Tab` that eats the paragraph somebody had selected is the behaviour
    // every editor gave up.
    expect(tab('«one»')).toBe('«  one»');
    expect(tab('- one\n«- two\n- three»')).toBe('- one\n«  - two\n  - three»');
  });

  it('takes a tab or up to two spaces off, going the other way', () => {
    expect(tab('«  one»', true)).toBe('«one»');
    expect(tab('« one»', true)).toBe('«one»');
    expect(tab('«\tone»', true)).toBe('«one»');
  });

  it('outdents a line with nothing to take off, and the block still moves', () => {
    expect(tab('«one\n  two»', true)).toBe('«one\ntwo»');
  });

  it('outdents from a caret too, because there is nothing else it could mean', () => {
    expect(tab('  one|', true)).toBe('one|');
  });

  it('makes a list item an item of the one above it, and back', () => {
    expect(tab('- one\n- tw|o')).toBe('- one\n  - tw|o');
    expect(tab('- one\n  - tw|o', true)).toBe('- one\n- tw|o');
    // A number is three columns wide, and two spaces under it is still an item
    // of the outer list.
    expect(tab('1. one\n2. tw|o')).toBe('1. one\n   1. tw|o');
    expect(tab('1. one\n   1. tw|o', true)).toBe('1. one\n2. tw|o');
  });

  it('counts a list an item joins on from its last number', () => {
    expect(tab('1. one\n   1. a\n   2. b\n2. tw|o')).toBe('1. one\n   1. a\n   2. b\n   3. tw|o');
  });

  it('takes what an item holds with it', () => {
    expect(tab('- one\n- tw|o\n  more\n  - three\n- four')).toBe(
      '- one\n  - tw|o\n    more\n    - three\n- four'
    );
    expect(tab('- one\n- two\n  mo|re')).toBe('- one\n  - two\n    mo|re');
  });

  it('leaves the first item of a list where it is, and an outermost item too', () => {
    expect(tab('- on|e\n- two')).toBe('- on|e\n- two');
    expect(tab('- one\n  mo|re', true)).toBe('- one\n  mo|re');
    expect(tab('Words.\n\n- on|e')).toBe('Words.\n\n- on|e');
  });
});

/**
 * Tables, where `|` is the thing being edited, so the caret is `^` instead.
 */
describe('tables', () => {
  const put = (marked: string): EditState => {
    const start = marked.indexOf('^');

    return { value: marked.replace('^', ''), start, end: start };
  };
  const shown = (state: EditState | null) =>
    state && state.value.slice(0, state.start) + '^' + state.value.slice(state.start);
  const table = (command: MawyTableCommand, marked: string) =>
    shown(runTableCommand(command, put(marked)));

  const TABLE = ['| a | b |', '| :-- | --: |', '| c | `d\\|e` |'].join('\n');

  it('inserts a table of the size asked for, the header counted among the rows', () => {
    expect(tableOfSize({ value: '', start: 0, end: 0 }, 3, 1)?.value).toBe(
      '|  |  |  |\n| --- | --- | --- |'
    );
    expect(tableOfSize({ value: 'Intro.', start: 6, end: 6 }, 1, 3)?.value).toBe(
      'Intro.\n\n|  |\n| --- |\n|  |\n|  |'
    );
  });

  it('inserts an empty table of two columns with a blank line either side', () => {
    expect(table('insertTable', 'Before.^After.')).toBe(
      'Before.\n\n|  ^|  |\n| --- | --- |\n|  |  |\n\nAfter.'
    );
    expect(table('insertTable', '^')).toBe('|  ^|  |\n| --- | --- |\n|  |  |');
    // Under the table the caret is in, since a cell holds none.
    expect(table('insertTable', TABLE.replace('c', 'c^'))).toBe(
      `${TABLE}\n\n|  ^|  |\n| --- | --- |\n|  |  |`
    );
    expect(table('insertTable', `${TABLE.replace('c', 'c^')}\n\nAfter.`)).toBe(
      `${TABLE}\n\n|  ^|  |\n| --- | --- |\n|  |  |\n\nAfter.`
    );
  });

  it('inserts a table inside the quotation or list item the caret is in', () => {
    expect(table('insertTable', '> Quoted.^')).toBe(
      '> Quoted.\n>\n> |  ^|  |\n> | --- | --- |\n> |  |  |'
    );
    expect(table('insertTable', '> One.^\n> Two.')).toBe(
      '> One.\n>\n> |  ^|  |\n> | --- | --- |\n> |  |  |\n>\n> Two.'
    );
    expect(table('insertTable', '> Before.^After.')).toBe(
      '> Before.\n>\n> |  ^|  |\n> | --- | --- |\n> |  |  |\n>\n> After.'
    );
    expect(table('insertTable', '> One.\n> ^')).toBe(
      '> One.\n> \n> |  ^|  |\n> | --- | --- |\n> |  |  |'
    );
    expect(table('insertTable', '- Item.^\n- Next.')).toBe(
      '- Item.\n\n  |  ^|  |\n  | --- | --- |\n  |  |  |\n\n- Next.'
    );
    // A list item with nothing in it yet takes the table as its first block.
    expect(table('insertTable', '- One.\n- ^')).toBe(
      '- One.\n- |  ^|  |\n  | --- | --- |\n  |  |  |'
    );
    expect(table('insertTable', '- > Nested.^')).toBe(
      '- > Nested.\n  >\n  > |  ^|  |\n  > | --- | --- |\n  > |  |  |'
    );
  });

  it('does nothing inside a code block or a block of HTML', () => {
    expect(table('insertTable', '```\nco^de\n```')).toBe(null);
    expect(table('insertTable', '```\ncode^')).toBe(null);
    expect(table('insertTable', '    co^de')).toBe(null);
    expect(table('insertTable', '> ```\n> co^de\n> ```')).toBe(null);
    expect(table('insertTable', '<div>\nwo^rds\n</div>')).toBe(null);
    // At the very end of a quotation or a list item whose code nothing closes,
    // which is still inside the code as well as at the container's edge.
    expect(table('insertTable', '> ```\n> code^')).toBe(null);
    expect(table('insertTable', '- ```\n  code^')).toBe(null);
    expect(table('insertTable', '- item\n\n      code^')).toBe(null);
    expect(table('insertTable', '    code^')).toBe(null);
    // After the closing fence is after the block.
    expect(table('insertTable', '```\ncode\n```^')).toBe(
      '```\ncode\n```\n\n|  ^|  |\n| --- | --- |\n|  |  |'
    );
  });

  it('adds a row under the caret and above it, but never above the header', () => {
    expect(table('addRowBelow', TABLE.replace('c', 'c^'))).toBe(`${TABLE}\n|  ^|  |`);
    expect(table('addRowBelow', TABLE.replace('a', 'a^'))).toBe(
      ['| a | b |', '| :-- | --: |', '|  ^|  |', '| c | `d\\|e` |'].join('\n')
    );
    expect(table('addRowAbove', TABLE.replace('`d', '`^d'))).toBe(
      ['| a | b |', '| :-- | --: |', '|  |  ^|', '| c | `d\\|e` |'].join('\n')
    );
    expect(table('addRowAbove', TABLE.replace('a', 'a^'))).toBe(null);
  });

  it('removes a body row, and leaves the header alone', () => {
    expect(table('removeRow', `${TABLE}\n| x | y |`.replace('c', 'c^'))).toBe(
      ['| a | b |', '| :-- | --: |', '| x^ | y |'].join('\n')
    );
    expect(table('removeRow', TABLE.replace('b', 'b^'))).toBe(null);
  });

  it('adds a column either side, keeping the alignment and what is in the cells', () => {
    expect(table('addColumnAfter', TABLE.replace('a', 'a^'))).toBe(
      ['| a |  ^| b |', '| :-- | --- | --: |', '| c |  | `d\\|e` |'].join('\n')
    );
    expect(table('addColumnBefore', TABLE.replace('a', 'a^'))).toBe(
      ['|  ^| a | b |', '| --- | :-- | --: |', '|  | c | `d\\|e` |'].join('\n')
    );
  });

  it('adds a column to a table written without pipes at either end', () => {
    expect(table('addColumnAfter', 'a | b^\n--- | ---\nc | d')).toBe(
      'a | b |  ^|\n--- | --- | --- |\nc | d |  |'
    );
    expect(table('addColumnBefore', 'a^ | b\n--- | ---\nc | d')).toBe(
      '|  ^| a | b\n| --- | --- | ---\n|  | c | d'
    );
  });

  it('removes a column, but not the last one', () => {
    expect(table('removeColumn', TABLE.replace('b', 'b^'))).toBe(
      ['| a^ |', '| :-- |', '| c |'].join('\n')
    );
    expect(table('removeColumn', 'a | b^\n--- | ---')).toBe('a^ |\n--- |');
    expect(table('removeColumn', '| a^ |\n| --- |')).toBe(null);
  });

  it('leaves a pipe on every line of a table written without its outer ones', () => {
    // The last pipe of a line is what makes it a line of the table: without
    // one, the header is a paragraph and the delimiter row under it a heading's
    // underline.
    expect(table('removeColumn', 'a^ | b\n--- | ---\nc | d')).toBe('b^ |\n--- |\nd |');
    expect(table('removeColumn', 'a | b\n- | -\n1 | 2\n3 | 4^')).toBe('a |\n- |\n1 |\n3^ |');
    expect(table('removeColumn', '> a^ | b | e\n> --- | --- | ---')).toBe('> b^ | e\n> --- | ---');
  });

  it('carries the prefix of a quotation onto a row it adds', () => {
    expect(table('addRowBelow', '> | a^ |\n> | --- |')).toBe('> | a |\n> | --- |\n> |  ^|');
  });

  it('does nothing outside a table, or to pipes in a code block', () => {
    expect(table('addRowBelow', 'Just^ words.')).toBe(null);
    expect(table('addRowBelow', '```\n| a^ |\n| --- |\n```')).toBe(null);
  });

  it('reads a row of nothing but a space no parser trims the same way both packages do', () => {
    // A no-break space is a row to the parser and trims away to nothing, which
    // leaves a cell whose end is before its start unless it is kept in order.
    expect(table('removeColumn', '| a | b |\n| - | - |\n\u00a0^')).toBe('| b |\n| - |\n\u00a0|^');
  });
});

/**
 * A list's shape, kept as a keystroke lands under it.
 *
 * `'- a\n|'` is the document and the caret before the keystroke, and the letter
 * typed there is an `x`, which is what the parity corpus types too.
 */
describe('a keystroke on a line under a list', () => {
  const typed = (marked: string, letter = 'x') => {
    const at = marked.indexOf('|');
    const was = marked.replace('|', '');
    const value = was.slice(0, at) + letter + was.slice(at);
    const kept = keptList(was, at, { value, caret: at + letter.length });

    return kept && `${kept.value.slice(0, kept.caret)}|${kept.value.slice(kept.caret)}`;
  };

  it('parts the line a given-up bullet left from the list above it', () => {
    // The way out of the middle of a list: `Enter` on the empty item cannot
    // write the blank line that would part the caret from the two items either
    // side, so the first letter typed there writes it. See `partedFrom`.
    expect(typed('- a\n|\n- b')).toBe('- a\n\nx|\n- b');
    expect(typed('- a\n|\n- b', '한')).toBe('- a\n\n한|\n- b');
  });

  it('parts a line that was an item until a letter was typed after its marker', () => {
    // `-x` is no longer an item and is the item above it's lazy continuation,
    // so its words would be drawn at the end of that item.
    expect(typed('- a\n-|')).toBe('- a\n\n-x|');
  });

  it('leaves a line the parser already reads as its own paragraph', () => {
    expect(typed('- a\n\n|')).toBe(null);
    expect(typed('- a\n\n|\n\n- b')).toBe(null);
    // Indented is the item's own second block, which is what it looks like.
    expect(typed('- a\n\n  |\n- b')).toBe(null);
  });

  it('leaves a line with nothing above it, and a document with no list in it', () => {
    expect(typed('Words.\n|')).toBe(null);
    expect(typed('|')).toBe(null);
  });

  it('takes the blank line off a marker typed under a list, so it joins that list', () => {
    // A blank line between two items does not end a list, and the list it joins
    // would become loose: every item a paragraph and a gap from the rest.
    expect(typed('- a\n\n|', '- ')).toBe('- a\n- |');
  });
});

describe('one space and one blank line', () => {
  /** `'a |b'` is the document as the keystroke would leave it, with the caret. */
  const after = (marked: string) =>
    crowdedBy({ value: marked.replace('|', ''), caret: marked.indexOf('|') });

  it('refuses a second space in a row, and nothing less', () => {
    expect(after('one |two')).toBe(null);
    expect(after('one  |two')).toBe('space');
    expect(after('one | two')).toBe('space');
    expect(after('one   |two')).toBe('space');
    // Markdown throws away the whitespace at the end of a line, so two spaces
    // there are as invisible as two between words.
    expect(after('one  |')).toBe('space');
  });

  it('leaves the whitespace a line opens with alone', () => {
    // What nests a list item, and what an indented code block is written with.
    expect(after('- one\n    |- two')).toBe(null);
    expect(after('  |  code')).toBe(null);
  });

  it('refuses a second blank line in a row, and nothing less', () => {
    expect(after('one\n|two')).toBe(null);
    expect(after('one\n\n|two')).toBe(null);
    expect(after('one\n\n\n|two')).toBe('break');
    expect(after('one\n\n|')).toBe(null);
    expect(after('one\n\n\n|')).toBe('break');
  });

  it('leaves code and raw HTML alone, where every character is the character it is', () => {
    expect(after('```\ncode  |\n```')).toBe(null);
    expect(after('```\ncode\n\n\n|\n```')).toBe(null);
    expect(after('<div>\n  a  |b\n</div>')).toBe(null);
  });

  it('leaves a table alone, whose cells the editor sets off with spaces itself', () => {
    expect(after('| a |  |\n| --- | --- |')).toBe(null);
    expect(after('| a | b |\n| --- | --- |\n| one  |  | b |')).toBe(null);
  });

  it('steps the caret over the character in front of it rather than refusing', () => {
    expect(steppedOver(at('one| two'), ' ')).toBe(4);
    // Past the space, nothing is left to step over and the press is refused.
    expect(steppedOver(at('one |two'), ' ')).toBe(null);
    expect(steppedOver(at('one  |'), ' ')).toBe(null);

    // Down a run of blank lines a line at a time, and no further than the last.
    expect(steppedOver(at('one|\n\ntwo'), '\n')).toBe(4);
    expect(steppedOver(at('one\n|\ntwo'), '\n')).toBe(5);
    expect(steppedOver(at('one\n\n|two'), '\n')).toBe(null);
    expect(steppedOver(at('one\n\n|'), '\n')).toBe(null);
  });

  it('steps over only the character the key writes, and only for a caret', () => {
    expect(steppedOver(at('one|\n\ntwo'), ' ')).toBe(null);
    expect(steppedOver(at('one| two'), '\n')).toBe(null);
    expect(steppedOver(at('on«e» two'), ' ')).toBe(null);
  });
});

describe('a hard break', () => {
  const broken = (marked: string) => show(hardBreak(at(marked)));

  it('writes the two spaces a break is made of', () => {
    expect(broken('one|two')).toBe('one  \n|two');
  });

  it('opens the line it starts with what the containers write on every line', () => {
    // Without the `>` the second line is only the first's lazy continuation:
    // drawn quoted, written as something else, and a `>` typed after it is a
    // second quotation rather than more of the first.
    expect(broken('> one|two')).toBe('> one  \n> |two');
    expect(broken('> > deep|')).toBe('> > deep  \n> > |');
    // A list item writes its marker once and indents the rest.
    expect(broken('- a|')).toBe('- a  \n  |');
    expect(broken('1. a|')).toBe('1. a  \n   |');
    expect(broken('> - a|')).toBe('> - a  \n>   |');
  });

  it('writes a backslash on a line with nothing on it yet, so the key can be pressed again', () => {
    // Two spaces on a line of their own are a blank line, which ends the
    // paragraph rather than breaking it.
    expect(broken('one  \n|')).toBe('one  \n\\\n|');
    expect(broken('one  \n\\\n|')).toBe('one  \n\\\n\\\n|');
    expect(broken('one\n|two')).toBe('one\n\\\n|two');
    expect(broken('> one  \n> |')).toBe('> one  \n> \\\n> |');
    expect(broken('- a  \n  |')).toBe('- a  \n  \\\n  |');
  });

  it('writes a line ending inside a code block, where a character is itself', () => {
    expect(broken('```\nco|de\n```')).toBe('```\nco\n|de\n```');
    expect(broken('    co|de')).toBe('    co\n|de');
    // The block's own line says what the prefix is, so a `> ` among the words
    // in there is code rather than a quotation.
    expect(broken('```\n> co|de\n```')).toBe('```\n> co\n|de\n```');
    expect(broken('> ```\n> co|de\n> ```')).toBe('> ```\n> co\n> |de\n> ```');
    expect(broken('- ```\n  co|de\n  ```')).toBe('- ```\n  co\n  |de\n  ```');
  });

  it('writes a `<br>` in a table cell, whose row is one line of the file', () => {
    // Written out rather than marked, because the caret's mark is the
    // character a table is made of.
    const value = '| a | b |\n| --- | --- |';
    const next = hardBreak({ value, start: 3, end: 3 });

    expect(next.value).toBe('| a<br> | b |\n| --- | --- |');
    expect(next.start).toBe(7);
  });

  it('replaces what is selected', () => {
    expect(broken('one «two» three')).toBe('one   \n| three');
  });
});
