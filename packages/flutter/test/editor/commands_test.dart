import 'package:flutter_test/flutter_test.dart';
import 'package:mawy/mawy.dart';
import 'package:mawy/src/editor/commands.dart'
    show
        MawyCrowding,
        MawyTableCommand,
        carryQuote,
        crowdedBy,
        hardBreak,
        headingActive,
        keptList,
        renumbered,
        runTableCommand,
        steppedOver,
        tableAlignAt,
        tableOfSize;

/// The commands, as arithmetic on a string.
///
/// The twin of the React package's `test/internal/commands.test.ts`, and it
/// exists for the reason `search_test.dart` beside it does: `tool/parity.dart`
/// diffs the two implementations against each other, which says they agree and
/// says nothing about whether they are right, and this says which.
///
/// They are pure functions of `(value, start, end)` precisely so that this file
/// does not have to mount an editor to find out what `Mod`+`B` does to a list
/// item.

/// `'a|b'` is the caret there; `'a«bc»d'` is that selection.
///
/// Guillemets rather than square brackets, because half of what a Markdown
/// command is run on — a link, a task box, a reference — is made of square
/// brackets, and a notation that collides with its own subject matter reads
/// every one of those cases wrong.
EditState at(String marked) {
  if (marked.contains('|')) {
    final int start = marked.indexOf('|');

    return EditState(marked.replaceFirst('|', ''), start, start);
  }

  final int start = marked.indexOf('«');
  final int end = marked.indexOf('»') - 1;

  return EditState(marked.replaceFirst('«', '').replaceFirst('»', ''), start, end);
}

/// The result, written back in the same notation.
String show(EditState state) {
  final String value = state.value;

  return state.start == state.end
      ? '${value.substring(0, state.start)}|${value.substring(state.start)}'
      : '${value.substring(0, state.start)}«${value.substring(state.start, state.end)}»'
            '${value.substring(state.end)}';
}

String run(MawyCommand command, String marked) => show(runCommand(command, at(marked)));

