/// What a formatting command does to a document.
///
/// Pure functions over `{value, start, end}` and nothing else: no widget, no
/// event, no Flutter. That is what makes them testable at all — the alternative
/// is a test that has to build an editor to find out what Cmd+B does to a list
/// item — and it is what lets `tool/parity.dart` diff them against the React
/// package's, which is where this is from: `src/internal/commands.ts`, function
/// for function.
///
/// Every command is a *toggle*. Pressing Cmd+B on bold text unbolds it, which
/// sounds obvious and is the half people leave out.
library;

import 'dart:math' as math;

import 'package:mawy/src/markdown/ast.dart';
import 'package:mawy/src/markdown/parse.dart';
import 'package:mawy/src/markdown/parsed.dart';

/// A document and where the caret is in it.
class EditState {
  /// Creates a state.
  const EditState(this.value, this.start, this.end);

  /// The Markdown.
  final String value;

  /// Where the selection begins.
  final int start;

  /// Where it ends. The same as [start] for a caret.
  final int end;
}

/// One thing the toolbar can do.
enum MawyCommand {
  /// `**bold**`.
  bold,

  /// `_italic_`.
  italic,

  /// `~~struck through~~`.
  strikethrough,

  /// `` `code` ``.
  code,

  /// `[words](url)`.
  link,

  /// `![description](url)`.
  image,

  /// `# `.
  heading1,

  /// `## `.
  heading2,

  /// `### `.
  heading3,

  /// No heading at all.
  paragraph,

  /// `> `.
  quote,

  /// `- `.
  bulletList,

  /// `1. `.
  orderedList,

  /// `- [ ] `.
  taskList,

  /// A fenced block.
  codeBlock,

  /// `---`.
  rule,

  /// `[^1]` where the caret is, and `[^1]: ` at the end of the document.
  footnote,
}

/* -------------------------------------------------------------------------
 * Lines
 * ---------------------------------------------------------------------- */

/// The offsets of the first and last line the selection touches.
List<int> _lineRange(String value, int start, int end) {
  // `lastIndexOf` from before the beginning is an error here, and in JavaScript
  // it looks at the first character instead, so both halves ask only from inside.
  final int from = start <= 0 ? 0 : value.lastIndexOf('\n', start - 1) + 1;
  final int to = value.indexOf('\n', end > value.length ? value.length : end);

  return <int>[from, to == -1 ? value.length : to];
}

/// Every line the selection touches, rewritten.
///
/// The selection is put back around the whole of the rewritten block rather
/// than being tracked character by character. A command that changes the marker
/// on four lines has no honest answer for "where was the caret" anyway, and
/// leaving the block selected is what lets the next command act on the same
/// lines.
EditState _mapLines(EditState state, List<String> Function(List<String>) rewrite) {
  final List<int> span = _lineRange(state.value, state.start, state.end);
  final int from = span[0];
  final int to = span[1];
  final String before = state.value.substring(from, to);
  final String block = rewrite(before.split('\n')).join('\n');
  final String value = state.value.substring(0, from) + block + state.value.substring(to);

  // A caret, or a selection inside one line, is somewhere in the words rather
  // than around a block, and stays there: moved along by whatever the marker in
  // front of the words became. A caret selected into the whole line was typed
  // over by the next letter. A whole line selected stays selected, so the next
  // command acts on it too.
  if (!before.contains('\n') && !(state.start == from && state.end == to && from != to)) {
    return EditState(
      value,
      from + _shifted(before, block, state.start - from),
      from + _shifted(before, block, state.end - from),
    );
  }

  return EditState(value, from, from + block.length);
}

/// Where a place in a line is once only the front of the line has changed.
///
/// What the commands rewrite is a marker, and what comes after it is left as it
/// was, so the words the two lines end with are the same words. A place in them
/// moves by however much longer the front became; a place in the old marker is
/// at the end of the new one.
int _shifted(String was, String now, int at) {
  int same = 0;

  while (same < was.length &&
      same < now.length &&
      was[was.length - 1 - same] == now[now.length - 1 - same]) {
    same += 1;
  }

  final int old = was.length - same;
  final int fresh = now.length - same;

  return at <= old ? fresh : at + fresh - old;
}

final RegExp _indent = RegExp(r'^[ \t]*');

/// The indentation a line opens with, so a marker goes after it and not before.
String _indentOf(String line) => _indent.firstMatch(line)?.group(0) ?? '';

const String _quote = 'quote';
const String _bulletList = 'bulletList';
const String _taskList = 'taskList';
const String _orderedList = 'orderedList';
const String _heading = 'heading';

final Map<String, RegExp> _markers = <String, RegExp>{
  _quote: RegExp(r'^[ \t]*> ?'),
  _bulletList: RegExp(r'^[ \t]*[-*+] (?!\[[ xX]\] )'),
  _taskList: RegExp(r'^[ \t]*[-*+] \[[ xX]\] '),
  _orderedList: RegExp(r'^[ \t]*\d{1,9}[.)] '),
  _heading: RegExp(r'^[ \t]*#{1,6} '),
};

/// Every marker off the front of a line, so one command can replace another.
String _bare(String line) {
  String out = line;

  for (final RegExp pattern in _markers.values) {
    out = out.replaceFirst(pattern, _indentOf(out));
  }

  return out;
}

/// A marker put on the front of every line the selection touches, or taken off.
///
/// [blanks] says whether a line with nothing on it takes one too, and the two
/// answers are not a preference. A quotation has to write its marker on the
/// blank line between its paragraphs, or what was one quotation with a break in
/// it becomes two quotations. A list must not: a bullet with nothing after it
/// is an empty item somebody has to go back and delete, which is what quoting
/// two paragraphs as a list used to leave behind — and what [_toggleOrdered]
/// beside this has always got right.
EditState _togglePrefix(EditState state, String kind, String prefix, {required bool blanks}) {
  bool off = false;

  EditState write(EditState from) => _mapLines(from, (List<String> lines) {
    final List<String> content = lines.where((String line) => line.trim().isNotEmpty).toList();
    final bool on =
        content.isNotEmpty && content.every((String line) => _markers[kind]!.hasMatch(line));

    off = on;

    // Each item a paragraph of its own. A quotation's lines are one paragraph
    // already, and stay one.
    if (on) {
      final List<String> stripped = lines.map(_bare).toList();

      return blanks ? stripped : _paragraphs(stripped);
    }

    return lines.map((String line) {
      if (line.trim().isEmpty) {
        // A line of its own is where the caret is, and a marker is what was
        // asked for there — the empty item or quotation the next words go in.
        // Among other lines it is the marker without the space after it, there
        // being nothing for the space to be in front of.
        return lines.length == 1
            ? _indentOf(line) + prefix
            : blanks
            ? _indentOf(line) + prefix.trimRight()
            : line;
      }

      return _indentOf(line) + prefix + _bare(line).trimLeft();
    }).toList();
  });

  final EditState after = write(state);

  if (off) {
    return _setApart(state, after);
  }

  return kind == _quote
      ? after
      : _listedUnder(state, after, (EditState joined, int? _) => write(joined));
}

/// Lines that were list items, each made a paragraph of its own.
///
/// Without the marker, two items one under the other are two lines of one
/// paragraph, and a list taken off three items drew one line of words. A blank
/// line goes between any two that have words on them.
List<String> _paragraphs(List<String> lines) {
  final List<String> out = <String>[];

  for (final String line in lines) {
    if (line.trim().isNotEmpty && out.isNotEmpty && out.last.trim().isNotEmpty) {
      out.add('');
    }

    out.add(line);
  }

  return out;
}

/// The lines a list or a quotation was just taken off, set apart from the lines
/// either side of them.
///
/// A line of words straight under a list item or a quoted line is that block's
/// lazy continuation to CommonMark, so an item taken out of the middle of a list
/// went up into the item above and was drawn on the end of its words. A blank
/// line either side makes it the paragraph of its own it was meant to be, and
/// leaves what is above and below it the list it was. Where the line beside it
/// is blank already, or there is none, nothing is written.
EditState _setApart(EditState state, EditState after) {
  final List<int> span = _lineRange(state.value, state.start, state.end);
  final int from = span[0];
  final String value = after.value;
  final int stop = span[1] + value.length - state.value.length;
  final int head = from >= 2 ? value.lastIndexOf('\n', from - 2) + 1 : 0;
  final int tail = stop < value.length ? value.indexOf('\n', stop + 1) : -1;
  final bool above = from > 0 && value.substring(head, from - 1).trim().isNotEmpty;
  final bool below =
      stop < value.length &&
      value.substring(stop + 1, tail == -1 ? value.length : tail).trim().isNotEmpty;
  final int shift = above ? 1 : 0;

  return EditState(
    value.substring(0, from) +
        (above ? '\n' : '') +
        value.substring(from, stop) +
        (below ? '\n' : '') +
        value.substring(stop),
    after.start + shift,
    after.end + shift,
  );
}

/// A numbered list over every line the selection touches, or off it. The items
/// are counted from one, or from one more than the item above them where they
/// carry a list on. See [_listedUnder].
EditState _toggleOrdered(EditState state) {
  bool off = false;

  EditState write(EditState from, [int first = 1]) => _mapLines(from, (List<String> lines) {
    final List<String> content = lines.where((String line) => line.trim().isNotEmpty).toList();
    final bool on =
        content.isNotEmpty &&
        content.every((String line) => _markers[_orderedList]!.hasMatch(line));
    int number = first - 1;

    off = on;

    if (on) {
      return _paragraphs(lines.map(_bare).toList());
    }

    return lines.map((String line) {
      // Blank lines inside the block keep their place and do not take a
      // number, and a blank line on its own is the first item, still to be
      // written.
      if (line.trim().isEmpty) {
        return lines.length == 1 ? '${_indentOf(line)}$first. ' : line;
      }

      number += 1;

      return '${_indentOf(line)}$number. ${_bare(line).trimLeft()}';
    }).toList();
  });

  final EditState after = write(state);

  if (off) {
    return _setApart(state, after);
  }

  return _listedUnder(
    state,
    after,
    (EditState joined, int? above) => write(joined, (above ?? 0) + 1),
  );
}

/// Lines just made list items, carried on from the list above them where the
/// blank line between made the two one loose list.
///
/// A marker written a blank line under an item that it continues is more of
/// that list to CommonMark, and one blank line between two of its items makes
/// the whole list loose: every item a paragraph, further from the next, and a
/// task's box on the line over its words. The list button on the paragraph a
/// list was left for did that, where typing the marker there carries the list
/// on. The blank lines go where the list above was a tight one and what is
/// left is still one, and the lines are written again under it, so that
/// numbers count on from the item above rather than starting over at one.
///
/// A list that was loose already, such as an item already in it being made a
/// task, is the author's and is left loose.
EditState _listedUnder(
  EditState state,
  EditState after,
  EditState Function(EditState joined, int? above) write,
) {
  final int from = _lineRange(state.value, state.start, state.end)[0];
  final int stop = after.value.indexOf('\n', from);
  final String first = after.value.substring(from, stop == -1 ? after.value.length : stop);
  final MdDocument read = documentOf(after.value);
  final List<MdNode> blocks = <MdNode>[...read.root.children, ...read.footnotes];
  ({MdList list, int index})? place;

  // An item starts at its marker, or at the start of its line where the spaces
  // in front of the marker are its own rather than those of an item it is in.
  for (int at = from + _indentOf(first).length; at >= from && place == null; at -= 1) {
    place = itemIn(blocks, at);
  }

  if (place == null || place.index == 0 || !place.list.loose) {
    return after;
  }

  // Everything above the first line is what it was, so an offset there is the
  // same offset in the document before the edit.
  final MdListItem above = place.list.children[place.index - 1];
  final int close = state.value.indexOf('\n', above.range.end);

  if (close == -1 || close + 1 >= from || state.value.substring(close, from).trim().isNotEmpty) {
    return after;
  }

  final MdDocument was = documentOf(state.value);
  final ({MdList list, int index})? before = itemIn(<MdNode>[
    ...was.root.children,
    ...was.footnotes,
  ], above.range.start);

  if (before == null || before.list.loose) {
    return after;
  }

  final int gone = from - close - 1;
  final EditState next = write(
    EditState(
      state.value.substring(0, close + 1) + state.value.substring(from),
      state.start - gone,
      state.end - gone,
    ),
    place.list.ordered ? ordinalOf(after.value, above) : null,
  );
  final MdDocument now = documentOf(next.value);
  final ({MdList list, int index})? joined = itemIn(<MdNode>[
    ...now.root.children,
    ...now.footnotes,
  ], above.range.start);

  return joined != null && !joined.list.loose ? next : after;
}

/// A heading of this depth over every line the selection touches, or off it.
///
/// Whether it is already on is read from the lines with something on them, the
/// way it is for every other marker: a blank line is not a heading that failed
/// to be one, and counting it as a line that did not match made a selection
/// with a paragraph break in it impossible to toggle off. A blank line is left
/// alone on the way in, too — `# ` on its own is a heading with nothing in it.
/// A heading of [depth] over every line the selection touches, or off it, for
/// any of the six. [runCommand] reaches the first three and body text through
/// this; an editor told to offer other levels calls it directly.
EditState toggleHeading(EditState state, int depth) {
  // A heading is a block, and a cell of a table holds none. See [_blockCommands].
  // Nor is a `#` in a code block a heading. See [commandWorks].
  if (_inTable(state) || _inCode(state)) {
    return state;
  }

  final String hashes = '#' * depth;
  final RegExp already = RegExp('^[ \\t]*$hashes ');

  return _mapLines(state, (List<String> lines) {
    final List<String> content = lines.where((String line) => line.trim().isNotEmpty).toList();
    final bool on = content.isNotEmpty && content.every((String line) => already.hasMatch(line));

    return lines.map((String line) {
      if (on || depth == 0) {
        return _bare(line);
      }

      return line.trim().isNotEmpty
          ? '${_indentOf(line)}$hashes ${_bare(line).trimLeft()}'
          : lines.length == 1
          ? '${_indentOf(line)}$hashes '
          : line;
    }).toList();
  });
}

/* -------------------------------------------------------------------------
 * Wrapping
 * ---------------------------------------------------------------------- */

/// A marker put around the selection, or taken back off it.
///
/// Both sides of "already wrapped" are checked: the markers may be inside the
/// selection, because the reader selected them, or outside it, because they
/// double-tapped the word between them. Only the second is ever thought of.
///
/// Inside a run of the same formatting it comes off instead, which is what the
/// button being drawn pressed there promises. A caret among the run's words
/// takes the whole run off. Some of its words selected take the formatting off
/// those and leave the rest in it, as two runs either side; the whole of them
/// selected takes it off all of them. A caret was given a pair of markers of
/// its own, and in a code span that is a second span in the middle of the
/// first. See [formattedRun].
///
/// Put on, the markers go around the words and not around the spaces either
/// side of them: a run of formatting cannot open before a space or close after
/// one, so `** bold**` is two asterisks and a word. Italic is written with `*`
/// where a letter or a digit is beside it, because `_` inside a word is not
/// emphasis. It is the React package's `toggleWrap`, and the parity check
/// compares the two.
EditState _toggleWrap(EditState state, MawyCommand command, String marker) {
  final String value = state.value;
  final int start = state.start;
  final int end = state.end;
  final String selected = value.substring(start, end);
  final int width = marker.length;
  final MawyRun? run = formattedRun(value, start, end, command);

  if (run != null && !(start == run.range.start && end == run.range.end)) {
    return _unwrapped(value, start, end, run);
  }

  if (selected.length >= width * 2 && selected.startsWith(marker) && selected.endsWith(marker)) {
    final String inner = selected.substring(width, selected.length - width);

    return EditState(
      value.substring(0, start) + inner + value.substring(end),
      start,
      start + inner.length,
    );
  }

  if (_slice(value, start - width, start) == marker && _slice(value, end, end + width) == marker) {
    return EditState(
      value.substring(0, start - width) + selected + value.substring(end + width),
      start - width,
      end - width,
    );
  }

  final String words = selected.trim();
  final int from = words.isEmpty ? start : start + (selected.length - selected.trimLeft().length);
  final int to = words.isEmpty ? end : from + words.length;
  final String mark =
      marker == '_' &&
          (_wordy.hasMatch(_slice(value, from - 1, from)) ||
              _wordy.hasMatch(_slice(value, to, to + 1)))
      ? '*'
      : marker;

  return EditState(
    value.substring(0, from) + mark + value.substring(from, to) + mark + value.substring(to),
    // An empty selection leaves the caret between the two markers, ready to
    // type; a real one stays around the words it was around.
    from + width,
    to + width,
  );
}

/// A letter or a digit, which `_` beside it is a character of the word rather
/// than emphasis.
final RegExp _wordy = RegExp(r'[\p{L}\p{N}]', unicode: true);

/// A run of one kind of formatting: where it is written, and where its words
/// are.
class MawyRun {
  /// Creates a run.
  const MawyRun(this.range, this.start, this.end);

  /// Where it is written, markers and all.
  final MdRange range;

  /// Where its words start.
  final int start;

  /// Where its words end.
  final int end;
}

/// Whether a node is the one a wrapping command writes.
bool _writes(MawyCommand command, MdNode node) => switch (command) {
  MawyCommand.bold => node is MdStrong,
  MawyCommand.italic => node is MdEmphasis,
  MawyCommand.strikethrough => node is MdDelete,
  MawyCommand.code => node is MdInlineCode,
  _ => false,
};

/// Everything a node holds, of every kind of node that holds anything.
List<MdNode> _held(MdNode node) => switch (node) {
  MdRoot() => node.children,
  MdHeading() => node.children,
  MdParagraph() => node.children,
  MdBlockquote() => node.children,
  MdList() => node.children,
  MdListItem() => node.children,
  MdTable() => node.children,
  MdTableRow() => node.children,
  MdTableCell() => node.children,
  MdDefinitionList() => node.children,
  MdDefinitionTerm() => node.children,
  MdDefinitionDescription() => node.children,
  MdFootnoteDefinition() => node.children,
  MdEmphasis() => node.children,
  MdStrong() => node.children,
  MdDelete() => node.children,
  MdLink() => node.children,
  MdContainerDirective() => node.children,
  MdLeafDirective() => node.children,
  MdTextDirective() => node.children,
  _ => const <MdNode>[],
};

/// The innermost run of a command's formatting whose words hold the selection,
/// or `null`.
///
/// A caret anywhere among the words or at either end of them; a selection
/// inside them, or the run itself with its markers. Read out of the parse
/// rather than off the characters beside the selection, which said a bold word
/// was bold only where the selection ended exactly at its markers.
///
/// Where the words start is counted off the markers in front of them, which is
/// the run of the same character the node opens with: two for bold, one for
/// italic, and all of them for strikethrough and code, whose runs can be
/// longer. It is the React package's `formattedRun`.
MawyRun? formattedRun(String value, int start, int end, MawyCommand command) {
  if (!_wraps.contains(command) || !RegExp('[*_~`]').hasMatch(value)) {
    return null;
  }

  final MdDocument document = documentOf(value);
  MawyRun? found;

  void walk(List<MdNode> nodes) {
    for (final MdNode node in nodes) {
      if (start < node.range.start || end > node.range.end) {
        continue;
      }

      if (_writes(command, node)) {
        final String character = value[node.range.start];
        int width = 0;

        while (width < (node.range.end - node.range.start) / 2 &&
            value[node.range.start + width] == character &&
            (node is! MdStrong || width < 2) &&
            (node is! MdEmphasis || width < 1)) {
          width += 1;
        }

        final MawyRun run = MawyRun(node.range, node.range.start + width, node.range.end - width);

        if ((start >= run.start && end <= run.end) ||
            (start == node.range.start && end == node.range.end)) {
          found = run;
        }
      }

      walk(_held(node));
    }
  }

  walk(<MdNode>[...document.root.children, ...document.footnotes]);

  return found;
}

/// The commands that wrap the words they are run over.
const Set<MawyCommand> _wraps = <MawyCommand>{
  MawyCommand.bold,
  MawyCommand.italic,
  MawyCommand.strikethrough,
  MawyCommand.code,
};

/// A run's formatting taken off what is selected of it: off the whole run for a
/// caret or for all of its words, and off the words selected otherwise, with
/// the rest left formatted either side. See [_toggleWrap].
EditState _unwrapped(String value, int start, int end, MawyRun run) {
  final String opening = value.substring(run.range.start, run.start);
  final String closing = value.substring(run.end, run.range.end);

  if (start == end || (start == run.start && end == run.end)) {
    final String words = value.substring(run.start, run.end);
    int at(int place) =>
        math.min(math.max(place - opening.length, run.range.start), run.range.start + words.length);

    return EditState(
      value.substring(0, run.range.start) + words + value.substring(run.range.end),
      at(start),
      at(end),
    );
  }

  // `_` beside a letter is not emphasis, and the two halves now have one.
  final String open = opening.replaceAll('_', '*');
  final String close = closing.replaceAll('_', '*');
  final String before = value.substring(run.start, start);
  final String after = value.substring(end, run.end);
  final String head = before.trimRight();
  final String tail = after.trimLeft();
  final String left = (head.isNotEmpty ? open + head + close : '') + before.substring(head.length);
  final String right =
      after.substring(0, after.length - tail.length) + (tail.isNotEmpty ? open + tail + close : '');
  final int from = run.range.start + left.length;

  return EditState(
    value.substring(0, run.range.start) +
        left +
        value.substring(start, end) +
        right +
        value.substring(run.range.end),
    from,
    from + end - start,
  );
}

/// `String.substring` with JavaScript's manners about the ends.
String _slice(String value, int from, int to) {
  final int a = from < 0 ? 0 : (from > value.length ? value.length : from);
  final int b = to < a ? a : (to > value.length ? value.length : to);

  return value.substring(a, b);
}

/* -------------------------------------------------------------------------
 * Links, code blocks and rules
 * ---------------------------------------------------------------------- */

final RegExp _looksLikeUrl = RegExp(r'^(?:https?://|mailto:|/|\./|#)\S*$');

/// A link, or an image, which is a link written with a `!` in front of it.
///
/// The same command twice over rather than two of them, because the only
/// difference between what they write is that one character — and the halves
/// mean the same things: a URL selected becomes the destination, and anything
/// else becomes the words, or the description a reader who cannot see the
/// image is given.
EditState _insertLink(EditState state, {required bool image}) {
  final String value = state.value;
  final int start = state.start;
  final int end = state.end;
  final String selected = value.substring(start, end);
  final bool isUrl = _looksLikeUrl.hasMatch(selected.trim());

  final String mark = image ? '!' : '';
  final String label = isUrl ? '' : selected;
  final String url = isUrl ? selected.trim() : 'url';
  final String text = '$mark[$label]($url)';
  // Whichever half is the placeholder is what comes out selected, so the next
  // thing typed replaces it.
  final int at = start + mark.length + (isUrl ? 1 : label.length + 3);

  return EditState(
    value.substring(0, start) + text + value.substring(end),
    at,
    isUrl ? at : at + url.length,
  );
}

final RegExp _fenceLine = RegExp(r'^ {0,3}```');

/// A fence put around the lines the selection touches, or taken off the fenced
/// block the caret is in.
///
/// Off from anywhere inside the block, rather than only from a selection that
/// holds both fences: a caret inside a code block asking for a code block is
/// asking for it to stop being one, and wrapping the line it is on in fences of
/// its own writes a second block into the middle of the first.
///
/// A caret stays among the characters it was among, inside the fences on the
/// way in and out of them on the way back.
EditState _toggleCodeBlock(EditState state) {
  final String value = state.value;
  final int start = state.start;
  final int end = state.end;
  final MdCode? code = fencedAt(value, start);

  if (code != null && start == end) {
    final int opening = code.content.start - code.range.start;
    final String inner = value
        .substring(code.content.start, code.content.end)
        .replaceFirst(RegExp(r'\n$'), '');
    final int least = code.range.start;
    final int most = code.range.start + inner.length;
    final int at = (start - opening).clamp(least, most);

    return EditState(
      value.substring(0, code.range.start) + inner + value.substring(code.range.end),
      at,
      at,
    );
  }

  final List<int> span = _lineRange(value, start, end);
  final int from = span[0];
  final int to = span[1];
  final String block = value.substring(from, to);
  final List<String> lines = block.split('\n');
  final bool fenced =
      lines.length > 1 && _fenceLine.hasMatch(lines.first) && _fenceLine.hasMatch(lines.last);
  final String inner = fenced ? lines.sublist(1, lines.length - 1).join('\n') : '```\n$block\n```';

  if (start == end) {
    return EditState(value.substring(0, from) + inner + value.substring(to), start + 4, start + 4);
  }

  return EditState(
    value.substring(0, from) + inner + value.substring(to),
    from,
    from + inner.length,
  );
}

/// The fenced code block a place is inside, between its fences, or `null`.
///
/// On the fence lines themselves as well, since the opening fence is what a
/// caret put at the start of the block sits on. Not an indented block, which
/// has no fence to take off, and not a document with no fence in it at all,
/// which is the common case and is answered without a parse.
MdCode? fencedAt(String value, int offset) {
  if (!value.contains('```') && !value.contains('~~~')) {
    return null;
  }

  final MdDocument document = documentOf(value);

  return _codeNodeAt(<MdNode>[...document.root.children, ...document.footnotes], offset);
}

MdCode? _codeNodeAt(List<MdNode> nodes, int offset) {
  for (final MdNode node in nodes) {
    if (offset < node.range.start || offset > node.range.end) {
      continue;
    }

    if (node is MdCode) {
      return node.content.start > node.range.start ? node : null;
    }

    final MdCode? inside = _codeNodeAt(_blocksIn(node), offset);

    if (inside != null) {
      return inside;
    }
  }

  return null;
}

/// A label already spoken for, either by a reference or by the note itself.
final RegExp _labels = RegExp(r'\[\^([^\]\s]+)\]');

/// A line that opens a footnote's note.
final RegExp _note = RegExp(r'^ {0,3}\[\^[^\]\s]+\]:');

/// The line endings a document ends with.
final RegExp _trailing = RegExp(r'\n+$');

/// A footnote: its reference where the caret is, its note at the end of the
/// document, and the caret in the note.
///
/// The two halves are written together because a reference with no note is
/// nothing — the parser draws a footnote only where both are there, so a button
/// that wrote `[^1]` and stopped would leave the document looking exactly as it
/// did. The caret goes to the note rather than staying at the reference, since
/// the note is the part that still has to be written.
///
/// The number is the first one nothing in the document has taken, counted over
/// every `[^…]` in it rather than over the parse, so a note nobody refers to
/// yet still holds its own number. The note goes at the end, a blank line from
/// whatever is there — or one line ending, where the line above is a note of
/// its own, which keeps them together the way a document that has any writes
/// them.
///
/// A selection keeps its words and takes the reference at its end, which is
/// where a footnote's mark goes: after what it is a note about.
EditState _insertFootnote(EditState state) {
  final String value = state.value;
  final int end = state.end;
  final Set<String> taken = _labels
      .allMatches(value)
      .map((RegExpMatch found) => found.group(1)!)
      .toSet();
  int label = 1;

  while (taken.contains('$label')) {
    label += 1;
  }

  final String marked = '${value.substring(0, end)}[^$label]${value.substring(end)}';
  final String body = marked.replaceAll(_trailing, '');
  final String last = body.substring(body.lastIndexOf('\n') + 1);
  final int want = body.isEmpty
      ? 0
      : _note.hasMatch(last)
      ? 1
      : 2;
  final String gap = '\n' * math.max(0, want - (marked.length - body.length));
  final String text = '$marked$gap[^$label]: ';

  return EditState(text, text.length, text.length);
}