void main() {
  group('wrapping', () {
    test('wraps a selection, and leaves it around the same words', () {
      expect(run(MawyCommand.bold, 'one «two» three'), 'one **«two»** three');
      expect(run(MawyCommand.italic, 'one «two» three'), 'one _«two»_ three');
      expect(run(MawyCommand.strikethrough, 'one «two» three'), 'one ~~«two»~~ three');
      expect(run(MawyCommand.code, 'one «two» three'), 'one `«two»` three');
    });

    test('leaves the caret between the markers when nothing is selected', () {
      expect(run(MawyCommand.bold, 'one | three'), 'one **|** three');
    });

    test('unwraps from either side of the selection', () {
      expect(run(MawyCommand.bold, 'one «**two**» three'), 'one «two» three');
      expect(run(MawyCommand.bold, 'one **«two»** three'), 'one «two» three');
    });

    test('puts the markers around the words and not the spaces either side of them', () {
      // `** two**` is two asterisks and a word: a run cannot open before a space.
      expect(run(MawyCommand.bold, 'one« two »three'), 'one **«two»** three');
      expect(run(MawyCommand.strikethrough, 'one «two »three'), 'one ~~«two»~~ three');
    });

    test('writes italic with `*` beside a letter, where `_` is not emphasis', () {
      expect(run(MawyCommand.italic, 'one«two»three'), 'one*«two»*three');
      expect(run(MawyCommand.italic, 'one «two» three'), 'one _«two»_ three');
    });

    test('takes the run a caret is among the words of off whole', () {
      // A caret was given a pair of markers of its own, which in a code span
      // is a second span in the middle of the first.
      expect(run(MawyCommand.code, 'Say `co|de` here'), 'Say co|de here');
      expect(run(MawyCommand.bold, 'Say **bo|ld** here'), 'Say bo|ld here');
      expect(run(MawyCommand.italic, '*it|al*'), 'it|al');
      expect(run(MawyCommand.strikethrough, '~~|gone~~'), '|gone');
    });

    test('takes the formatting off what is selected of a run, and leaves the rest', () {
      expect(run(MawyCommand.bold, 'x **bold «text»** y'), 'x **bold** «text» y');
      expect(run(MawyCommand.bold, '**bo«l»d**'), '**bo**«l»**d**');
      expect(run(MawyCommand.italic, '_hel«l»o_'), '*hel*«l»*o*');
      expect(run(MawyCommand.bold, '**«bold»**'), '«bold»');
    });

    test('is on wherever the selection is inside a run of it', () {
      expect(commandActive(MawyCommand.bold, at('A **bo«ld wo»rd** here')), isTrue);
      expect(commandActive(MawyCommand.italic, at('*a «b» c*')), isTrue);
      expect(commandActive(MawyCommand.code, at('`co|de`')), isTrue);
      expect(commandActive(MawyCommand.bold, at('A «bold» **word**')), isFalse);
    });
  });

  group('links', () {
    test('puts the selection in the label and offers the destination to type over', () {
      expect(run(MawyCommand.link, 'see «the docs» here'), 'see [the docs](«url») here');
    });

    test('recognises a selected URL as the destination rather than the label', () {
      expect(
        run(MawyCommand.link, 'see «https://a.example» here'),
        'see [|](https://a.example) here',
      );
    });

    test('writes an image as the same thing with a `!` in front of it', () {
      expect(run(MawyCommand.image, 'see «a cat» here'), 'see ![a cat](«url») here');
      expect(run(MawyCommand.image, 'here |'), 'here ![](«url»)');
    });
  });

  group('line markers', () {
    test('toggles a quotation over every line the selection touches', () {
      expect(run(MawyCommand.quote, 'a«\nb\nc»'), '«> a\n> b\n> c»');
      expect(run(MawyCommand.quote, '«> a\n> b»'), '«a\nb»');
    });

    test('numbers an ordered list, and replaces one marker with another', () {
      expect(run(MawyCommand.orderedList, 'a«\nb\nc»'), '«1. a\n2. b\n3. c»');
      expect(run(MawyCommand.bulletList, '«1. a\n2. b»'), '«- a\n- b»');
      expect(run(MawyCommand.taskList, '«- a»'), '«- [ ] a»');
    });

    test('toggles a heading, and swaps one depth for another', () {
      expect(run(MawyCommand.heading2, 'Title|'), '## Title|');
      expect(run(MawyCommand.heading3, '## Ti|tle'), '### Ti|tle');
      expect(run(MawyCommand.heading2, '## Ti|tle'), 'Ti|tle');
      expect(run(MawyCommand.paragraph, '### Ti|tle'), 'Ti|tle');
    });

    test('keeps a caret among the words it was among, and a whole line selected', () {
      expect(run(MawyCommand.bulletList, 'one t|wo'), '- one t|wo');
      expect(run(MawyCommand.taskList, '- one t|wo'), '- [ ] one t|wo');
      expect(run(MawyCommand.bulletList, '- o«ne t»wo'), 'o«ne t»wo');
      expect(run(MawyCommand.orderedList, '|one'), '1. |one');
      expect(run(MawyCommand.heading1, '«Title»'), '«# Title»');
    });

    test('writes a marker on an empty line, for the words still to come', () {
      expect(run(MawyCommand.bulletList, 'One.\n\n|'), 'One.\n\n- |');
      expect(run(MawyCommand.taskList, '|'), '- [ ] |');
      expect(run(MawyCommand.orderedList, '|'), '1. |');
      expect(run(MawyCommand.quote, '|'), '> |');
      expect(run(MawyCommand.heading2, '|'), '## |');
      expect(run(MawyCommand.bulletList, '  |'), '  - |');
    });

    test('marks a blank line inside a quotation and leaves one inside a list', () {
      expect(run(MawyCommand.quote, '«a\n\nb»'), '«> a\n>\n> b»');
      expect(run(MawyCommand.bulletList, '«a\n\nb»'), '«- a\n\n- b»');
      expect(run(MawyCommand.orderedList, '«a\n\nb»'), '«1. a\n\n2. b»');
    });

    test('reads a heading off the lines with something on them', () {
      expect(run(MawyCommand.heading2, '«## a\n\n## b»'), '«a\n\nb»');
      expect(run(MawyCommand.heading2, '«a\n\nb»'), '«## a\n\n## b»');
    });
  });

  group('cells selected in a table', () {
    const String v = '| a | b | c |\n| - | - | - |\n| d | e | f |\n| g | h | i |';
    EditState over(String from, String to) => EditState(v, v.indexOf(from), v.indexOf(to) + 1);

    test('acts on as many rows and columns as the selection covers', () {
      expect(
        runTableCommand(MawyTableCommand.removeRow, over('d', 'h'))?.value,
        '| a | b | c |\n| - | - | - |',
      );
      expect(
        runTableCommand(MawyTableCommand.addRowBelow, over('d', 'h'))?.value,
        '$v\n|  |  |  |\n|  |  |  |',
      );
      expect(
        runTableCommand(MawyTableCommand.removeColumn, over('b', 'f'))?.value,
        '| a |\n| - |\n| d |\n| g |',
      );
    });

    test('never takes the header or every column', () {
      expect(runTableCommand(MawyTableCommand.removeRow, over('b', 'e')), isNull);
      expect(runTableCommand(MawyTableCommand.removeColumn, over('a', 'i')), isNull);
    });

    test('empties the cells it covers and leaves the table its shape', () {
      expect(
        runTableCommand(MawyTableCommand.clearCells, over('e', 'i'))?.value,
        '| a | b | c |\n| - | - | - |\n| d |  |  |\n| g |  |  |',
      );
      const String bare = 'a | b\n--- | ---\nc | d';

      expect(
        runTableCommand(MawyTableCommand.clearCells, const EditState(bare, 0, bare.length))?.value,
        '|  |  |\n--- | ---\n|  |  |',
      );
    });
  });

  group('a footnote', () {
    test('writes its reference and its note, with the caret in the note', () {
      // Both halves at once: the parser draws a footnote only where there is a
      // note to draw, so a reference on its own leaves the document as it was.
      expect(run(MawyCommand.footnote, 'text|'), 'text[^1]\n\n[^1]: |');
      // The end of the selection is where a footnote's mark goes.
      expect(run(MawyCommand.footnote, 'one «two» three'), 'one two[^1] three\n\n[^1]: |');
    });

    test('counts on from the numbers the document has taken', () {
      expect(
        run(MawyCommand.footnote, 'a[^1] b|\n\n[^1]: one'),
        'a[^1] b[^2]\n\n[^1]: one\n[^2]: |',
      );
      // A note nobody refers to yet still holds its number, and a label that is
      // not a number is in nobody's way.
      expect(run(MawyCommand.footnote, 'a|\n\n[^2]: two'), 'a[^1]\n\n[^2]: two\n[^1]: |');
      expect(
        run(MawyCommand.footnote, 'a[^why] b|\n\n[^why]: because'),
        'a[^why] b[^1]\n\n[^why]: because\n[^1]: |',
      );
    });

    test('keeps the line ending a document ends with rather than writing another', () {
      expect(run(MawyCommand.footnote, 'text|\n'), 'text[^1]\n\n[^1]: |');
      expect(run(MawyCommand.footnote, 'text|\n\n'), 'text[^1]\n\n[^1]: |');
    });
  });

  group('tables', () {
    test('makes no block of a row, which a cell has no room for', () {
      const EditState state = EditState('Intro.\n\n| a | b |\n| - | - |', 12, 12);

      for (final MawyCommand command in <MawyCommand>[
        MawyCommand.heading1,
        MawyCommand.paragraph,
        MawyCommand.quote,
        MawyCommand.codeBlock,
        MawyCommand.rule,
      ]) {
        expect(identical(runCommand(command, state), state), isTrue, reason: command.name);
      }

      expect(
        runCommand(
          MawyCommand.bold,
          const EditState('Intro.\n\n| a | b |\n| - | - |', 10, 11),
        ).value,
        'Intro.\n\n| **a** | b |\n| - | - |',
      );
    });

    test('leaves a pipe on every line of a table written without its outer ones', () {
      String removed(String value, int at) =>
          runTableCommand(MawyTableCommand.removeColumn, EditState(value, at, at))!.value;

      expect(removed('a | b\n--- | ---\nc | d', 0), 'b |\n--- |\nd |');
      expect(removed('a | b\n- | -\n1 | 2\n3 | 4', 21), 'a |\n- |\n1 |\n3 |');
      expect(removed('> a | b | e\n> --- | --- | ---', 2), '> b | e\n> --- | ---');
    });

    test('inserts a table under the table the caret is in, since a cell holds none', () {
      const String table = '| a | b |\n| - | - |\n| c | d |';

      expect(
        runTableCommand(MawyTableCommand.insertTable, const EditState(table, 3, 3))?.value,
        '$table\n\n|  |  |\n| --- | --- |\n|  |  |',
      );
      expect(
        tableOfSize(const EditState('$table\n\nAfter.', 3, 3), 1, 2)?.value,
        '$table\n\n|  |\n| --- |\n|  |\n\nAfter.',
      );
    });

    test('inserts a table of the size asked for, the header counted among the rows', () {
      expect(
        tableOfSize(const EditState('', 0, 0), 3, 1)?.value,
        '|  |  |  |\n| --- | --- | --- |',
      );
      expect(
        tableOfSize(const EditState('Intro.', 6, 6), 1, 3)?.value,
        'Intro.\n\n|  |\n| --- |\n|  |\n|  |',
      );
    });
  });

  group('removing a table', () {
    String? removed(String marked) {
      final int at = marked.indexOf('^');
      final EditState? after = runTableCommand(
        MawyTableCommand.removeTable,
        EditState(marked.replaceFirst('^', ''), at, at),
      );

      return after == null
          ? null
          : '${after.value.substring(0, after.start)}^${after.value.substring(after.start)}';
    }

    test('takes its lines out, and one of the blank lines either side of it', () {
      expect(removed('Intro.\n\n| a^ |\n| - |\n\nAfter.'), 'Intro.\n\n^After.');
      expect(removed('Intro.\n\n| a^ |\n| - |'), 'Intro.^');
      expect(removed('| a^ |\n| - |\n\nAfter.'), '^After.');
      expect(removed('> Intro.\n>\n> | a^ |\n> | - |\n>\n> After.'), '> Intro.\n>\n^> After.');
      expect(removed('Words.^'), isNull);
    });
  });

  group('aligning columns', () {
    const String v = '| a | b | c |\n| :-- | --- | --: |\n| d | e | f |';
    EditState over(String from, String to) =>
        EditState(v, v.indexOf(from), v.indexOf(to) + (from == to ? 0 : 1));

    test(
      'writes the colons into the delimiter cell of the column the caret is in, and takes them back off',
      () {
        expect(
          runTableCommand(MawyTableCommand.alignCenter, over('e', 'e'))?.value,
          '| a | b | c |\n| :-- | :---: | --: |\n| d | e | f |',
        );
        expect(
          runTableCommand(MawyTableCommand.alignLeft, over('d', 'd'))?.value,
          '| a | b | c |\n| -- | --- | --: |\n| d | e | f |',
        );
        expect(
          runTableCommand(MawyTableCommand.alignLeft, over('f', 'f'))?.value,
          '| a | b | c |\n| :-- | --- | :-- |\n| d | e | f |',
        );
      },
    );

    test('aligns every column the selection covers, and says how they are aligned', () {
      expect(
        runTableCommand(MawyTableCommand.alignRight, over('d', 'e'))?.value,
        '| a | b | c |\n| --: | ---: | --: |\n| d | e | f |',
      );
      expect(tableAlignAt(v, v.indexOf('f'), v.indexOf('f')), 'right');
      expect(tableAlignAt(v, v.indexOf('e'), v.indexOf('e')), 'none');
      expect(tableAlignAt(v, v.indexOf('d'), v.indexOf('e') + 1), isNull);
      expect(tableAlignAt('No table.', 0, 0), isNull);
    });
  });

  group('lists in a cell', () {
    const String head = '| h | i |\n| - | - |\n';

    /// A row under a header, with `^` for the caret and `«»` around a selection.
    EditState row(String marked) {
      final String value = head + marked.replaceAll(RegExp('[\\^«»]'), '');
      final int caret = marked.indexOf('^');
      final int start = caret == -1 ? marked.indexOf('«') : caret;
      final int end = caret == -1 ? marked.indexOf('»') - 1 : caret;

      return EditState(value, head.length + start, head.length + end);
    }

    String list(MawyCommand command, String marked) {
      final EditState after = runCommand(command, row(marked));
      final String value = after.value;
      final String shown = after.start == after.end
          ? '${value.substring(0, after.start)}^${value.substring(after.start)}'
          : '${value.substring(0, after.start)}«${value.substring(after.start, after.end)}»'
                '${value.substring(after.end)}';

      return shown.substring(head.length);
    }

    test(
      'writes a marker at the start of the line of the cell the caret is on, or takes it off',
      () {
        expect(list(MawyCommand.bulletList, '| a^ | x |'), '| - a^ | x |');
        expect(list(MawyCommand.taskList, '| a<br>^b | x |'), '| a<br>- [ ] ^b | x |');
        expect(list(MawyCommand.bulletList, '| - a^ | x |'), '| a^ | x |');
        expect(list(MawyCommand.orderedList, '| - a^ | x |'), '| 1. a^ | x |');
      },
    );

    test('gives a line with nothing on it a marker, set off from the pipe after it', () {
      expect(list(MawyCommand.bulletList, '|  ^| x |'), '| - ^ | x |');
      expect(list(MawyCommand.orderedList, '| 1. a<br>^ | x |'), '| 1. a<br>2. ^ | x |');
    });

    test('numbers the lines a selection covers, again in every cell', () {
      expect(
        list(MawyCommand.orderedList, '| «a<br><br>b | x» |'),
        '| 1. «a<br><br>2. b | 1. x» |',
      );
    });

    test('gives a row written without its outer pipes the one a marker would take', () {
      expect(list(MawyCommand.bulletList, 'a^ | x'), '| - a^ | x');
    });

    test(
      'nests the item on a line of a cell with Tab, and leaves the rest of a table to indent',
      () {
        String nested(String marked, {bool out = false}) {
          final EditState after = indent(row(marked), out: out);

          return '${after.value.substring(0, after.start)}^${after.value.substring(after.start)}'
              .substring(head.length);
        }

        expect(nested('| - a<br>- b^ | x |'), '| - a<br>  - b^ | x |');
        expect(nested('| - a<br>  - b^ | x |', out: true), '| - a<br>- b^ | x |');
        expect(nested('| - a^<br>- b | x |'), '| - a^<br>- b | x |');
        expect(nested('| a^ | x |'), '| a  ^ | x |');
      },
    );

    test('sees the list the lines of a cell are in', () {
      expect(commandActive(MawyCommand.orderedList, row('| 1. a<br>2. b^ | x |')), isTrue);
      expect(commandActive(MawyCommand.bulletList, row('| 1. a<br>2. b^ | x |')), isFalse);
      expect(commandActive(MawyCommand.bulletList, row('| a^ | - x |')), isFalse);
    });
  });

  group('blocks', () {
    test('fences the line a caret is on with the caret inside, and unfences from inside', () {
      expect(run(MawyCommand.codeBlock, 'co|de'), '```\nco|de\n```');
      expect(run(MawyCommand.codeBlock, 'Above.\n\n|'), 'Above.\n\n```\n|\n```');
      expect(run(MawyCommand.codeBlock, '```ts\none\ntw|o\n```'), 'one\ntw|o');
      expect(
        run(MawyCommand.codeBlock, 'Above.\n\n```\n|\n```\n\nBelow.'),
        'Above.\n\n|\n\nBelow.',
      );
      expect(run(MawyCommand.codeBlock, '- ```\n  co|de\n  ```'), '- co|de');
    });
  });

  group('what is already in force', () {
    bool active(MawyCommand command, String marked) => commandActive(command, at(marked));

    test('sees a wrap from either side of the selection', () {
      expect(active(MawyCommand.bold, 'a «**b**» c'), isTrue);
      expect(active(MawyCommand.bold, 'a **«b»** c'), isTrue);
      expect(active(MawyCommand.bold, 'a «b» c'), isFalse);
    });

    test('does not see a wrap in a selection too short to hold one', () {
      // The markers have to be inside the selection *and* have something
      // between them, or `«**»` reads as bold with nothing in it.
      expect(active(MawyCommand.bold, 'a «**» c'), isFalse);
      expect(active(MawyCommand.code, 'a «`» c'), isFalse);
    });

    test('sees a code block from anywhere inside it', () {
      expect(active(MawyCommand.codeBlock, '```\nco|de\n```'), isTrue);
      expect(active(MawyCommand.codeBlock, 'co|de'), isFalse);
      expect(active(MawyCommand.codeBlock, '    co|de'), isFalse);
    });

    test('sees a line marker only when every line has it', () {
      expect(active(MawyCommand.bulletList, '«- a\n- b»'), isTrue);
      expect(active(MawyCommand.bulletList, '«- a\nb»'), isFalse);
      expect(active(MawyCommand.heading2, '## a|'), isTrue);
      expect(active(MawyCommand.heading1, '## a|'), isFalse);
    });

    test('reads past the blank lines and says no about a selection of them', () {
      expect(active(MawyCommand.heading2, '«## a\n\n## b»'), isTrue);
      expect(active(MawyCommand.heading2, '«\n\n»'), isFalse);
    });
  });

  /// Inside a code block, where everything is the characters it is and nothing
  /// is formatting. See [commandWorks].
  group('a caret in a code block', () {
    bool active(MawyCommand command, String marked) => commandActive(command, at(marked));

    test('leaves the document alone whatever command is run', () {
      expect(run(MawyCommand.quote, '```\n> co|de\n```'), '```\n> co|de\n```');
      expect(run(MawyCommand.bold, '```\n«code»\n```'), '```\n«code»\n```');
      expect(run(MawyCommand.heading1, '```\nco|de\n```'), '```\nco|de\n```');
      expect(run(MawyCommand.bulletList, '```\nco|de\n```'), '```\nco|de\n```');
      expect(run(MawyCommand.rule, '```\nco|de\n```'), '```\nco|de\n```');
    });

    test('still takes the block off, which is the way out of one', () {
      expect(run(MawyCommand.codeBlock, '```\nco|de\n```'), 'co|de');
    });

    test('reads no marker in there as formatting', () {
      // The very thing a reader sees: typing a `>` in code drew the quote
      // button pressed.
      expect(active(MawyCommand.quote, '```\n> co|de\n```'), isFalse);
      expect(active(MawyCommand.heading1, '```\n# co|de\n```'), isFalse);
      expect(active(MawyCommand.bulletList, '```\n- co|de\n```'), isFalse);
      expect(active(MawyCommand.bold, '```\n**«a»**\n```'), isFalse);
      expect(headingActive(at('```\n# co|de\n```'), 1), isFalse);
      // And the same markers outside a block are what they always were.
      expect(active(MawyCommand.quote, '> co|de'), isTrue);
      expect(headingActive(at('# co|de'), 1), isTrue);
    });

    test('answers for a fence a document never closed the same way', () {
      expect(active(MawyCommand.quote, '```\n> co|de'), isFalse);
    });
  });

  group('Enter, on a quoted line', () {
    String? enter(String marked) {
      final EditState? next = carryQuote(at(marked));

      return next == null ? null : show(next);
    }

    test('carries the marker down the way a list carries a bullet', () {
      expect(enter('> one|'), '> one\n> |');
      expect(enter('> > deep|'), '> > deep\n> > |');
      expect(enter('> o|ne'), '> o\n> |ne');
      expect(enter('> |one'), '> \n> |one');
      expect(enter('words|'), isNull);
    });

    test('gives the marker up on an empty quoted line, parted from the quotation', () {
      expect(enter('> one\n> |'), '> one\n\n|');
      expect(enter('> |'), '|');
    });

    test('carries a list inside a quotation as a list', () {
      expect(enter('> - one|'), '> - one\n> - |');
      expect(enter('> 1. one|'), '> 1. one\n> 2. |');
      expect(enter('> - |'), '> |');
    });

    test('leaves a `>` in a code block alone, unless the block is in the quotation', () {
      expect(enter('```\n> code|\n```'), isNull);
      expect(enter('> ```\n> code|\n> ```'), '> ```\n> code\n> |\n> ```');
    });
  });

  group('Enter, inside a list', () {
    String? enter(String marked) {
      final EditState? next = continueList(at(marked));

      return next == null ? null : show(next);
    }

    test('carries a bullet down, and counts an ordered list on', () {
      expect(enter('- one|'), '- one\n- |');
      expect(enter('1. one|'), '1. one\n2. |');
      expect(enter('  9) nine|'), '  9) nine\n  10) |');
    });

    test('carries an unticked box down, never a ticked one', () {
      expect(enter('- [x] done|'), '- [x] done\n- [ ] |');
    });

    test('takes the marker away when the item is still empty, and parts it from the list', () {
      // A blank line between, or the letter typed where the bullet was is the
      // last item's lazy continuation and the next `Enter` carries the marker
      // back down. See `_partedFrom`.
      expect(enter('- one\n- |'), '- one\n\n|');
      expect(enter('- |'), '|');
      // Nothing to be parted from, and nothing that would make a third line
      // ending in a row.
      expect(enter('\n- |'), '\n|');
      expect(enter('- one\n- |\n- two'), '- one\n|\n- two');
    });

    test('pushes an item down from in front of its words rather than giving its marker up', () {
      // What is before the caret is all the marker there is, and the words after
      // it are what makes it an item.
      expect(enter('- |one\n- two'), '- \n- |one\n- two');
      expect(enter('1. |one'), '1. \n2. |one');
      expect(enter('- |'), '|');
    });

    // CommonMark reads only a list's first number, so `1.`, `2.`, `3.`, `3.` is
    // drawn counting right and reads wrong in the file, which is read as a
    // file as often as it is drawn.
    test('counts the numbers under an item it writes on, as far as they counted on before', () {
      String? both(String marked) {
        final EditState? next = continueList(at(marked)) ?? carryQuote(at(marked));

        return next == null ? null : show(next);
      }

      expect(both('1. one\n2. two|\n3. three\n4. four'), '1. one\n2. two\n3. |\n4. three\n5. four');
      expect(both('1. one\n2. |two\n3. three'), '1. one\n2. \n3. |two\n4. three');
      // Through the blank lines of a loose list, and inside a quotation.
      expect(both('1. a|\n\n2. b'), '1. a\n2. |\n\n3. b');
      expect(both('> 1. a|\n> 2. b'), '> 1. a\n> 2. |\n> 3. b');
      // A list written all in ones is written that way on purpose.
      expect(both('1. a|\n1. b'), '1. a\n2. |\n1. b');
      // Another kind of list, even another delimiter, is another list.
      expect(both('1. a|\n2) b'), '1. a\n2. |\n2) b');
      // A number a digit longer takes the item's own lines along with its words.
      expect(both('9. |nine\n   - inside\n10. ten'), '9. \n10. |nine\n    - inside\n11. ten');
    });

    test('counts the numbers under an item it gives up back to where it stopped', () {
      String? both(String marked) {
        final EditState? next = continueList(at(marked)) ?? carryQuote(at(marked));

        return next == null ? null : show(next);
      }

      expect(both('1. one\n2. |\n3. two'), '1. one\n|\n2. two');
      expect(both('1. |\n2. one'), '|\n1. one');
      expect(both('> 1. one\n> 2. |\n> 3. two'), '> 1. one\n> |\n> 2. two');
    });

    test('counts a list on from an item of it, and leaves anything else alone', () {
      expect(renumbered('1. a\n3. b\n4. c', 0, 2), '1. a\n2. b\n3. c');
      expect(renumbered('- a\n- b', 0, 2), '- a\n- b');
      // Not the start of an item.
      expect(renumbered('1. a\n3. b', 1, 2), '1. a\n3. b');
    });

    test('carries a definition marker down only where the parser reads one', () {
      expect(enter('Apple\n: A fruit.|'), 'Apple\n: A fruit.\n: |');
      expect(continueList(at('Apple\n: A fruit.|'), definitionLists: false), isNull);
      expect(show(continueList(at('- one|'), definitionLists: false)!), '- one\n- |');
    });

    test('leaves a quoted line under an item to the quotation', () {
      // The line is the quotation's rather than the item's words run on, so the
      // marker `Enter` carries down is the quotation's. What this says is that
      // the list does not answer first.
      expect(continueList(at('- aa\n  > bb|')), isNull);
      // A line of the item's own words still carries the bullet down.
      expect(enter('- aa\n  bb|'), '- aa\n  bb\n- |');
      // And a line that opens an item is the item's, whatever it goes on with.
      expect(enter('- > aa|'), '- > aa\n- |');
    });

    test('carries the marker down from the line an item runs on over', () {
      expect(enter('- one\n- two  \n  more|\n\nAfter.'), '- one\n- two  \n  more\n- |\n\nAfter.');
      expect(enter('1. one\n   more|'), '1. one\n   more\n2. |');
      expect(enter('- one\n  - two\n    more|'), '- one\n  - two\n    more\n  - |');
      expect(enter('- one\n\n  ```\n  code|\n  ```'), isNull);
    });

    test('says nothing about a line that is not a list item', () {
      expect(enter('just text|'), isNull);
      expect(enter('- one «two»'), isNull);
    });
  });

  /// Two spaces rather than four, and that is a Markdown fact rather than a
  /// taste: four spaces under a list that has ended is an indented code block,
  /// and two is what every nested item already written is indented by.
  group('indenting', () {
    String tab(String marked, {bool out = false}) => show(indent(at(marked), out: out));

    test('puts the indentation in where the caret is, with nothing selected', () {
      expect(tab('one|'), 'one  |');
      expect(tab('o|ne'), 'o  |ne');
    });

    test('moves the lines a selection touches rather than replacing it', () {
      expect(tab('«one»'), '«  one»');
      expect(tab('- one\n«- two\n- three»'), '- one\n«  - two\n  - three»');
    });

    test('takes a tab or up to two spaces off, going the other way', () {
      expect(tab('«  one»', out: true), '«one»');
      expect(tab('« one»', out: true), '«one»');
      expect(tab('«\tone»', out: true), '«one»');
    });

    test('outdents from a caret too, because there is nothing else it could mean', () {
      expect(tab('  one|', out: true), 'one|');
    });

    test('makes a list item an item of the one above it, and back', () {
      expect(tab('- one\n- tw|o'), '- one\n  - tw|o');
      expect(tab('- one\n  - tw|o', out: true), '- one\n- tw|o');
      expect(tab('1. one\n2. tw|o'), '1. one\n   1. tw|o');
      expect(tab('1. one\n   1. tw|o', out: true), '1. one\n2. tw|o');
    });

    test('counts a list an item joins on from its last number', () {
      expect(tab('1. one\n   1. a\n   2. b\n2. tw|o'), '1. one\n   1. a\n   2. b\n   3. tw|o');
    });

    test('takes what an item holds with it', () {
      expect(
        tab('- one\n- tw|o\n  more\n  - three\n- four'),
        '- one\n  - tw|o\n    more\n    - three\n- four',
      );
      expect(tab('- one\n- two\n  mo|re'), '- one\n  - two\n    mo|re');
    });

    test('leaves the first item of a list where it is, and an outermost item too', () {
      expect(tab('- on|e\n- two'), '- on|e\n- two');
      expect(tab('Words.\n\n- on|e'), 'Words.\n\n- on|e');
      expect(tab('- one\n  mo|re', out: true), '- one\n  mo|re');
    });
  });

  /// A list's shape, kept as a keystroke lands under it.
  ///
  /// `'- a\n|'` is the document and the caret before the keystroke, and the
  /// letter typed there is an `x`, which is what the parity corpus types too.
  group('a keystroke on a line under a list', () {
    String? typed(String marked, [String letter = 'x']) {
      final int at = marked.indexOf('|');
      final String was = marked.replaceFirst('|', '');
      final String value = was.substring(0, at) + letter + was.substring(at);
      final ({String value, int caret})? kept = keptList(was, at, value, at + letter.length);

      return kept == null
          ? null
          : '${kept.value.substring(0, kept.caret)}|${kept.value.substring(kept.caret)}';
    }

    test('parts the line a given-up bullet left from the list above it', () {
      // The way out of the middle of a list: `Enter` on the empty item cannot
      // write the blank line that would part the caret from the two items
      // either side, so the first letter typed there writes it.
      expect(typed('- a\n|\n- b'), '- a\n\nx|\n- b');
      expect(typed('- a\n|\n- b', '한'), '- a\n\n한|\n- b');
    });

    test('parts a line that was an item until a letter was typed after its marker', () {
      expect(typed('- a\n-|'), '- a\n\n-x|');
    });

    test('leaves a line the parser already reads as its own paragraph', () {
      expect(typed('- a\n\n|'), isNull);
      expect(typed('- a\n\n|\n\n- b'), isNull);
      expect(typed('- a\n\n  |\n- b'), isNull);
    });

    test('leaves a line with nothing above it, and a document with no list in it', () {
      expect(typed('Words.\n|'), isNull);
      expect(typed('|'), isNull);
    });

    test('takes the blank line off a marker typed under a list, so it joins that list', () {
      expect(typed('- a\n\n|', '- '), '- a\n- |');
    });
  });

  group('one space and one blank line', () {
    /// `'a |b'` is the document as the keystroke would leave it, with the caret.
    MawyCrowding? after(String marked) =>
        crowdedBy(marked.replaceFirst('|', ''), marked.indexOf('|'));

    test('refuses a second space in a row, and nothing less', () {
      expect(after('one |two'), isNull);
      expect(after('one  |two'), MawyCrowding.space);
      expect(after('one | two'), MawyCrowding.space);
      expect(after('one   |two'), MawyCrowding.space);
      // Markdown throws away the whitespace at the end of a line, so two spaces
      // there are as invisible as two between words.
      expect(after('one  |'), MawyCrowding.space);
    });

    test('leaves the whitespace a line opens with alone', () {
      expect(after('- one\n    |- two'), isNull);
      expect(after('  |  code'), isNull);
    });

    test('refuses a second blank line in a row, and nothing less', () {
      expect(after('one\n|two'), isNull);
      expect(after('one\n\n|two'), isNull);
      expect(after('one\n\n\n|two'), MawyCrowding.breaks);
      expect(after('one\n\n|'), isNull);
      expect(after('one\n\n\n|'), MawyCrowding.breaks);
    });

    test('leaves code, raw HTML and a table alone', () {
      expect(after('```\ncode  |\n```'), isNull);
      expect(after('```\ncode\n\n\n|\n```'), isNull);
      expect(after('<div>\n  a  |b\n</div>'), isNull);
      expect(after('| a |  |\n| --- | --- |'), isNull);
    });

    test('steps the caret over the character in front of it rather than refusing', () {
      expect(steppedOver(at('one| two'), ' '), 4);
      // Past the space, nothing is left to step over and the press is refused.
      expect(steppedOver(at('one |two'), ' '), isNull);
      expect(steppedOver(at('one  |'), ' '), isNull);

      // Down a run of blank lines a line at a time, and no further than the last.
      expect(steppedOver(at('one|\n\ntwo'), '\n'), 4);
      expect(steppedOver(at('one\n|\ntwo'), '\n'), 5);
      expect(steppedOver(at('one\n\n|two'), '\n'), isNull);
      expect(steppedOver(at('one\n\n|'), '\n'), isNull);
    });

    test('steps over only the character the key writes, and only for a caret', () {
      expect(steppedOver(at('one|\n\ntwo'), ' '), isNull);
      expect(steppedOver(at('one| two'), '\n'), isNull);
      expect(steppedOver(at('on«e» two'), ' '), isNull);
    });
  });

  group('a list or a quotation taken off', () {
    test('sets a line taken out of the middle apart from the rest', () {
      // Straight under an item, a line of words is that item's lazy
      // continuation, so the line taken out went up into the item above it.
      expect(run(MawyCommand.bulletList, '- one\n- t|wo\n- three'), '- one\n\nt|wo\n\n- three');
      expect(run(MawyCommand.bulletList, '- one\n- t|wo'), '- one\n\nt|wo');
      expect(
        run(MawyCommand.orderedList, '1. one\n2. t|wo\n3. three'),
        '1. one\n\nt|wo\n\n3. three',
      );
      expect(run(MawyCommand.taskList, '- [ ] a\n- [x] |b\n- [ ] c'), '- [ ] a\n\n|b\n\n- [ ] c');
      expect(run(MawyCommand.quote, '> a\n> |b\n> c'), '> a\n\n|b\n\n> c');
      // Where there is a blank line already, or nothing, nothing more is written.
      expect(run(MawyCommand.bulletList, '- o|ne\n\nAfter'), 'o|ne\n\nAfter');
    });

    test('makes each item of a list taken off a paragraph of its own', () {
      expect(run(MawyCommand.bulletList, '«- one\n- two\n- three»'), '«one\n\ntwo\n\nthree»');
      // A quotation's lines are one paragraph, and stay one.
      expect(run(MawyCommand.quote, '«> one\n> two»'), '«one\ntwo»');
    });
  });

  group('a hard break', () {
    String broken(String marked) => show(hardBreak(at(marked)));

    test('writes the two spaces a break is made of', () {
      expect(broken('one|two'), 'one  \n|two');
    });

    test(
      'writes a backslash on a line with nothing on it yet, so the key can be pressed again',
      () {
        // Two spaces on a line of their own are a blank line, which ends the
        // paragraph rather than breaking it.
        expect(broken('one  \n|'), 'one  \n\\\n|');
        expect(broken('one  \n\\\n|'), 'one  \n\\\n\\\n|');
        expect(broken('one\n|two'), 'one\n\\\n|two');
        expect(broken('> one  \n> |'), '> one  \n> \\\n> |');
        expect(broken('- a  \n  |'), '- a  \n  \\\n  |');
      },
    );

    test('opens the line it starts with what the containers write on every line', () {
      // Without the `>` the second line is only the first's lazy continuation:
      // drawn quoted, written as something else, and a `>` typed after it is a
      // second quotation rather than more of the first.
      expect(broken('> one|two'), '> one  \n> |two');
      expect(broken('> > deep|'), '> > deep  \n> > |');
      // A list item writes its marker once and indents the rest.
      expect(broken('- a|'), '- a  \n  |');
      expect(broken('1. a|'), '1. a  \n   |');
      expect(broken('> - a|'), '> - a  \n>   |');
    });

    test('writes a line ending inside a code block, where a character is itself', () {
      expect(broken('```\nco|de\n```'), '```\nco\n|de\n```');
      expect(broken('    co|de'), '    co\n|de');
      // The block's own line says what the prefix is, so a `> ` among the words
      // in there is code rather than a quotation.
      expect(broken('```\n> co|de\n```'), '```\n> co\n|de\n```');
      expect(broken('> ```\n> co|de\n> ```'), '> ```\n> co\n> |de\n> ```');
      expect(broken('- ```\n  co|de\n  ```'), '- ```\n  co\n  |de\n  ```');
    });

    test('writes a `<br>` in a table cell, whose row is one line of the file', () {
      // Written out rather than marked, because the caret's mark is the
      // character a table is made of.
      const String value = '| a | b |\n| --- | --- |';
      final EditState next = hardBreak(const EditState(value, 3, 3));

      expect(next.value, '| a<br> | b |\n| --- | --- |');
      expect(next.start, 7);
    });

    test('replaces what is selected', () {
      expect(broken('one «two» three'), 'one   \n| three');
    });
  });
}