EditState _insertRule(EditState state) {
  final String value = state.value;
  final int start = state.start;
  final int end = state.end;
  final String before = start > 0 && value[start - 1] != '\n' ? '\n\n' : '';
  final String after = end < value.length && value[end] != '\n' ? '\n\n' : '\n';
  final String text = '$before---$after';

  return EditState(
    value.substring(0, start) + text + value.substring(end),
    start + text.length,
    start + text.length,
  );
}

/* -------------------------------------------------------------------------
 * The commands themselves
 * ---------------------------------------------------------------------- */

/// The commands that make a block of the lines they touch, rather than mark up
/// the words.
///
/// A cell of a table holds one line of words and nothing else — a row is one
/// line of the file — so none of these has anything to make there. Run from a
/// cell, each wrote its marker at the front of the row, and a row that opens
/// with `- ` is not a row: the table ended on that line. So from a table they
/// do nothing, and [blockCommand] is what a toolbar asks to draw them disabled.
///
/// The three lists are not among them. A list cannot be put in a cell either,
/// but the way one reads can, and that is what they write there instead. See
/// [_toggleCellList].
const Set<MawyCommand> _blockCommands = <MawyCommand>{
  MawyCommand.heading1,
  MawyCommand.heading2,
  MawyCommand.heading3,
  MawyCommand.paragraph,
  MawyCommand.quote,
  MawyCommand.codeBlock,
  MawyCommand.rule,
};

/// The commands that write a list, which a cell is given as lines. See [_toggleCellList].
const Set<MawyCommand> _listCommands = <MawyCommand>{
  MawyCommand.bulletList,
  MawyCommand.orderedList,
  MawyCommand.taskList,
};

/// Whether [command] makes a block of its lines. See [_blockCommands].
bool blockCommand(MawyCommand command) => _blockCommands.contains(command);

/// Whether either end of the selection is in a table.
bool _inTable(EditState state) =>
    _tableAt(state.value, state.start) != null ||
    (state.end != state.start && _tableAt(state.value, state.end) != null);

/// Whether either end of the selection is in a fenced code block.
bool _inCode(EditState state) =>
    fencedAt(state.value, state.start) != null ||
    (state.end != state.start && fencedAt(state.value, state.end) != null);

/// Whether [command] has anything to do where the selection is.
///
/// Everything in a code block is the characters it is, so there is no
/// formatting in there to turn on or off: `**` put around a word in code is two
/// asterisks and a word, and a `>` somebody typed is a greater-than sign. Run
/// from inside one, every command wrote its markers into the code, and the
/// toolbar read those same markers back and drew its buttons pressed.
///
/// [MawyCommand.codeBlock] is the one that still answers, because it is the way
/// out: a caret in a code block asking for a code block is asking for it to
/// stop being one.
///
/// A toolbar asks this to draw a control disabled, the way it asks
/// [blockCommand] for the ones a table has no room for.
bool commandWorks(MawyCommand command, EditState state) =>
    command == MawyCommand.codeBlock || !_inCode(state);

/// What [command] makes of [state].
EditState runCommand(MawyCommand command, EditState state) {
  // Nothing in a code block is formatting, so nothing but the way out of one
  // has anything to do in there. See [commandWorks].
  if (!commandWorks(command, state)) {
    return state;
  }

  if (_blockCommands.contains(command) && _inTable(state)) {
    return state;
  }

  if (_listCommands.contains(command) && _inTable(state)) {
    return _toggleCellList(state, command);
  }

  return switch (command) {
    MawyCommand.bold => _toggleWrap(state, command, '**'),
    MawyCommand.italic => _toggleWrap(state, command, '_'),
    MawyCommand.strikethrough => _toggleWrap(state, command, '~~'),
    MawyCommand.code => _toggleWrap(state, command, '`'),
    MawyCommand.link => _insertLink(state, image: false),
    MawyCommand.image => _insertLink(state, image: true),
    MawyCommand.heading1 => toggleHeading(state, 1),
    MawyCommand.heading2 => toggleHeading(state, 2),
    MawyCommand.heading3 => toggleHeading(state, 3),
    MawyCommand.paragraph => toggleHeading(state, 0),
    MawyCommand.quote => _togglePrefix(state, _quote, '> ', blanks: true),
    MawyCommand.bulletList => _togglePrefix(state, _bulletList, '- ', blanks: false),
    MawyCommand.taskList => _togglePrefix(state, _taskList, '- [ ] ', blanks: false),
    MawyCommand.orderedList => _toggleOrdered(state),
    MawyCommand.codeBlock => _toggleCodeBlock(state),
    MawyCommand.rule => _insertRule(state),
    MawyCommand.footnote => _insertFootnote(state),
  };
}

/// Whether every line the selection touches that has anything on it matches.
///
/// A line at a time, stopping at the first one that does not — rather than
/// cutting the whole selection into lines and then asking about them. The
/// answer is usually no on the first line, and cutting it up first is the work
/// of the whole selection either way.
bool _everyLineIs(EditState state, RegExp pattern) {
  final List<int> span = _lineRange(state.value, state.start, state.end);
  int at = span[0];
  bool any = false;

  while (at < span[1]) {
    final int newline = state.value.indexOf('\n', at);
    final int end = newline == -1 || newline > span[1] ? span[1] : newline;
    final String line = state.value.substring(at, end);

    if (line.trim().isNotEmpty) {
      if (!pattern.hasMatch(line)) {
        return false;
      }

      any = true;
    }

    at = end + 1;
  }

  return any;
}

/// Whether the selection is already a heading of [depth], for any of the six.
///
/// [commandActive] answers for the three the default menu offers; an editor
/// told to offer others asks this instead. [toggleHeading] is the command for
/// all six.
/// Asked second, because it takes a parse and the pattern almost always says
/// no on its own. See [commandWorks].
bool headingActive(EditState state, int depth) =>
    _everyLineIs(state, RegExp('^[ \\t]*${'#' * depth} ')) && !_inCode(state);

/// Whether the selection is already what the command would make it.
///
/// This is what lets a toolbar button be drawn as pressed, and it matters more
/// than it looks: a toggle that never shows its state is a button you have to
/// press to find out what it does.
bool commandActive(MawyCommand command, EditState state) =>
    // A `#` or a `>` among the characters of a code block is the character it
    // is rather than a heading or a quotation, so a command that looks on in
    // there is not. Asked second, and only of a command that looked on: the
    // answer takes a parse, and this runs for every button on the toolbar every
    // time the caret moves. See [commandWorks].
    _activeIn(command, state) && commandWorks(command, state);

bool _activeIn(MawyCommand command, EditState state) {
  // Read at the edges of the selection rather than by copying what is between
  // them. A selection can be the whole document, and this runs once for every
  // button on the toolbar every time the caret moves.
  bool wrapped(String marker) {
    final int width = marker.length;

    return (state.end - state.start >= width * 2 &&
            state.value.startsWith(marker, state.start) &&
            state.value.startsWith(marker, state.end - width)) ||
        (_slice(state.value, state.start - width, state.start) == marker &&
            _slice(state.value, state.end, state.end + width) == marker);
  }

  bool everyLine(RegExp pattern) => _everyLineIs(state, pattern);

  // Inside a run of it, read out of the parse, where the characters beside the
  // selection said nothing. See [formattedRun].
  bool formatted(String marker) =>
      wrapped(marker) || formattedRun(state.value, state.start, state.end, command) != null;

  return switch (command) {
    MawyCommand.bold => formatted('**'),
    MawyCommand.italic => formatted('_'),
    MawyCommand.strikethrough => formatted('~~'),
    MawyCommand.code => formatted('`'),
    MawyCommand.heading1 => everyLine(RegExp(r'^[ \t]*# ')),
    MawyCommand.heading2 => everyLine(RegExp(r'^[ \t]*## ')),
    MawyCommand.heading3 => everyLine(RegExp(r'^[ \t]*### ')),
    MawyCommand.quote => everyLine(_markers[_quote]!),
    MawyCommand.bulletList => everyLine(_markers[_bulletList]!) || _cellListActive(state, command),
    MawyCommand.orderedList =>
      everyLine(_markers[_orderedList]!) || _cellListActive(state, command),
    MawyCommand.taskList => everyLine(_markers[_taskList]!) || _cellListActive(state, command),
    MawyCommand.codeBlock => state.start == state.end && fencedAt(state.value, state.start) != null,
    _ => false,
  };
}

/* -------------------------------------------------------------------------
 * Enter, inside a list
 * ---------------------------------------------------------------------- */

/// A line that carries a marker down when `Enter` is pressed on it.
///
/// The `:` is a definition's, and it is on this list rather than beside it
/// because it behaves identically: the next line takes the same marker, and an
/// item still empty gives it up. `:` needs the space after it to be one at all,
/// which is what keeps `:warning:` from being a definition of the line above.
final RegExp _item = RegExp(r'^([ \t]*)([-*+]|:|(\d{1,9})[.)])([ \t]+)(\[[ xX]\][ \t]+)?(.*)$');

/// What Enter should do, when the line it was pressed on is a list item.
///
/// Two behaviours, and the second is the one that makes the first bearable: a
/// new item carries the marker down, and pressing Enter on an item that is
/// still empty takes the marker away instead of making another empty one.
/// Without that, leaving a list means deleting the bullet the editor just
/// helpfully added.
///
/// `null` when the line is not a list item at all, and Enter is just Enter.
///
/// [definitionLists] is the parser's own option, and it is here because the `:`
/// on the list above is only a marker where the parser reads one. An editor
/// told not to read definition lists would otherwise carry a marker down a line
/// the document it is editing does not think is a definition at all.
EditState? continueList(EditState state, {bool definitionLists = true}) {
  if (state.start != state.end) {
    return null;
  }

  final int from = state.start <= 0 ? 0 : state.value.lastIndexOf('\n', state.start - 1) + 1;
  final String line = state.value.substring(from, state.start);
  final RegExpMatch? own = _item.firstMatch(line);

  // A quoted line under an item is the quotation's line rather than the item's
  // words run on, so `Enter` there carries the quotation's marker down and not
  // the bullet. `own` is what tells the two apart: a line that opens an item is
  // the item's however it goes on, and this is a line that does not.
  if (own == null && _quotedLine.hasMatch(line)) {
    return null;
  }

  final ({int first, RegExpMatch item})? owner = own == null
      ? _ownerOf(state.value, from, state.start)
      : null;
  final RegExpMatch? item = own ?? owner?.item;

  if (item == null) {
    return null;
  }

  final String indent = item.group(1)!;
  final String marker = item.group(2)!;
  final String? ordinal = item.group(3);
  final String space = item.group(4)!;
  final String? task = item.group(5);
  final String content = item.group(6)!;

  if (marker == ':' && !definitionLists) {
    return null;
  }

  // `content` stops at the caret, so a caret in front of an item's words is not
  // on an empty item: what is after it is the item being pushed down a line.
  final int stop = state.value.indexOf('\n', state.start);
  final String rest = state.value.substring(state.start, stop == -1 ? state.value.length : stop);

  if (own != null && content.trim().isEmpty && rest.trim().isEmpty) {
    // An empty item: the marker goes, and so does the list. See [_partedFrom]
    // for the line ending that keeps it gone, and [countedWithout] for the
    // numbers under it.
    final String counted = countedWithout(state.value, from + indent.length);
    final String without = counted.substring(0, from) + counted.substring(state.start);
    final String parted = _partedFrom(without, from);
    final int at = from + parted.length;

    return EditState(without.substring(0, from) + parted + without.substring(from), at, at);
  }

  final String next = ordinal != null
      ? '$indent${int.parse(ordinal) + 1}${marker.substring(ordinal.length)}$space'
      : '$indent$marker$space';
  // A checked box does not carry its tick down to the next line.
  final String text = '\n$next${task != null ? '[ ] ' : ''}';
  final String value = ordinal != null
      ? _countedPast(state.value, (owner?.first ?? from) + indent.length, state.start)
      : state.value;

  return EditState(
    value.substring(0, state.start) + text + value.substring(state.start),
    state.start + text.length,
    state.start + text.length,
  );
}

/// The items under a numbered item counted one further, for `Enter` to write
/// the next number after the line [after] is on. Read off the document before
/// the new item is in it, because which lines are whose afterwards depends on
/// it: see [countedOn] for a number that gains a digit. [at] is the start of
/// the item `Enter` was pressed in. See [renumbered].
String _countedPast(String value, int at, int after) {
  final MdDocument document = documentOf(value);
  final ({MdList list, int index})? place = itemIn(<MdNode>[
    ...document.root.children,
    ...document.footnotes,
  ], at);
  final int? own = place != null && place.list.ordered
      ? ordinalOf(value, place.list.children[place.index])
      : null;

  if (place == null || own == null) {
    return value;
  }

  // The lines of the item under the caret's go with the new item, whose number
  // may be a digit longer.
  final MdListItem item = place.list.children[place.index];
  final String counted = countedOn(value, place.list, place.index, own + 1, own, 0);
  final int stop = value.indexOf('\n', after);
  final int grown = '${own + 1}'.length - '$own'.length;

  return grown > 0 && stop != -1 && stop < item.range.end
      ? _pushedAlong(counted, stop, item.range.end, at - _lineStartOf(value, at), grown)
      : counted;
}

/// The items under the numbered item at [at] counted on from the item above
/// it, for an item that is leaving its list: given up, taken out, or made
/// words. The first number of what is left under it is the one it had, so a
/// list given up in the middle goes on counting where it stopped, as it does
/// in a word processor. Unchanged where [at] is not the start of an item of a
/// numbered list. See [renumbered].
String countedWithout(String value, int at) {
  final MdDocument document = documentOf(value);
  final ({MdList list, int index})? place = itemIn(<MdNode>[
    ...document.root.children,
    ...document.footnotes,
  ], at);
  final int? own = place != null && place.list.ordered
      ? ordinalOf(value, place.list.children[place.index])
      : null;

  if (place == null || own == null) {
    return value;
  }

  final int? above = place.index > 0
      ? ordinalOf(value, place.list.children[place.index - 1])
      : null;

  return countedOn(value, place.list, place.index, above ?? own - 1, own, 0);
}

/// A numbered list with the items after one of them counted on from it.
///
/// `Enter` writes the next number on the item it starts and left every item
/// under it as it was, so a third item pushed in after `2.` read `1.`, `2.`,
/// `3.`, `3.` in the file. CommonMark reads only a list's first number, so the
/// page counted right and the file did not, and a Markdown file is read as a
/// file as often as it is drawn.
///
/// [at] is the start of the item that is right, and [was] the number the item
/// above the next one had before the edit. Each item after it is counted on
/// only as far as it counted on before: a number that was not one more than the
/// one above it, such as the second `1.` of a list written all in ones, is one
/// its author chose, and it and everything under it are left as they are.
/// Unchanged where [at] is not the start of an item of a numbered list.
String renumbered(String value, int at, int was) {
  final MdDocument document = documentOf(value);
  final ({MdList list, int index})? place = itemIn(<MdNode>[
    ...document.root.children,
    ...document.footnotes,
  ], at);
  final int? now = place != null && place.list.ordered
      ? ordinalOf(value, place.list.children[place.index])
      : null;

  return place == null || now == null
      ? value
      : countedOn(value, place.list, place.index, now, was, '$now'.length - '$was'.length);
}

/// The items of a numbered list after the one at [index] counted on from
/// [now], as far as they counted on from [was]. See [renumbered].
///
/// A number that gains a digit moves where the item's words start, and the
/// lines under its first that are its own — a second paragraph, a nested list
/// — have to move with it or they stop being inside it. [grown] is how far the
/// item at [index] itself moved, which only the caller knows.
String countedOn(String value, MdList list, int index, int now, int was, int grown) {
  final List<({MdListItem item, String? number, int grown})> changes =
      <({MdListItem item, String? number, int grown})>[
        (item: list.children[index], number: null, grown: grown),
      ];
  int count = now;
  int before = was;

  for (final MdListItem item in list.children.skip(index + 1)) {
    final int? own = ordinalOf(value, item);

    if (own != before + 1) {
      break;
    }

    count += 1;
    before = own!;
    changes.add((item: item, number: '$count', grown: '$count'.length - '$own'.length));
  }

  String next = value;

  // From the bottom up, so that each change leaves every offset above it as
  // the parse said it was.
  for (final ({MdListItem item, String? number, int grown}) change in changes.reversed) {
    final int start = change.item.range.start;
    final int end = change.item.range.end;
    final int first = value.indexOf('\n', start);

    if (change.grown > 0 && first != -1 && first < end) {
      next = _pushedAlong(next, first, end, start - _lineStartOf(value, start), change.grown);
    }

    if (change.number != null) {
      final int width = '${ordinalOf(value, change.item)}'.length;

      next = next.substring(0, start) + change.number! + next.substring(start + width);
    }
  }

  return next;
}

/// The lines after the line ending at [from], up to [to], that are indented
/// past [column], moved [by] further in: the lines of an item whose words now
/// start further along. A line with nothing in front of it is the item's words
/// run on, which go wherever the words go, and is left where it is.
String _pushedAlong(String value, int from, int to, int column, int by) {
  String next = value;

  // From the bottom up, so each line moved leaves the ones above it in place.
  for (
    int line = to <= 0 ? -1 : value.lastIndexOf('\n', to - 1);
    line >= from;
    line = line <= 0 ? -1 : value.lastIndexOf('\n', line - 1)
  ) {
    final int start = line + 1;
    final int stop = value.indexOf('\n', start);
    final String text = value.substring(start, stop == -1 ? value.length : stop);
    final int quotes = RegExp(r'^(?:[ \t]*>[ \t]?)*').firstMatch(text)!.group(0)!.length;
    final int lead = RegExp(r'^[ \t]*').firstMatch(text.substring(quotes))!.group(0)!.length;

    if (text.substring(quotes).trim().isNotEmpty && quotes + lead > column) {
      next = next.substring(0, start + quotes) + ' ' * by + next.substring(start + quotes);
    }
  }

  return next;
}

/// The number an item of a numbered list is written with, or `null`.
int? ordinalOf(String value, MdListItem item) {
  final RegExpMatch? own = RegExp(
    r'^\d{1,9}',
  ).firstMatch(value.substring(item.range.start, math.min(value.length, item.range.start + 10)));

  return own == null ? null : int.parse(own.group(0)!);
}

/// The list an item starting at [at] is in, and where in it, or `null`.
({MdList list, int index})? itemIn(List<MdNode> nodes, int at) {
  for (final MdNode node in nodes) {
    if (at < node.range.start || at > node.range.end) {
      continue;
    }

    if (node is MdList) {
      final int index = node.children.indexWhere((MdListItem item) => item.range.start == at);

      if (index != -1) {
        return (list: node, index: index);
      }
    }

    final ({MdList list, int index})? inside = itemIn(_blocksIn(node), at);

    if (inside != null) {
      return inside;
    }
  }

  return null;
}

/// The line ending that has to go in front of the line a given-up marker left
/// behind, or nothing where one would not help.
///
/// Giving the marker up is the way out of a list, and one line ending does not
/// take the caret out of one: a line of words straight under an item is that
/// item's lazy continuation to CommonMark, drawn at the end of it. So the
/// letter typed where the bullet was joined the item above, and the next
/// `Enter` — over a line the parser reads as the item's — carried the marker
/// back down, which looked like the bullet coming back on its own.
///
/// A second line ending puts a blank line between, which is what makes the
/// caret's line a paragraph of its own. Not where the line above is already
/// blank, since there is nothing to be parted from, and not where it would
/// make a third line ending in a row, which is the run [crowdedBy] refuses and
/// an empty paragraph nothing can draw the height of.
String _partedFrom(String value, int at) {
  if (at < 2 || (at < value.length && value[at] == '\n')) {
    return '';
  }

  final String above = value.substring(value.lastIndexOf('\n', at - 2) + 1, at - 1);

  return above.trim().isEmpty ? '' : '\n';
}

/// A line that might open a list item, somewhere in a document.
/// A line a quotation carries, which is the quotation's rather than an item's.
final RegExp _quotedLine = RegExp(r'^[ \t]*>');

/// A quoted line up to some place in it: what carries it, then what it says.
final RegExp _quotedRun = RegExp(r'^((?:[ \t]*>[ \t]?)+)(.*)$');

/// `Enter` on a quoted line of the source, which carries its marker down the way
/// [continueList] carries a bullet. `null` where the line is not quoted.
///
/// One line ending and the marker: on the source a press writes a line, and a
/// second line of a quotation is the same paragraph going on. On an empty quoted
/// line the marker goes instead, parted from the quotation by a blank line, or
/// the next word would be that paragraph's lazy continuation. In front of a
/// line's words the line is pushed down, as an item is. Inside a code block a
/// `>` is a character, unless the block is itself inside the quotation.
EditState? carryQuote(EditState state, {bool definitionLists = true}) {
  final String value = state.value;
  final int start = state.start;
  final int from = start <= 0 ? 0 : value.lastIndexOf('\n', start - 1) + 1;
  final RegExpMatch? quote = start == state.end
      ? _quotedRun.firstMatch(value.substring(from, start))
      : null;

  if (quote == null) {
    return null;
  }

  final MdCode? code = fencedAt(value, start);

  if (code != null) {
    final int fence = code.range.start;
    final int line = fence <= 0 ? 0 : value.lastIndexOf('\n', fence - 1) + 1;

    if (!_quotedLine.hasMatch(value.substring(line, fence))) {
      return null;
    }
  }

  final String marker = quote.group(1)!;
  final String content = quote.group(2)!;
  final int stop = value.indexOf('\n', start);
  final int to = stop == -1 ? value.length : stop;

  final String rest = value.substring(start, to);

  if (content.trim().isEmpty && rest.trim().isEmpty) {
    final String without = value.substring(0, from) + value.substring(to);
    final String parted = _partedFrom(without, from);
    final int at = from + parted.length;

    return EditState(without.substring(0, from) + parted + without.substring(from), at, at);
  }

  // A list inside the quotation is a list first, read without what carries it
  // and written back with it on every line.
  final EditState? item = continueList(
    EditState(content + rest, content.length, content.length),
    definitionLists: definitionLists,
  );

  if (item != null) {
    final String lines = item.value.split('\n').map((String line) => marker + line).join('\n');
    final int before = item.value.substring(0, item.start).split('\n').length;
    final int at = from + item.start + marker.length * before;
    // Counted in the whole document, since the item was carried down or given
    // up on its own and the items under it are on the lines after. See
    // [_countedPast] and [countedWithout].
    final RegExpMatch? opened = _item.firstMatch(content);
    final int opening = from + marker.length + (opened?.group(1)!.length ?? 0);
    final String counted = opened != null && opened.group(6)!.trim().isEmpty && rest.trim().isEmpty
        ? countedWithout(value, opening)
        : _countedPast(value, opening, start);

    return EditState(value.substring(0, from) + lines + counted.substring(to), at, at);
  }

  final int at = start + 1 + marker.length;

  return EditState('${value.substring(0, start)}\n$marker${value.substring(start)}', at, at);
}

final RegExp _anyItem = RegExp(r'^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]', multiLine: true);

/// The first line of the list item a line of words carries on, read the way
/// [_item] reads a line that opens one, or `null`.
///
/// An item's words can run over more than one line — a hard break, a line
/// wrapped by hand — and the second of those opens with no marker at all.
/// `Enter` at its end made a paragraph under the list rather than the next
/// item. The parser says which item the line is in, so the marker is read off
/// that item's first line.
///
/// A blank line carries nothing on, and neither does code inside the item.
/// Only asked where a document has a line that could open a list somewhere in
/// it, which is what spares the parse everywhere else.
({int first, RegExpMatch item})? _ownerOf(String value, int from, int at) {
  if (value.substring(from, at).trim().isEmpty || !_anyItem.hasMatch(value)) {
    return null;
  }

  final MdDocument document = documentOf(value);
  final List<MdNode> blocks = <MdNode>[...document.root.children, ...document.footnotes];
  final MdListItem? owner = _verbatimAt(blocks, at) ? null : _itemNodeAt(blocks, at);

  if (owner == null) {
    return null;
  }

  final int first = owner.range.start <= 0 ? 0 : value.lastIndexOf('\n', owner.range.start - 1) + 1;
  final int end = value.indexOf('\n', first);
  final RegExpMatch? item = first == from
      ? null
      : _item.firstMatch(value.substring(first, end == -1 ? value.length : end));

  return item == null ? null : (first: first, item: item);
}

/// The innermost list item a place is inside.
MdListItem? _itemNodeAt(List<MdNode> nodes, int offset) {
  for (final MdNode node in nodes) {
    if (offset < node.range.start || offset > node.range.end) {
      continue;
    }

    final MdListItem? inside = _itemNodeAt(_blocksIn(node), offset);

    if (inside != null) {
      return inside;
    }

    if (node is MdListItem) {
      return node;
    }
  }

  return null;
}

/* -------------------------------------------------------------------------
 * A list's shape, kept
 * ---------------------------------------------------------------------- */

/// A line that opens a list item, or is a list item's marker so far.
final RegExp _opensItem = RegExp(r'^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)');

/// A line that opens with whitespace, which a list item holds its own blocks at.
final RegExp _indented = RegExp(r'^[ \t]');

/// The line a place in a document is on, without its line ending.
String _lineAt(String value, int at) {
  final int stop = value.indexOf('\n', at);

  return value.substring(_lineStartOf(value, at), stop == -1 ? value.length : stop);
}

/// The top-level list a place in a document is inside, where it is inside one.
MdRange? _listAt(String value, int at, bool definitionLists) {
  final MdDocument document = documentOf(value, MawyParseOptions(definitionLists: definitionLists));

  for (final MdNode block in document.root.children) {
    if (block is MdList && block.range.start <= at && at <= block.range.end) {
      return block.range;
    }
  }

  return null;
}

/// What a keystroke on a line under a list has to write as well, so that the
/// list above keeps the shape it had, or `null` where it writes nothing.
///
/// [was] is the document before the keystroke and [at] where the caret was in
/// it; [value] is what the field has written and [caret] where the caret is now.
///
/// Giving up an item leaves the caret on an empty paragraph under the list, a
/// blank line away from it. A marker typed there joins that list, since a blank
/// line between two items does not end a list in CommonMark, and the list it
/// joins becomes loose: every item a paragraph, every item further apart, and
/// the new one a gap away from the rest. So a line that has just become an item
/// of the list above it loses the blank line in front of it and is the next
/// item, the way it looks it should be.
///
/// The other way round as well. A line inside a list that is not an item — one
/// that was an item until a letter was typed straight after its `-`, or one
/// that had nothing on it at all — is the item above it's lazy continuation to
/// the parser, and its words would be drawn at the end of that item; a blank
/// line in front of it keeps it the paragraph it reads as.
///
/// The blank one is the way out of the middle of a list. `Enter` on an item
/// with nothing in it gives the marker up, and between two items there is
/// nowhere to put the blank line that would part the caret from them: one is
/// already there and a second is the run neither surface will write. So the
/// line waits, and the first thing typed on it is what parts it — which is the
/// same answer [_partedFrom] gives at the end of a list, arriving a keystroke
/// later.
///
/// Only a line the keystroke made one or the other, and only under a list at
/// the top of the document, so a list written loose on purpose is left loose.
({String value, int caret})? keptList(
  String was,
  int at,
  String value,
  int caret, {
  bool definitionLists = true,
}) {
  final int lineStart = _lineStartOf(value, caret);
  final String line = _lineAt(value, caret);

  if (lineStart < 2 || value == was) {
    return null;
  }

  final int aboveStart = value.lastIndexOf('\n', lineStart - 2) + 1;
  final String above = value.substring(aboveStart, lineStart - 1);
  final String before = _lineAt(was, at);
  final bool wasItem = _opensItem.hasMatch(before);

  // Asked of the text before the parser, which is what spares a keystroke in
  // the words of an item already there the parse.
  if (_opensItem.hasMatch(line) && !wasItem && above.trim().isEmpty && aboveStart > 0) {
    final MdRange? joined = _lineAt(value, aboveStart - 1).trim().isEmpty
        ? null
        : _listAt(value, lineStart, definitionLists);

    if (joined == null || joined.start >= aboveStart || _listAt(was, at, definitionLists) != null) {
      return null;
    }

    final String shorter = value.substring(0, aboveStart) + value.substring(lineStart);

    return _listAt(shorter, aboveStart, definitionLists)?.start == joined.start
        ? (value: shorter, caret: caret - (lineStart - aboveStart))
        : null;
  }

  if (!_opensItem.hasMatch(line) &&
      above.trim().isNotEmpty &&
      !_indented.hasMatch(line) &&
      (wasItem || before.trim().isEmpty) &&
      _listAt(value, lineStart, definitionLists) != null) {
    final String parted = '${value.substring(0, lineStart)}\n${value.substring(lineStart)}';

    return _listAt(parted, lineStart + 1, definitionLists) != null
        ? null
        : (value: parted, caret: caret + 1);
  }

  return null;
}

/* -------------------------------------------------------------------------
 * Indentation
 * ---------------------------------------------------------------------- */

/// Two spaces, which is what a nested list item needs and not one more.
///
/// Markdown counts columns rather than characters, and a nested item has to be
/// indented past its parent's marker: under `- ` that is two, and two is what
/// every Markdown document already written is indented by. Four would be an
/// indented code block the moment the list above it ends, which is the failure
/// this width exists to avoid.
const String _indentWidth = '  ';

/// How much of a line's indentation to take off, in the width above.
int _outdentOf(String line) {
  final String indent = _indentOf(line);

  if (indent.startsWith('\t')) {
    return 1;
  }

  return indent.length < _indentWidth.length ? indent.length : _indentWidth.length;
}

/// `Tab` and `Shift`+`Tab`, over whatever the selection touches.
///
/// A caret with nothing selected puts the indentation in where it is, the way
/// typing two spaces would, so `Tab` in the middle of a word is two spaces in
/// the middle of a word — that is what was pressed. Anything *selected* moves
/// the lines it touches instead of being replaced by two spaces: a `Tab` that
/// eats the paragraph somebody had selected is the behaviour every editor gave
/// up. The same lines stay selected, so it can be pressed again.
///
/// Outdenting takes a tab or up to two spaces off the front of each line, and a
/// line with no indentation left is not an error — the rest of the block still
/// moves.
EditState indent(EditState state, {required bool out}) {
  final EditState? cells = _indentCells(state, out: out);

  if (cells != null) {
    return cells;
  }

  final EditState? nested = _nest(state, out: out);

  if (nested != null) {
    return nested;
  }

  final bool spans = state.value.substring(state.start, state.end).contains('\n');

  if (!out && !spans && state.start == state.end) {
    return EditState(
      state.value.substring(0, state.start) + _indentWidth + state.value.substring(state.end),
      state.start + _indentWidth.length,
      state.start + _indentWidth.length,
    );
  }

  return _mapLines(
    state,
    (List<String> lines) => lines
        .map((String line) => out ? line.substring(_outdentOf(line)) : _indentWidth + line)
        .toList(),
  );
}

/// A line that opens a list item, cut into the parts [_nest] moves and counts.
final RegExp _itemLine = RegExp(r'^( *)(?:[-*+]|(\d{1,9})([.)]))[ \t]+');

final RegExp _leadingSpaces = RegExp(r'^ *');

/// How many spaces a line opens with.
int _spacesOf(String text) => _leadingSpaces.firstMatch(text)!.group(0)!.length;

/// `Tab` on a list item, which makes it an item of the one above it, and
/// `Shift`+`Tab`, which makes it that one's sibling again — or `null` where the
/// caret is not on an item, and the plain rules below apply.
///
/// Two spaces is the width of a bullet and not of a number: `1. ` is three
/// columns, and an item indented two under it is still an item of the outer
/// list. So an item goes in to where the words of the item above it start, and
/// back out to where the item it is in starts. Whatever the item holds goes
/// with it — the lines it runs on over and the items nested in it.
///
/// A number is counted rather than kept: an item that becomes the first of a
/// list inside another is `1.`, one that joins a list already there is the next
/// number of it, and one that comes back out is the number after the item it
/// was in.
///
/// The first item of a list has no item above it to go into, and `Tab` there
/// does nothing, rather than writing two spaces into the words. An item
/// indented by a tab is left to the plain rules.
EditState? _nest(EditState state, {required bool out}) {
  final String value = state.value;
  final int start = state.start;
  final int end = state.end;

  if (value.substring(start, end).contains('\n')) {
    return null;
  }

  final List<({int start, String text})> lines = <({int start, String text})>[];
  int cursor = 0;

  for (final String text in value.split('\n')) {
    lines.add((start: cursor, text: text));
    cursor += text.length + 1;
  }

  int at = 0;

  while (at < lines.length - 1 && lines[at + 1].start <= start) {
    at += 1;
  }

  RegExpMatch? item = _itemLine.firstMatch(lines[at].text);

  // A line the item runs on over is that item's, for `Tab` as for `Enter`.
  if (item == null) {
    final ({int first, RegExpMatch item})? owner = _ownerOf(value, lines[at].start, start);

    at = owner == null ? -1 : lines.indexWhere((line) => line.start == owner.first);
    item = at == -1 ? null : _itemLine.firstMatch(lines[at].text);

    if (item == null) {
      return null;
    }
  }

  if (RegExp(r'^[ \t]*\t').hasMatch(lines[at].text)) {
    return null;
  }

  final int own = item.group(1)!.length;
  int last = at;

  // What the item holds: the lines under it indented past it, and the blank
  // lines between those.
  for (int index = at + 1; index < lines.length; index += 1) {
    final String text = lines[index].text;

    if (text.trim().isEmpty) {
      continue;
    }

    if (_spacesOf(text) <= own) {
      break;
    }

    last = index;
  }

  int target = -1;
  int? number;

  if (!out) {
    /// The last number of each list the item above holds, by how far in it is.
    final Map<int, int?> counted = <int, int?>{};

    for (int index = at - 1; index >= 0; index -= 1) {
      final String text = lines[index].text;

      if (text.trim().isEmpty) {
        continue;
      }

      final int spaces = _spacesOf(text);
      final RegExpMatch? above = _itemLine.firstMatch(text);

      if (spaces > own) {
        // Met from below, so the first item at a depth is the last of its list.
        if (above != null && !counted.containsKey(spaces)) {
          counted[spaces] = above.group(2) == null ? null : int.parse(above.group(2)!);
        }

        continue;
      }

      if (spaces < own || above == null) {
        return state;
      }

      target = above.group(0)!.length;
      break;
    }

    if (target == -1) {
      return state;
    }

    final int? before = counted[target];

    number = item.group(2) == null ? null : (before == null ? 1 : before + 1);
  } else {
    for (int index = at - 1; index >= 0; index -= 1) {
      final String text = lines[index].text;

      if (text.trim().isEmpty) {
        continue;
      }

      final int spaces = _spacesOf(text);

      if (spaces >= own) {
        continue;
      }

      final RegExpMatch? above = _itemLine.firstMatch(text);

      if (above == null || above.group(0)!.length > own) {
        return null;
      }

      target = spaces;
      number = item.group(2) == null
          ? null
          : above.group(2) != null
          ? int.parse(above.group(2)!) + 1
          : int.parse(item.group(2)!);
      break;
    }

    // An item of the outermost list has nowhere further out to go, and its
    // indentation, and that of the lines it runs on over, is the item's own.
    if (target == -1) {
      return state;
    }
  }

  final int shift = target - own;
  final List<({int start, String was, String text})> moved =
      <({int start, String was, String text})>[
        for (int index = at; index <= last; index += 1)
          (
            start: lines[index].start,
            was: lines[index].text,
            text: _moved(lines[index].text, shift, index == at ? number : null),
          ),
      ];
  final int from = lines[at].start;
  final int to = lines[last].start + lines[last].text.length;
  final String block = moved.map((line) => line.text).join('\n');

  int carry(int offset) {
    int before = from;

    for (final ({int start, String was, String text}) line in moved) {
      if (offset <= line.start + line.was.length) {
        final int into = offset - line.start;

        return before + _shifted(line.was, line.text, into < 0 ? 0 : into);
      }

      before += line.text.length + 1;
    }

    return offset + block.length - (to - from);
  }

  return EditState(
    value.substring(0, from) + block + value.substring(to),
    carry(start),
    carry(end),
  );
}

/// One line of an item [_nest] is moving, moved, and its number counted.
String _moved(String text, int shift, int? number) {
  final int spaces = _spacesOf(text);
  String out = shift > 0 ? ' ' * shift + text : text.substring(-shift < spaces ? -shift : spaces);

  if (number != null) {
    out = out.replaceFirst(RegExp(r'\d{1,9}(?=[.)])'), '$number');
  }

  return out;
}

/* -------------------------------------------------------------------------
 * Tables
 * ---------------------------------------------------------------------- */

/// What can be done to a table's shape.
///
/// Its own list rather than more of [MawyCommand], because none of these is a
/// toggle and none of them always applies: a row cannot go above the header,
/// and the last column cannot be taken away. So each answers `null` where it
/// has nothing to do. Not exported, and not an addition to [MawyCommand]: a
/// value added to an exported enum is a `switch` somewhere else that no longer
/// compiles, and the Flutter editor has no table controls to hand these to
/// yet. They are here so that `tool/parity.dart` holds both packages to one
/// answer.
enum MawyTableCommand {
  /// A table of two columns, a header and one row.
  insertTable,

  /// A row under the caret's.
  addRowBelow,

  /// A row over the caret's, which is never over the header.
  addRowAbove,

  /// A column after the caret's.
  addColumnAfter,

  /// A column before the caret's.
  addColumnBefore,

  /// The caret's row, which is never the header.
  removeRow,

  /// The caret's column, which is never the last one.
  removeColumn,

  /// What is written in the cells the selection covers, with the cells left.
  clearCells,

  /// The columns the selection covers aligned left, or not aligned where they
  /// all already are.
  alignLeft,

  /// The same, in the middle.
  alignCenter,

  /// The same, on the right.
  alignRight,

  /// The whole table. See [removeBlock].
  removeTable,
}

/// One cell's run, between the pipes and not including them.
class _TableCell {
  const _TableCell(this.from, this.to);

  final int from;
  final int to;
}

/// One line of a table, and where each of its cells is written.
class _TableLine {
  const _TableLine({
    required this.start,
    required this.end,
    required this.lineStart,
    required this.cells,
    required this.opened,
    required this.closed,
  });

  /// Where the row's own characters start, after whatever holds the table.
  final int start;
  final int end;

  /// Where the line itself starts, which is before a quotation's `>`.
  final int lineStart;
  final List<_TableCell> cells;

  /// Whether the row opens with a pipe of its own.
  final bool opened;

  /// Whether it closes with one.
  final bool closed;
}

class _TableAt {
  const _TableAt({
    required this.lines,
    required this.row,
    required this.column,
    required this.columns,
    required this.prefix,
  });

  /// The header, the delimiter row, and the body, in that order.
  final List<_TableLine> lines;

  /// Which line the caret is on, with the delimiter row counted as the header.
  final int row;

  /// Which cell it is in.
  final int column;
  final int columns;

  /// What a line of this table has to start with to still be in it.
  final String prefix;
}

final RegExp _closingPipe = RegExp(r'(?:^|[^\\])\|$');
final RegExp _quoted = RegExp(r'^(?:[ \t]*>)*');

int _lineStartOf(String value, int offset) =>
    offset <= 0 ? 0 : value.lastIndexOf('\n', offset - 1) + 1;

/// A row, cut at its unescaped pipes the way the parser cuts it.
///
/// `_splitRow` in `block.dart` is the rule, and this is it again with the
/// offsets kept rather than the text. It has to agree exactly: a pipe this
/// counted and the parser did not is a cell written into the middle of another
/// one.
_TableLine _tableLine(String value, int start, int end) {
  final String text = value.substring(start, end);
  int from = start + (text.length - text.trimLeft().length);
  int stop = end - (text.length - text.trimRight().length);
  final bool opened = from < stop && value[from] == '|';

  if (opened) {
    from += 1;
  }

  final bool closed = _closingPipe.hasMatch(value.substring(from, stop < from ? from : stop));

  if (closed) {
    stop -= 1;
  }

  final List<_TableCell> cells = <_TableCell>[];
  int cell = from;

  for (int at = from; at < stop; at += 1) {
    if (value[at] == r'\' && at + 1 < stop && value[at + 1] == '|') {
      at += 1;
      continue;
    }

    if (value[at] == '|') {
      cells.add(_TableCell(cell, at));
      cell = at + 1;
    }
  }

  // In order even for a row that trims away to nothing, which a no-break space
  // on its own does: the parser still reads it as a row.
  cells.add(_TableCell(cell, stop < cell ? cell : stop));

  return _TableLine(
    start: start,
    end: end,
    lineStart: _lineStartOf(value, start),
    cells: cells,
    opened: opened,
    closed: closed,
  );
}

/// The blocks a node holds, where it holds any a table could be among.
List<MdNode> _blocksIn(MdNode node) {
  return switch (node) {
    MdRoot() => node.children,
    MdBlockquote() => node.children,
    MdList() => node.children,
    MdListItem() => node.children,
    MdDefinitionList() => node.children,
    MdDefinitionDescription() => node.children,
    MdFootnoteDefinition() => node.children,
    MdContainerDirective() => node.children,
    _ => const <MdNode>[],
  };
}

/// The table a place in the tree is inside, if it is inside one.
MdTable? _tableNodeAt(List<MdNode> nodes, int offset) {
  for (final MdNode node in nodes) {
    if (offset < node.range.start || offset > node.range.end) {
      continue;
    }

    if (node is MdTable) {
      return node;
    }

    final MdTable? inside = _tableNodeAt(_blocksIn(node), offset);

    if (inside != null) {
      return inside;
    }
  }

  return null;
}

/// The table the caret is in, read with the parser, or `null`.
///
/// The parser rather than a look at the lines around the caret, because a line
/// with a pipe in it is a table row only where the parser says so: inside a
/// code block it is code, and the line after a table with no pipe in it at all
/// is one of its rows. What the commands change has to be what is drawn as a
/// table.
_TableAt? _tableAt(String value, int offset) {
  if (!value.contains('|')) {
    return null;
  }

  final MdDocument document = documentOf(value);
  final MdTable? table = _tableNodeAt(<MdNode>[
    ...document.root.children,
    ...document.footnotes,
  ], offset);

  if (table == null) {
    return null;
  }

  final MdTableRow header = table.children.first;
  final int delimiterStart = value.indexOf('\n', header.range.end) + 1;
  final int newline = value.indexOf('\n', delimiterStart);
  final int delimiterEnd = newline == -1 ? value.length : newline;
  final int quoted =
      _quoted.firstMatch(value.substring(delimiterStart, delimiterEnd))?.group(0)?.length ?? 0;
  final List<_TableLine> lines = <_TableLine>[
    _tableLine(value, header.range.start, header.range.end),
    _tableLine(value, delimiterStart + quoted, delimiterEnd),
    for (final MdTableRow row in table.children.skip(1))
      _tableLine(value, row.range.start, row.range.end),
  ];
  final int on = lines.indexWhere(
    (_TableLine line) => line.lineStart <= offset && offset <= line.end,
  );

  if (on == -1) {
    return null;
  }

  final _TableLine delimiter = lines[1];
  final List<_TableCell> cells = lines[on].cells;
  final int column = cells.indexWhere((_TableCell cell) => offset <= cell.to);

  return _TableAt(
    lines: lines,
    row: on == 1 ? 0 : on,
    column: column == -1 ? cells.length - 1 : column,
    columns: table.align.length,
    prefix: value.substring(
      delimiter.lineStart,
      delimiter.cells.first.from - (delimiter.opened ? 1 : 0),
    ),
  );
}

/// Where a caret goes in a cell: after what is written in it, or at the end of
/// an empty one, which is where the parser says an empty cell is and so where
/// the drawn document can put a caret into it.
int _caretInCell(String value, _TableCell cell) {
  int at = cell.to;

  while (at > cell.from && value[at - 1] == ' ') {
    at -= 1;
  }

  return at == cell.from ? cell.to : at;
}

/// The same table read again after a change, and a caret put in one of its
/// cells.
EditState _caretAfter(String value, int anchor, int row, int column) {
  final _TableAt? table = _tableAt(value, anchor);
  final _TableLine? line = table != null && row < table.lines.length ? table.lines[row] : null;
  int at = anchor;

  if (line != null) {
    at = _caretInCell(
      value,
      line.cells[column < line.cells.length ? column : line.cells.length - 1],
    );
  }

  return EditState(value, at, at);
}

/// Every line of the table rewritten, from the last so the offsets hold.
String _rewriteLines(
  String value,
  List<_TableLine> lines,
  String Function(String text, _TableLine line, int index) rewrite,
) {
  String out = value;

  for (int index = lines.length - 1; index >= 0; index -= 1) {
    final _TableLine line = lines[index];
    final String text = value.substring(line.start, line.end);

    out = out.substring(0, line.start) + rewrite(text, line, index) + out.substring(line.end);
  }

  return out;
}

/// A row with nothing in any of its cells, which every new one is.
String _emptyRow(int columns) => '|${'  |' * columns}';

/// A line taken apart into what its containers wrote and what is left.
///
/// `lead` is the prefix as it was typed and `carry` is the prefix the *next*
/// line of the same containers takes: a quotation writes its `>` on every line
/// of itself, and a list item writes its bullet once and indents the rest.
///
/// Read off the characters rather than out of the parser, which is right for
/// the place that asks. It is writing lines into the containers the caret's own
/// line opens with, and what those lines have to start with is what this line
/// started with.
({String lead, String carry, String mark}) _containerOf(String head) {
  String lead = '';
  String carry = '';
  String rest = head;

  for (;;) {
    final String indent = _containerIndent.firstMatch(rest)?.group(0) ?? '';

    rest = rest.substring(indent.length);
    lead += indent;
    carry += indent;

    final String? quote = _containerQuote.firstMatch(rest)?.group(0);

    if (quote != null) {
      rest = rest.substring(quote.length);
      lead += quote;
      carry += quote;
      continue;
    }

    final String? item = _containerItem.firstMatch(rest)?.group(0);

    if (item == null) {
      return (lead: lead, carry: carry, mark: rest);
    }

    rest = rest.substring(item.length);
    lead += item;
    carry += ' ' * item.length;
  }
}

final RegExp _containerIndent = RegExp(r'^[ \t]*');
final RegExp _containerQuote = RegExp(r'^>[ \t]?');
final RegExp _containerItem = RegExp(r'^(?:[-*+]|\d{1,9}[.)])[ \t]+');

/// Whether a place is inside a block whose lines are its own characters: code,
/// or HTML.
///
/// Strictly inside, so the end of a closing fence is after the block and a caret
/// there can still put something under it — except for code nothing closes, a
/// fence with no second fence or an indented block, whose last line is still
/// code. A container is looked inside at its end as well, because that end can
/// be the end of such code.
bool _verbatimAt(List<MdNode> nodes, int offset) {
  for (final MdNode node in nodes) {
    final int start = node.range.start;
    final int end = node.range.end;

    if (offset <= start || offset > end) {
      continue;
    }

    if (node is MdCode || node is MdHtmlBlock) {
      final bool open = node is MdCode && node.content.end == end && node.content.start > start;

      if (offset < end || open) {
        return true;
      }

      continue;
    }

    if (_verbatimAt(_blocksIn(node), offset)) {
      return true;
    }
  }

  return false;
}

/// A table of two columns, a header and one row, where the caret is — or under
/// the table the caret is in, since a cell holds no table and the press that
/// asked for one there did nothing at all.
///
/// With a blank line either side of it, because a table has to be a block of
/// its own to be one. Empty rather than filled with column names: whatever
/// words it came with would be in the interface's language and in the document
/// for good.
///
/// Inside a quotation or a list item every line of it, and the blank lines
/// around it, carry that container's prefix, or the first line without one
/// would end the container and the table would land after it. Inside a code
/// block there is nothing to do: a table there is characters, and splitting the
/// block around one would change what the rest of the code is.
EditState? _insertTable(EditState state, {int columns = 2, int rows = 2}) {
  final String value = state.value;
  final MdRange? inside = _tableAt(value, state.start) != null
      ? tableRangeAt(value, state.start)
      : null;
  final int start = inside?.end ?? state.start;
  final int end = inside?.end ?? state.end;

  final MdDocument document = documentOf(value);
  final List<MdNode> blocks = <MdNode>[...document.root.children, ...document.footnotes];

  if (_verbatimAt(blocks, start) || _verbatimAt(blocks, end)) {
    return null;
  }

  final int from = _lineStartOf(value, start);
  final line = _containerOf(value.substring(from, start));
  final String carry = line.carry;
  final String blank = carry.trimRight();
  final int stop = value.indexOf('\n', end);
  final String rest = value.substring(end, stop == -1 ? value.length : stop);
  final String above = from > 0 ? value.substring(_lineStartOf(value, from - 1), from - 1) : '';
  final int next = stop == -1 ? -1 : value.indexOf('\n', stop + 1);
  final String below = stop == -1
      ? ''
      : value.substring(stop + 1, next == -1 ? value.length : next);

  // Words before the caret end their line, and a blank line of the same
  // containers comes between them and the table. With none, the line is the
  // table's own, and needs a blank line above it only where the line above has
  // something on it — and not at all where this line opens a list item, which a
  // table can be the first thing in.
  final String lead = line.mark.trim().isNotEmpty
      ? '\n$blank\n$carry'
      : (from > 0 && line.lead == carry && _containerOf(above).mark.trim().isNotEmpty
            ? '\n$carry'
            : '');
  final String tail = rest.trim().isNotEmpty
      ? '\n$blank\n$carry'
      : (stop != -1 && _containerOf(below).mark.trim().isNotEmpty ? '\n$blank' : '');
  final int across = columns < 1 ? 1 : columns;
  final int down = rows < 1 ? 1 : rows;
  final String body = <String>[
    for (int row = 1; row < down; row += 1) '\n$carry${_emptyRow(across)}',
  ].join();
  final String text = '$lead${_emptyRow(across)}\n$carry|${' --- |' * across}$body$tail';
  final int caret = start + lead.length + 3;

  return EditState(value.substring(0, start) + text + value.substring(end), caret, caret);
}

/// The cells a selection covers in a table, as the rectangle between the cell
/// its start is in and the cell its end is in.
///
/// Rows are counted as [_tableAt] counts them, the delimiter row being the
/// header's, so [top] and [bottom] are lines of the table. A selection whose end
/// is outside the table the start is in covers the start's cell alone.
class _TableSpan {
  const _TableSpan({
    required this.table,
    required this.top,
    required this.bottom,
    required this.left,
    required this.right,
  });

  final _TableAt table;
  final int top;
  final int bottom;
  final int left;
  final int right;

  /// How many rows it covers, the delimiter row not being one.
  int get rows => (top == 0 ? 1 : 0) + math.max(0, bottom - math.max(top, 2) + 1).toInt();
}

_TableSpan? _spanAt(String value, int start, int end) {
  final _TableAt? table = _tableAt(value, start);

  if (table == null) {
    return null;
  }

  final _TableAt? other = start == end ? table : _tableAt(value, end);
  final _TableAt same = other != null && other.lines.first.start == table.lines.first.start
      ? other
      : table;

  return _TableSpan(
    table: table,
    top: math.min(table.row, same.row),
    bottom: math.max(table.row, same.row),
    left: math.min(math.min(table.column, same.column), table.columns - 1),
    right: math.min(math.max(table.column, same.column), table.columns - 1),
  );
}

/// How many rows and columns of a table a selection covers, or `null` where
/// it does not start in one.
///
/// What the controls beside a table count in their names.
({int top, int bottom, int left, int right, int rows, int columns})? tableSpanAt(
  String value,
  int start,
  int end,
) {
  final _TableSpan? span = _spanAt(value, start, end);

  return span == null
      ? null
      : (
          top: span.top,
          bottom: span.bottom,
          left: span.left,
          right: span.right,
          rows: span.rows,
          columns: span.right - span.left + 1,
        );
}

/// Rows under the rows the selection covers, or over them, as many as it
/// covers. Never over the header.
EditState? _addRow(EditState state, {required bool below}) {
  final _TableSpan? span = _spanAt(state.value, state.start, state.end);

  if (span == null || (!below && span.top == 0)) {
    return null;
  }

  final String value = state.value;
  final _TableAt table = span.table;
  // Under the header is under the delimiter row, which belongs to it.
  final _TableLine next = table.lines[below ? math.max(span.bottom, 1) : span.top];
  final String text = List<String>.filled(
    span.rows,
    '${table.prefix}${_emptyRow(table.columns)}',
  ).join('\n');
  final int at = below ? next.end : next.lineStart;
  final String written = below ? '\n$text' : '$text\n';
  final int opens = below ? at + 1 : at;
  final int caret = opens + table.prefix.length + 3 + 3 * span.left;

  return EditState(value.substring(0, at) + written + value.substring(at), caret, caret);
}

/// The rows the selection covers, taken out. Never the header.
EditState? _removeRow(EditState state) {
  final _TableSpan? span = _spanAt(state.value, state.start, state.end);

  if (span == null || span.top == 0) {
    return null;
  }

  final String value = state.value;
  final _TableAt table = span.table;
  final String next =
      value.substring(0, table.lines[span.top].lineStart - 1) +
      value.substring(table.lines[span.bottom].end);
  // The row that moved up into its place, or the one above where there is none.
  final int row = span.bottom < table.lines.length - 1 ? span.top : span.top - 1;

  return _caretAfter(next, table.lines.first.start, row == 1 ? 0 : row, span.left);
}

/// One empty column put into every line of the table beside [column].
String _columnPutIn(String value, int anchor, int column, {required bool after}) {
  final _TableAt? table = _tableAt(value, anchor);

  if (table == null) {
    return value;
  }

  return _rewriteLines(value, table.lines, (String text, _TableLine line, int index) {
    // A row shorter than the column is already empty there.
    if (column >= line.cells.length) {
      return text;
    }

    final _TableCell cell = line.cells[column];
    final String content = index == 1 ? '---' : '';
    final bool last = column == line.cells.length - 1;
    // A row with no pipe on the side the cell goes on has to be given one, or
    // an empty cell at either end is read as no cell at all.
    final int at = (after ? cell.to : cell.from) - line.start;
    final String written = after
        ? (!last || line.closed ? '| $content ' : ' | $content |')
        : (column > 0 || line.opened ? ' $content |' : '| $content | ');

    return text.substring(0, at) + written + text.substring(at);
  });
}

/// Columns after the columns the selection covers, or before them, as many as
/// it covers.
EditState? _addColumn(EditState state, {required bool after}) {
  final _TableSpan? span = _spanAt(state.value, state.start, state.end);

  if (span == null) {
    return null;
  }

  final int anchor = span.table.lines.first.start;
  String next = state.value;

  for (int count = span.left; count <= span.right; count += 1) {
    next = _columnPutIn(next, anchor, after ? span.right : span.left, after: after);
  }

  return _caretAfter(next, anchor, span.table.row, after ? span.right + 1 : span.left);
}

/// One column taken out of every line of the table.
String _columnTakenFrom(String value, int anchor, int column) {
  final _TableAt? table = _tableAt(value, anchor);

  if (table == null) {
    return value;
  }

  return _rewriteLines(value, table.lines, (String text, _TableLine line, int index) {
    if (column >= line.cells.length) {
      return text;
    }

    final _TableCell cell = line.cells[column];
    final int from = cell.from - line.start;
    final int to = cell.to - line.start;
    final String out;

    if (line.cells.length == 1) {
      // A short row with nothing else in it keeps a pipe, or it would be a
      // blank line and the end of the table.
      out = text.substring(0, from) + (line.opened || line.closed ? ' ' : '|') + text.substring(to);
    } else if (column < line.cells.length - 1 || line.closed) {
      // The cell and the pipe after it, and at the open front of a row the
      // space the next cell's words were set off from that pipe with.
      final String rest = text.substring(to + 1);

      out = text.substring(0, from) + (column == 0 && !line.opened ? rest.trimLeft() : rest);
    } else {
      out = text.substring(0, from - 1).trimRight() + text.substring(to);
    }

    // A line with no pipe left in it is not a line of the table any more: a
    // header without one is a paragraph, the delimiter row under it the
    // underline of a heading, and a row of `-` a list item. A row written with
    // no outer pipes is down to one when its second-last cell goes.
    return RegExp(r'(?:^|[^\\])\|').hasMatch(out) ? out : '${out.trimRight()} |';
  });
}

/// The columns the selection covers, taken out. Never every column.
EditState? _removeColumn(EditState state) {
  final _TableSpan? span = _spanAt(state.value, state.start, state.end);

  if (span == null || span.right - span.left + 1 >= span.table.columns) {
    return null;
  }

  final int anchor = span.table.lines.first.start;
  String next = state.value;

  for (int count = span.left; count <= span.right; count += 1) {
    next = _columnTakenFrom(next, anchor, span.left);
  }

  return _caretAfter(next, anchor, span.table.row, span.left > 0 ? span.left - 1 : 0);
}

/// What is written in the cells the selection covers, taken out, and the cells
/// left where they are.
///
/// Deleting the characters between two places in a table takes the pipes
/// between them and the line endings between its rows, which is a table cut in
/// half rather than cells emptied. A cell at the open edge of a row written
/// without its outer pipe is given the pipe, or an empty cell there is no cell.
EditState? _clearCells(EditState state) {
  final _TableSpan? span = _spanAt(state.value, state.start, state.end);

  if (span == null) {
    return null;
  }

  final _TableAt table = span.table;
  final String next = _rewriteLines(state.value, table.lines, (
    String text,
    _TableLine line,
    int index,
  ) {
    if (index == 1 || index < span.top || index > span.bottom || line.cells.isEmpty) {
      return text;
    }

    String out = text;
    final int last = math.min(span.right, line.cells.length - 1);

    for (int column = last; column >= span.left; column -= 1) {
      final _TableCell cell = line.cells[column];

      out = '${out.substring(0, cell.from - line.start)}  ${out.substring(cell.to - line.start)}';
    }

    if (span.left == 0 && !line.opened) {
      out = '|$out';
    }

    if (last == line.cells.length - 1 && span.right >= last && !line.closed) {
      out = '$out|';
    }

    return out;
  });

  return _caretAfter(next, table.lines.first.start, span.top, span.left);
}

/// The table the caret is in, taken out. See [removeBlock].
EditState? _removeTable(EditState state) {
  final _TableAt? table = _tableAt(state.value, state.start);

  return table == null
      ? null
      : removeBlock(state.value, table.lines.first.start, table.lines.last.end);
}

/// `Shift`+`Enter`: a break inside the block rather than a block of its own.
///
/// Two spaces and a line ending, which is the hard break nearly every Markdown
/// file in the world is written with, however invisible it is. In a table cell
/// it is `<br>`, because a row of a table is one line of the file and a line
/// ending would end the row; that is what every GitHub table writes instead,
/// and what this package draws in a cell. Inside a code block a line ending is
/// a line ending and nothing else, since everything in there is the characters
/// it is.
///
/// The line it starts opens with whatever the containers the caret is in write
/// on every line of themselves: a quotation's `>`, the indentation a list item
/// holds its later lines at. Without it the break took the words out of the
/// quotation they were in — the second line was only a lazy continuation of the
/// first, so the drawn document still showed them quoted and the file said
/// something else, and a `>` typed after it was a second quotation rather than
/// more of the first. Inside a code block the prefix is read off where the
/// block's own line begins rather than out of the line, since a `> ` among the
/// words in there is code and not a quotation. See [_containerOf] and
/// [_codeAt].
///
/// On a line with nothing written on it yet the break is a backslash instead.
/// Two spaces there are a line of spaces and nothing else, which is a blank line
/// and ends the paragraph: the key pressed twice in a row ended the paragraph on
/// the second press and wrote one more blank line on every press after it. A
/// backslash at the end of a line is the other hard break CommonMark has, and
/// the one that can stand on a line of its own, so the key makes as many empty
/// lines as it is pressed. Left at the end of a paragraph with nothing after it,
/// a backslash is drawn as one, where two spaces would be nothing at all — the
/// cost of the empty lines.
///
/// It is the React package's `hardBreak`, where the drawn document answers
/// `insertLineBreak` with the same three, and the parity check compares the two.
EditState hardBreak(EditState state) {
  final String value = state.value;
  final int start = state.start;
  final MdDocument document = documentOf(value);
  final List<MdNode> blocks = <MdNode>[...document.root.children, ...document.footnotes];
  final int from = _lineStartOf(value, start);
  final MdCode? code = _codeAt(blocks, start);
  final ({String lead, String carry, String mark}) line = _containerOf(
    value.substring(from, start),
  );
  final String mark = _tableNodeAt(blocks, start) != null
      ? '<br>'
      : code != null
      ? '\n${_insideOf(value, code, from)}'
      : '${line.mark.trim().isNotEmpty ? '  ' : r'\'}\n${line.carry}';
  final int at = start + mark.length;

  return EditState(value.substring(0, start) + mark + value.substring(state.end), at, at);
}

/// What the line a code block's own characters sit on opens with, which is the
/// prefix of every container the block is inside.
///
/// Read off [MdCode.lines], which says where each line of the code begins in
/// the document, so the answer is the characters between the start of the line
/// and the start of the code on it — `> ` for a block in a quotation, the
/// item's indentation for one in a list, nothing for one at the top of the
/// document. A caret on a fence has no line of code to read, and the fence's
/// own line is the next best thing; there is nothing left to read for a block
/// with neither.
String _insideOf(String value, MdCode code, int from) {
  for (final int place in <int>[code.range.start, ...code.lines]) {
    if (_lineStartOf(value, place) == from) {
      return value.substring(from, place);
    }
  }

  return '';
}

/// The code block a place is inside, read at the edges the way [_verbatimAt]
/// reads them, or `null`.
///
/// That one answers for raw HTML as well, and raw HTML is not this question:
/// the React package's drawn document writes it out as an ordinary run of
/// characters with the caret in it, and gives it the hard break every other run
/// of characters gets.
MdCode? _codeAt(List<MdNode> nodes, int offset) {
  for (final MdNode node in nodes) {
    final int start = node.range.start;
    final int end = node.range.end;

    if (offset <= start || offset > end) {
      continue;
    }

    if (node is MdCode) {
      final bool open = node.content.end == end && node.content.start > start;

      if (offset < end || open) {
        return node;
      }

      continue;
    }

    final MdCode? inside = _codeAt(_blocksIn(node), offset);

    if (inside != null) {
      return inside;
    }
  }

  return null;
}

/// What a keystroke was refused for: a second space, or a second blank line.
enum MawyCrowding {
  /// A second space in a row.
  space,

  /// A second blank line in a row.
  breaks,
}

/// Whether what a keystroke is about to write leaves a longer run of spaces, or
/// of blank lines, than a document written here holds, and which of the two it
/// is. `null` for a keystroke with nothing wrong with it.
///
/// Markdown draws a run of spaces as one space, and a viewer drew one; the
/// field beside it drew all three. So the same document said two different
/// things about itself, with nothing on either side to say which of them the
/// file held. The answer is not to draw the characters — that would mean
/// drawing whitespace the parser throws away — but to refuse the keystroke that
/// writes them, and to say so. A keystroke in front of the character it would
/// write moves the caret past it instead; see [steppedOver].
///
/// Two line endings in a row are the blank line two blocks are separated by, so
/// that is as long as a run of them may be; a third is a second blank line, and
/// an empty paragraph nobody can see the height of. A run of spaces may be one.
///
/// Not in a code block or in raw HTML, where every character is the character
/// it is, not in a table, whose cells this editor sets off from their pipes
/// with spaces of its own, and not in the whitespace a line opens with, which
/// is what nests a list item and what an indented code block is written with.
/// Only a keystroke is asked: a document that arrives with a run in it is left
/// exactly as it came.
///
/// It is the React package's `crowdedBy`, and the parity check compares the two.
MawyCrowding? crowdedBy(String value, int caret) {
  final ({int from, int to}) breaks = _runAround(value, caret, '\n');

  if (breaks.to - breaks.from > 2) {
    return _literalAt(value, caret) ? null : MawyCrowding.breaks;
  }

  final ({int from, int to}) spaces = _runAround(value, caret, ' ');
  final String lead = value.substring(_lineStartOf(value, spaces.from), spaces.from);

  if (spaces.to - spaces.from < 2 || lead.trim().isEmpty) {
    return null;
  }

  return _literalAt(value, caret) ? null : MawyCrowding.space;
}

/// Where the caret goes in place of a space or an `Enter` that [crowdedBy]
/// refuses, or `null` where the keystroke is refused and said out loud.
///
/// A key pressed with the caret in front of the very character it would write —
/// a space in front of a space, `Enter` at the end of a line with a blank line
/// under it — is read as a press for the far side of that character, which is
/// where a second one would have put the caret anyway. So the caret steps over
/// it, and only a press with nothing of the kind left in front of it is refused.
/// `Enter` walks a caret down a run of blank lines a line at a time and is
/// refused on the last of them; a second space after the one a run may have is
/// refused the same way.
///
/// Only for a caret. A selection is replaced by what is typed, and stepping past
/// a character would leave what was selected in place.
///
/// It is the React package's `steppedOver`, and the parity check compares the
/// two.
int? steppedOver(EditState state, String typed) {
  final int start = state.start;

  return start == state.end &&
          (typed == ' ' || typed == '\n') &&
          start < state.value.length &&
          state.value[start] == typed
      ? start + 1
      : null;
}

/// The run of one character a place is inside, from where it starts to where it
/// ends.
({int from, int to}) _runAround(String value, int at, String mark) {
  int from = at;
  int to = at;

  while (from > 0 && value[from - 1] == mark) {
    from -= 1;
  }

  while (to < value.length && value[to] == mark) {
    to += 1;
  }

  return (from: from, to: to);
}

/// Whether a run of whitespace at a place is the characters it is rather than a
/// run nothing draws.
///
/// Inside a code block or raw HTML, where every character is itself, and inside
/// a table, whose cells are set off from their pipes by spaces this editor
/// writes for them: a space typed at the end of a cell's words is beside one of
/// those, and refusing it would be refusing the word.
bool _literalAt(String value, int at) {
  final MdDocument document = documentOf(value);
  final List<MdNode> blocks = <MdNode>[...document.root.children, ...document.footnotes];

  return _verbatimAt(blocks, at) || _tableNodeAt(blocks, at) != null;
}

/// A block taken out of the document, and the caret where it was.
///
/// The lines it is written on go whole, a container's prefix with them, so a
/// table inside a quotation leaves no `>` behind on a line of its own. Of the
/// blank lines that set it off from the blocks either side, one stays where
/// there was one on both sides, since two blocks still need it between them; at
/// the start or the end of the document there is nothing on one side to be set
/// off from, and it goes too.
EditState removeBlock(String value, int start, int end) {
  bool blank(String line) => RegExp(r'^[ \t>]*$').hasMatch(line);
  final int from = _lineStartOf(value, start);
  final int newline = value.indexOf('\n', end);
  int to = newline == -1 ? value.length : newline + 1;

  if (to < value.length) {
    final int stop = value.indexOf('\n', to);
    final String after = value.substring(to, stop == -1 ? value.length : stop);
    final String? before = from > 0
        ? value.substring(_lineStartOf(value, from - 1), from - 1)
        : null;

    if (blank(after) && (before == null || blank(before))) {
      to = stop == -1 ? value.length : stop + 1;
    }
  }

  final String head = to >= value.length
      ? value.substring(0, from).replaceFirst(RegExp(r'(?:\n[ \t>]*)*\n$'), '')
      : value.substring(0, from);

  return EditState(head + value.substring(to), head.length, head.length);
}

/// How a delimiter cell aligns its column: `left`, `center`, `right` or `none`.
String _alignOf(String cell) {
  final String text = cell.trim();
  final bool left = text.startsWith(':');
  final bool right = text.length > 1 && text.endsWith(':');

  return left && right
      ? 'center'
      : left
      ? 'left'
      : right
      ? 'right'
      : 'none';
}

/// How every column a selection covers is aligned — `left`, `center`, `right`
/// or `none` — where they are all aligned the same way, or `null` where they
/// are not or there is no table.
///
/// What the controls beside a table draw as pressed.
String? tableAlignAt(String value, int start, int end) {
  final _TableSpan? span = value.contains('|') ? _spanAt(value, start, end) : null;

  if (span == null || span.table.lines.length < 2) {
    return null;
  }

  final _TableLine delimiter = span.table.lines[1];
  String? shared;

  for (int column = span.left; column <= span.right; column += 1) {
    final String align = column < delimiter.cells.length
        ? _alignOf(value.substring(delimiter.cells[column].from, delimiter.cells[column].to))
        : 'none';

    if (shared != null && align != shared) {
      return null;
    }

    shared = align;
  }

  return shared;
}

/// The columns a selection covers aligned one way, or back to no alignment
/// where every one of them already is.
///
/// A colon on that side of the dashes in the delimiter row, or on both for the
/// middle. GitHub aligns a column and never a cell, so a column is the narrowest
/// thing there is to align. The dashes stay as many as they were, and what is
/// written around them stays as it was.
EditState? _alignColumns(EditState state, String align) {
  final String value = state.value;
  final _TableSpan? span = _spanAt(value, state.start, state.end);

  if (span == null || span.table.lines.length < 2) {
    return null;
  }

  final _TableLine delimiter = span.table.lines[1];
  final String target = tableAlignAt(value, state.start, state.end) == align ? 'none' : align;
  final List<({int from, int to, String text})> edits = <({int from, int to, String text})>[];

  for (
    int column = span.left;
    column <= math.min(span.right, delimiter.cells.length - 1);
    column += 1
  ) {
    final _TableCell cell = delimiter.cells[column];
    final String text = value.substring(cell.from, cell.to);
    final int from = cell.from + text.length - text.trimLeft().length;
    final int to = math.max(from, cell.to - (text.length - text.trimRight().length));
    final String found = value.substring(from, to).replaceAll(':', '');
    final String dashes = found.isEmpty ? '-' : found;
    final String written = switch (target) {
      'center' => ':$dashes:',
      'left' => ':$dashes',
      'right' => '$dashes:',
      _ => dashes,
    };

    edits.add((from: from, to: to, text: written));
  }

  String next = value;

  for (int index = edits.length - 1; index >= 0; index -= 1) {
    final ({int from, int to, String text}) edit = edits[index];

    next = next.substring(0, edit.from) + edit.text + next.substring(edit.to);
  }

  int move(int at) {
    int shift = 0;

    for (final ({int from, int to, String text}) edit in edits) {
      if (at < edit.from) {
        break;
      }

      if (at < edit.to) {
        return edit.from + shift + math.min(at - edit.from, edit.text.length);
      }

      shift += edit.text.length - (edit.to - edit.from);
    }

    return at + shift;
  }

  return EditState(next, move(state.start), move(state.end));
}

/// One line of a cell, between its edges and the `<br>`s in it.
class _CellLine {
  const _CellLine({
    required this.from,
    required this.to,
    required this.cell,
    required this.first,
    required this.last,
    required this.bare,
  });

  final int from;
  final int to;

  /// The cell it is a line of.
  final _TableCell cell;

  /// Whether it starts the cell, and whether it ends it.
  final bool first;
  final bool last;

  /// Whether the cell starts its row with no pipe in front of it.
  final bool bare;
}

/// What a cell writes a second line with. See `_cellContents` in `render.dart`.
final RegExp _cellBreak = RegExp(r'<br\s*\/?>', caseSensitive: false);

/// A list item's marker at the start of a line of a cell, by the command that writes it.
final Map<MawyCommand, RegExp> _cellMarkers = <MawyCommand, RegExp>{
  MawyCommand.bulletList: RegExp(r'^[-*+] (?!\[[ xX]\] )'),
  MawyCommand.taskList: RegExp(r'^[-*+] \[[ xX]\] '),
  MawyCommand.orderedList: RegExp(r'^\d{1,9}[.)] '),
};

/// Any of those.
final RegExp _cellMarker = RegExp(r'^(?:[-*+] (?:\[[ xX]\] )?|\d{1,9}[.)] )');

/// Every line of a cell.
List<_CellLine> _linesOfCell(String value, _TableCell cell, {required bool bare}) {
  final String text = value.substring(cell.from, cell.to);
  final List<_CellLine> lines = <_CellLine>[];
  int at = 0;

  for (final RegExpMatch found in _cellBreak.allMatches(text)) {
    lines.add(
      _CellLine(
        from: cell.from + at,
        to: cell.from + found.start,
        cell: cell,
        first: at == 0,
        last: false,
        bare: bare,
      ),
    );
    at = found.end;
  }

  lines.add(
    _CellLine(
      from: cell.from + at,
      to: cell.to,
      cell: cell,
      first: at == 0,
      last: true,
      bare: bare,
    ),
  );

  return lines;
}

/// The lines of cells a selection covers: the line of the cell the caret is on,
/// the lines a selection inside one cell touches, and every line of cells
/// selected across a table. `null` outside a table.
List<_CellLine>? _cellLinesAt(EditState state) {
  final String value = state.value;
  final int start = state.start;
  final int end = state.end;
  final int lineStart = _lineStartOf(value, start);
  final int lineEnd = value.indexOf('\n', start);

  // The toolbar asks at every step of the caret, and a line with no pipe on it
  // is not worth a parse to find out it is no row.
  if (start == end &&
      !value.substring(lineStart, lineEnd == -1 ? value.length : lineEnd).contains('|')) {
    return null;
  }

  final _TableSpan? span = _spanAt(value, start, end);

  if (span == null) {
    return null;
  }

  final bool one = span.top == span.bottom && span.left == span.right;
  final List<_CellLine> lines = <_CellLine>[];

  for (int row = span.top; row <= span.bottom; row += 1) {
    if (row == 1 || row >= span.table.lines.length) {
      continue;
    }

    final _TableLine line = span.table.lines[row];

    for (
      int column = span.left;
      column <= math.min(span.right, line.cells.length - 1);
      column += 1
    ) {
      for (final _CellLine each in _linesOfCell(
        value,
        line.cells[column],
        bare: column == 0 && !line.opened,
      )) {
        if (!one || (each.from <= end && start <= each.to)) {
          lines.add(each);
        }
      }
    }
  }

  return lines;
}

/// The marker a command writes, numbered where it is a number.
String _cellMarkerFor(MawyCommand command, int number) => command == MawyCommand.orderedList
    ? '$number. '
    : command == MawyCommand.taskList
    ? '- [ ] '
    : '- ';

/// A list's markers written at the start of the lines of the cells a selection
/// covers, or taken off them.
///
/// A cell of a GitHub table holds one line of the file and no block, so a list
/// cannot be put in one. What can be is the way a list reads: each line of the
/// cell, between the `<br>`s it is written with, opening with the marker an item
/// would, which every renderer draws as those characters at the start of lines
/// of their own. So that is what a list command writes in a cell rather than
/// nothing.
///
/// A line with nothing on it takes a marker only where it is the only line, the
/// way [_togglePrefix] has it, and a number carries on from the line above it in
/// the same cell. A marker is set off from a pipe by a space on either side, or
/// the space after it is trimmed away with the cell's padding.
EditState _toggleCellList(EditState state, MawyCommand command) {
  final List<_CellLine>? lines = _cellLinesAt(state);

  if (lines == null || lines.isEmpty) {
    return state;
  }

  final String value = state.value;
  final RegExp pattern = _cellMarkers[command]!;
  final List<String> texts = lines
      .map((_CellLine line) => value.substring(line.from, line.to).trimLeft())
      .toList();
  final Iterable<String> content = texts.where((String text) => text.trim().isNotEmpty);
  final bool on = content.isNotEmpty && content.every(pattern.hasMatch);
  final List<({int from, int to, String text, bool blank})> edits =
      <({int from, int to, String text, bool blank})>[];
  int number = 0;

  if (command == MawyCommand.orderedList && lines.length == 1 && !lines.first.first) {
    final List<String> above = value
        .substring(lines.first.cell.from, lines.first.from)
        .split(_cellBreak);
    final RegExpMatch? ordinal = above.length < 2
        ? null
        : RegExp(r'^(\d{1,9})[.)] ').firstMatch(above[above.length - 2].trimLeft());

    number = ordinal == null ? 0 : int.parse(ordinal.group(1)!);
  }

  for (int index = 0; index < lines.length; index += 1) {
    final _CellLine line = lines[index];
    final String text = texts[index];
    final int from = line.to - text.length;
    final String old = _cellMarker.firstMatch(text)?.group(0) ?? '';
    // A row that opens with a marker rather than a pipe is a list item, and the
    // end of the table, so a row written without its outer pipes is given one.
    final String pipe = line.first && line.bare ? '| ' : '';

    // Numbered again in every cell.
    if (index > 0 && !identical(lines[index - 1].cell, line.cell)) {
      number = 0;
    }

    if (on) {
      if (old.isNotEmpty) {
        edits.add((from: from, to: from + old.length, text: '', blank: false));
      }

      continue;
    }

    if (text.trim().isEmpty) {
      if (lines.length == 1) {
        number += 1;
        edits.add((
          from: line.from,
          to: line.to,
          text:
              '${pipe.isNotEmpty ? pipe : (line.first ? ' ' : '')}${_cellMarkerFor(command, number)}${line.last ? ' ' : ''}',
          blank: true,
        ));
      }

      continue;
    }

    number += 1;
    edits.add((
      from: from,
      to: from + old.length,
      text: '$pipe${_cellMarkerFor(command, number)}',
      blank: false,
    ));
  }

  String next = value;

  for (int index = edits.length - 1; index >= 0; index -= 1) {
    final ({int from, int to, String text, bool blank}) edit = edits[index];

    next = next.substring(0, edit.from) + edit.text + next.substring(edit.to);
  }

  // A place after a marker is after the one written in its place, and a place
  // on a line with nothing on it is after the marker it was given.
  int move(int at) {
    int shift = 0;

    for (final ({int from, int to, String text, bool blank}) edit in edits) {
      if (edit.blank && edit.from <= at && at <= edit.to) {
        return edit.from + shift + edit.text.trimRight().length + 1;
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
  }

  return EditState(next, move(state.start), move(state.end));
}

/// `Tab` and `Shift`+`Tab` in a table: the lines of the cells a selection covers
/// that open with a list item's marker, nested two spaces further in or brought
/// two back out. `null` where the selection is not all in one table, or covers
/// no such line, and `Tab` is what it is everywhere else.
///
/// Two spaces in front of the marker, which is how a nested item is written
/// everywhere else. The first line of a cell has no line above it to nest under, and the parser
/// takes its spaces off anyway.
EditState? _indentCells(EditState state, {required bool out}) {
  final String value = state.value;
  final int start = state.start;
  final int end = state.end;
  final List<_CellLine>? lines = _cellLinesAt(state);
  final _TableAt? table = lines == null ? null : _tableAt(value, start);

  if (lines == null ||
      table == null ||
      (start != end && _tableAt(value, end)?.lines.first.start != table.lines.first.start)) {
    return null;
  }

  final List<({int from, int to, String text})> edits = <({int from, int to, String text})>[];
  bool listed = false;

  for (final _CellLine line in lines) {
    final String text = value.substring(line.from, line.to);
    final int lead = text.length - text.replaceFirst(RegExp('^ +'), '').length;

    if (!_cellMarker.hasMatch(text.substring(lead).trimLeft())) {
      continue;
    }

    // An item with nowhere to go takes the key and does nothing, as the first
    // item of a list does.
    listed = true;

    if (line.first) {
      continue;
    }

    if (!out) {
      edits.add((from: line.from, to: line.from, text: _indentWidth));
    } else if (lead > 0) {
      edits.add((from: line.from, to: line.from + math.min(lead, _indentWidth.length), text: ''));
    }
  }

  if (!listed) {
    return null;
  }

  String next = value;

  for (int index = edits.length - 1; index >= 0; index -= 1) {
    final ({int from, int to, String text}) edit = edits[index];

    next = next.substring(0, edit.from) + edit.text + next.substring(edit.to);
  }

  int move(int at) {
    int shift = 0;

    for (final ({int from, int to, String text}) edit in edits) {
      if (at < edit.from) {
        break;
      }

      if (at < edit.to) {
        return edit.from + shift;
      }

      shift += edit.text.length - (edit.to - edit.from);
    }

    return at + shift;
  }

  return EditState(next, move(start), move(end));
}

/// Whether every line with words on it, of the cells a selection covers, is an item of this list.
bool _cellListActive(EditState state, MawyCommand command) {
  final Iterable<String> content = (_cellLinesAt(state) ?? const <_CellLine>[])
      .map((_CellLine line) => state.value.substring(line.from, line.to).trimLeft())
      .where((String text) => text.trim().isNotEmpty);

  return content.isNotEmpty && content.every(_cellMarkers[command]!.hasMatch);
}

/// A table of [columns] columns and [rows] rows, the header counted among the
/// rows, where the caret is — or `null` where [MawyTableCommand.insertTable] has
/// nowhere to put one.
///
/// What the toolbar's grid inserts. The keyboard's `Mod`+`Alt`+`T` is the two by
/// two [MawyTableCommand.insertTable] writes.
EditState? tableOfSize(EditState state, int columns, int rows) =>
    _insertTable(state, columns: columns, rows: rows);

/// Where the table a place is inside starts and ends, or `null` outside one.
///
/// What the editor hangs the table's own controls from. Answered without a
/// parse for a document with no pipe in it, which is most of them.
MdRange? tableRangeAt(String value, int offset) {
  if (!value.contains('|')) {
    return null;
  }

  final MdDocument document = documentOf(value);
  final MdTable? table = _tableNodeAt(<MdNode>[
    ...document.root.children,
    ...document.footnotes,
  ], offset);

  return table?.range;
}

/// A table command, or `null` where it has nothing to do.
EditState? runTableCommand(MawyTableCommand command, EditState state) {
  return switch (command) {
    MawyTableCommand.insertTable => _insertTable(state),
    MawyTableCommand.addRowBelow => _addRow(state, below: true),
    MawyTableCommand.addRowAbove => _addRow(state, below: false),
    MawyTableCommand.addColumnAfter => _addColumn(state, after: true),
    MawyTableCommand.addColumnBefore => _addColumn(state, after: false),
    MawyTableCommand.removeRow => _removeRow(state),
    MawyTableCommand.removeColumn => _removeColumn(state),
    MawyTableCommand.clearCells => _clearCells(state),
    MawyTableCommand.alignLeft => _alignColumns(state, 'left'),
    MawyTableCommand.alignCenter => _alignColumns(state, 'center'),
    MawyTableCommand.alignRight => _alignColumns(state, 'right'),
    MawyTableCommand.removeTable => _removeTable(state),
  };
}
