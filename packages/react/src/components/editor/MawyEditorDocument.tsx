'use client';

import * as React from 'react';
import type {
  MawyDirectives,
  MawyHighlight,
  MawyHtmlPolicy,
  MawyImageProps,
  MawyImagePolicy,
  MawyLinkPolicy,
  MawyLinkRel,
  MawyLinkTarget,
  MawyParseOptions,
  MawyUrlResolver
} from '../../types.js';
import {
  crowdedBy,
  indent,
  removeBlock,
  runTableCommand,
  type MawyCommand,
  type MawyCrowding
} from '../../internal/commands.js';
import type { MawyStrings } from '../../internal/i18n.js';
import type {
  MdBlock,
  MdBlockquote,
  MdFootnoteDefinition,
  MdList,
  MdNode,
  MdRange
} from '../../internal/markdown/ast.js';
import { useHighlighter } from '../../internal/highlighter.js';
import { LIVE } from '../../internal/markdown/live.js';
import { documentOf } from '../../internal/markdown/parsed.js';
import {
  firstImage,
  isLineBreakHtml,
  renderBlocks,
  renderFootnotes,
  type RenderContext
} from '../../internal/markdown/render.js';
import {
  MAWY_CELLS,
  NOTE_INDENT,
  besideLink,
  blankAbove,
  blankParagraphs,
  blockAt,
  cellsOnClipboard,
  cellsPasted,
  copiedCells,
  documentAt,
  editFor,
  editForText,
  firstMarkerGone,
  forLabel,
  heldText,
  inLabel,
  listKept,
  markdownFor,
  namedFence,
  openedAt,
  overSpaces,
  reachedBlock,
  stepDown,
  toggledTask,
  trailingBreak,
  typedOver,
  type MawyAim,
  type MawyDrag,
  type MawyEdit
} from '../../internal/editing.js';
import { MAWY_SOURCE, fileFromDataUrl, pastedImagesIn } from '../../internal/images.js';
import { pasteFromHtml } from '../../internal/markdown/paste.js';
import { targetAt, type MawyBlockTarget } from '../../internal/overlays.js';
import { caretBox, caretFromPoint, domAt, rangeOf, sourceAt } from '../../internal/position.js';

export interface MawyEditorDocumentProps {
  value: string;
  /** Told what the caret is inside, of the things a floating bar is for. See `targetAt`. */
  onTarget?: (target: MawyBlockTarget | null) => void;
  /** What colours a code block that names its language. See `MawyEditor.highlight`. */
  highlight?: MawyHighlight;
  onEdit: (edit: MawyEdit) => void;
  /**
   * A keystroke refused for writing a second space in a row or a second blank
   * line, and which of the two it was. See `crowdedBy`.
   */
  onCrowded: (kind: MawyCrowding) => void;
  /** Where the caret is, in the document's own offsets. */
  onSelect: (selection: { start: number; end: number }) => void;
  /**
   * Where the caret is now, as the editor has it. Read to decide which link,
   * image or piece of markup, if any, is drawn as its own source — see
   * `revealedIn` below.
   */
  selection: { start: number; end: number };
  /**
   * Whether the editor has the focus anywhere in it.
   *
   * What is written out is "the thing the caret is inside", and an editor
   * nobody is typing in has no caret to be inside anything — a document that
   * opens with a link would otherwise show its brackets to a reader who has not
   * touched it. The editor rather than this surface, because pressing a button
   * on the toolbar takes the focus out of here and the caret it is about to act
   * on is still the caret.
   */
  focused: boolean;
  onKeyDown: React.KeyboardEventHandler<HTMLElement>;
  readOnly: boolean;
  label: string;
  placeholder?: string;
  parse?: MawyParseOptions;
  html: MawyHtmlPolicy;
  /** Where a link the document wrote opens. See `MawyViewer.linkTarget`. */
  linkTarget?: MawyLinkTarget;
  /** What such a link declares. See `MawyViewer.linkRel`. */
  linkRel?: MawyLinkRel;
  /** How such a link is drawn. See `MawyEditor.links`. */
  links?: MawyLinkPolicy;
  /** How a picture is drawn. See `MawyEditor.images`. */
  images?: MawyImagePolicy;
  /** What draws the constructs this package does not know about. */
  directives?: MawyDirectives;

  /**
   * What draws a picture the document points at.
   *
   * Absent, an `<img>` is written and the browser fetches it. Given one, the
   * application draws it instead:
   *
   * ```tsx
   * <MawyViewer value={document} image={({ src, alt }) => <Image src={src} alt={alt} />} />
   * ```
   *
   * Which is the only way to put a header on the request, send it through a
   * loader of the application's own, answer it out of a cache, or refuse it.
   * Which pictures an application is willing to fetch is not a viewer's
   * decision to make — a document from somewhere else has somebody else's URLs
   * in it, and fetching them all without asking tells whoever wrote them which
   * documents are being read.
   */
  image?: React.ComponentType<MawyImageProps>;

  /**
   * Where a relative URL points. See `MawyUrlResolver`.
   *
   * The drawn surface and the preview are both showing the document, so both
   * resolve its addresses the same way.
   */
  resolveUrl?: MawyUrlResolver;
  /** Put in front of every anchor this drawing gives. See `MawyEditor.anchorPrefix`. */
  anchorPrefix?: string;
  /** Which of `h1` to `h6` the document's own `#` is drawn as. */
  headingBase?: number;
  strings: MawyStrings;
  /**
   * A place the caret was left where nothing is drawn, from the last edit. See
   * `withRoom` below for what is done about it.
   */
  room: number | null;
  /**
   * Where the last edit meant to leave the caret, when the page had nowhere to
   * draw it. A ref rather than a value: it is settled after the drawing, in a
   * layout effect, and what reads it is an event handler rather than a render.
   */
  aim: React.RefObject<MawyAim | null>;
  /**
   * Formatting the caret has been told to hold until something is typed. See
   * `heldText`.
   */
  held: readonly MawyCommand[];
  /**
   * Where the caret is in an empty list item `Tab` is holding a level in until
   * something is written in it, or `null`. See `nestingWaits`.
   */
  nested: number | null;
  /**
   * Files on the clipboard, put in as images. Absent when the application has
   * not said where an image goes, which is when there is nothing to be done
   * with one — see `MawyImageUpload`.
   */
  onImages?: (
    files: readonly File[],
    at: { start: number; end: number },
    after?: string | null
  ) => void;
}

/**
 * The blocks a marker on its own makes, and which draw none of it.
 *
 * `#` is an empty heading to CommonMark and the specification is right about
 * that — but on this surface it is a heading with nothing in it, which draws no
 * characters at all, so the `#` somebody typed disappears as they type it. `-`,
 * `>` and `1.` are the same story with a bullet, a bar or a number left where
 * the text went. See [emptyBlock].
 */
const EMPTIABLE = new Set(['heading', 'list', 'listItem', 'blockquote']);

/**
 * Whether a block is one of those and has nothing written in it yet.
 *
 * Recursive, so that a list holding one empty item is empty and is the node
 * revealed rather than the item inside it — revealing the item would leave the
 * bullet beside the `-` it is a drawing of.
 *
 * A code block is deliberately not on the list. With nothing between its fences
 * it draws nothing either, but the `code` element is a place a caret can be and
 * a keystroke lands in it; and `rules.ts` has already moved the caret off a
 * fence and off a thematic break by the time either could be asked about.
 */
function emptyBlock(node: MdNode): boolean {
  if (!EMPTIABLE.has(node.type)) {
    return false;
  }

  const children = 'children' in node ? (node.children as MdNode[]) : [];

  return children.every(emptyBlock);
}

/**
 * The range of the innermost thing a selection falls entirely inside that is
 * drawn as something other than its own characters, or `null`.
 *
 * Raw HTML that is being drawn rather than shown reached the page through
 * `dangerouslySetInnerHTML`, which is markup React does not know the inside of,
 * and there is nothing on the page for a caret to sit in that is a character of
 * the document. A link and a picture were written out the same way once, for
 * their addresses; they have a bar of their own for those now (see
 * `overlays.ts`), and a picture turning into `![...](...)` under a press at its
 * edge was a picture disappearing.
 *
 * A block written so far as a marker and nothing else is a fifth, for that same
 * reason said about a whole line: `#` draws an empty heading, and somebody who
 * typed it watched the character they typed vanish. Written out it is the `#`
 * again, and the space that would turn it into a heading is one keystroke away
 * rather than an undo away. The outermost such block rather than the innermost,
 * which is what [emptyBlock] recurses for.
 *
 * Entirely inside, so that a range dragged across half a document does not turn
 * all the markup under it into characters.
 *
 * A walk over the tree on every caret move, which sounds worse than it is: a
 * block whose range cannot hold the selection is skipped without being
 * descended into, so a caret in a long document reads one paragraph.
 */
function revealedIn(nodes: readonly MdNode[], start: number, end: number): MdRange | null {
  for (const node of nodes) {
    if (start < node.range.start || end > node.range.end) {
      continue;
    }

    if (
      node.type === 'html' ||
      (node.type === 'inlineHtml' && !isLineBreakHtml(node)) ||
      emptyBlock(node)
    ) {
      return { start: node.range.start, end: node.range.end };
    }

    const children = 'children' in node ? (node.children as MdNode[]) : [];
    const inside = revealedIn(children, start, end);

    if (inside) {
      return inside;
    }
  }

  return null;
}

/**
 * The document, edited in place.
 *
 * What is on screen is a drawing of the Markdown, and the Markdown is what is
 * true. Every `beforeinput` is refused and turned into an edit to that string
 * instead, the string is parsed again, and the drawing is replaced — so the
 * document and the source cannot drift apart, because there is only ever one of
 * them. `internal/editing.ts` holds the rules and `internal/position.ts` moves
 * between the two ways of saying where something is.
 *
 * What this surface can edit is anywhere there is text to type in — a
 * paragraph, a heading, a list item, a quotation, a table cell, a code block —
 * along with the shorthands that turn into formatting as they are typed.
 * `internal/rules.ts` holds the two of those that are not simply the parser
 * keeping up. A link, an image and raw HTML being *drawn* rather than shown
 * have nothing on the page a caret can sit in, so the one the caret is inside is
 * written out as its own characters instead. See `revealedIn`.
 *
 * An input method is the one thing that cannot be refused, and it is handled
 * the other way round: the browser is left alone for the length of a
 * composition and what it did is read back when the composition ends. Korean is
 * composed a jamo at a time, and a surface that answered every one of them with
 * "no" would be a surface that cannot write Korean at all.
 */
export const MawyEditorDocument = React.forwardRef<HTMLElement, MawyEditorDocumentProps>(
  function MawyEditorDocument(
    {
      value,
      onTarget,
      highlight,
      onEdit,
      onCrowded,
      onSelect,
      selection,
      focused,
      onKeyDown,
      readOnly,
      label,
      placeholder,
      parse,
      html,
      linkTarget,
      linkRel,
      links,
      images,
      directives,
      image,
      resolveUrl,
      anchorPrefix,
      headingBase,
      strings,
      room,
      aim,
      held,
      nested,
      onImages
    },
    ref
  ) {
    const root = React.useRef<HTMLDivElement>(null);
    const composing = React.useRef(false);
    /** The run a drag has taken out and not yet put back. See `MawyDrag`. */
    const drag = React.useRef<MawyDrag>({ taken: null });
    const composed = React.useRef<{
      host: Node;
      before: string;
      start: number;
      /** Where in the run the caret was when the composition began. */
      offset: number;
      /**
       * Whether the caret was between two things in an element with words in
       * it rather than inside a run of text — after a line break in a cell, at
       * the start of a cell a drag selected. What the browser writes there is a
       * run of text of its own, which nothing can take back out by hand.
       */
      between: boolean;
      /** The selection the composition began over, where it ran past one run of text. */
      over: { start: number; end: number } | null;
      /**
       * Where what is composed goes when the caret began at the outer edge of a
       * link: beside the link rather than into its words. See `besideLink`.
       */
      beside: number | null;
    } | null>(null);
    /**
     * Which way the last key meant to take the caret, until a press takes over.
     * A press has answers of its own for the places between blocks. See `opened`.
     */
    const arrowed = React.useRef<'forwards' | 'backwards' | null>(null);
    /** Whether the key the next input answers is `Enter` under `Shift`. */
    const shifted = React.useRef(false);
    /** Where the words of a fence just opened start. See `namedFence`. */
    const fence = React.useRef<number | null>(null);
    /** Bumped to throw the drawing away and make it again from the document. */
    const [generation, setGeneration] = React.useState(0);
    const gfm = parse?.gfm ?? true;
    const breaks = parse?.breaks ?? false;
    const definitionLists = parse?.definitionLists ?? true;
    const headingIds = parse?.headingIds ?? true;
    const frontmatter = parse?.frontmatter ?? true;
    const typographer = parse?.typographer ?? false;
    const autolinkSchemes = parse?.autolinkSchemes ?? false;
    const typographerQuotes = parse?.typographerQuotes;

    /**
     * What the listeners below read, kept somewhere they can read it later.
     *
     * `beforeinput` is the one place the browser is told no, so it is a
     * listener on the element rather than a delegated one — and what it needs
     * to answer with is the document, which changes on every keystroke. An
     * effect that closed over the document would take both listeners off the
     * element and put them back for every character typed. They are bound once
     * and read the latest of these instead.
     *
     * Written in a layout effect rather than during the render: a render React
     * throws away must not be able to leave anything behind here, and a
     * keystroke cannot arrive between the tree being changed and this.
     */
    const options = React.useMemo(
      () => ({
        gfm,
        breaks,
        definitionLists,
        headingIds,
        frontmatter,
        typographer,
        autolinkSchemes,
        typographerQuotes
      }),
      [
        gfm,
        breaks,
        definitionLists,
        headingIds,
        frontmatter,
        typographer,
        autolinkSchemes,
        typographerQuotes
      ]
    );
    const latest = React.useRef({
      value,
      readOnly,
      onEdit,
      onCrowded,
      onSelect,
      onImages,
      options,
      held,
      nested
    });

    React.useLayoutEffect(() => {
      latest.current = {
        value,
        readOnly,
        onEdit,
        onCrowded,
        onSelect,
        onImages,
        options,
        held,
        nested
      };
      selectionRef.current = selection;
    });

    /** Where the caret is, where a callback made once can read it. */
    const selectionRef = React.useRef(selection);

    React.useImperativeHandle(ref, () => root.current as HTMLElement);

    const document_ = React.useMemo(() => documentOf(value, options), [value, options]);
    // The same highlighter the preview is given, asked for the same way: not
    // until the document has a fenced code block with a language on it.
    const highlighter = useHighlighter(highlight, document_);
    /** The footnote the caret was left inside, which draws its room itself. */
    const inNote = React.useMemo(
      () => noteFor(document_.footnotes, room, value),
      [document_, room, value]
    );
    /**
     * The hard break the caret is under with nothing written after it yet, which
     * the page is told to draw for as long as the caret is there. Two numbers, so
     * that a caret moving about does not draw the document again at every step.
     * See `trailingBreak` and `withBreak`.
     */
    const [brokenFrom, brokenTo] = React.useMemo(() => {
      const spot =
        focused && selection.start === selection.end ? trailingBreak(value, selection.start) : null;

      return spot ? [spot.start, spot.end] : [-1, -1];
    }, [focused, selection.end, selection.start, value]);
    const blocks = React.useMemo(
      () =>
        withBreak(
          withNesting(
            withRoom(document_.root.children, inNote ? null : room, value, document_.footnotes),
            nested
          ),
          brokenFrom,
          brokenTo
        ),
      [brokenFrom, brokenTo, document_, inNote, nested, room, value]
    );
    const footnotes = React.useMemo(
      () => new Map(document_.footnotes.map((footnote) => [footnote.label, footnote])),
      [document_]
    );
    /**
     * The link or image the caret is inside, which is drawn as its own
     * characters rather than as what it means.
     *
     * A drawn `<a>` puts its words on the page and never its `(url)`, so a
     * destination has nowhere for a caret to be and nothing for a keystroke to
     * land on — which is why `[](url)` from the toolbar could not be typed
     * over. Written out, it is the source one character for one, and every rule
     * this surface already has works on it unchanged.
     *
     * Only the one the selection is entirely inside — a range dragged across
     * half a document turns nothing into markup under the pointer.
     */
    const reveal = React.useMemo(
      () => (focused ? revealedIn(document_.root.children, selection.start, selection.end) : null),
      [document_, focused, selection.start, selection.end]
    );
    /**
     * The spaces the caret is after at the end of a line, which the page is
     * told to draw. See `spaces` in `render.tsx`.
     *
     * Two numbers rather than an object, so that a caret moving about a
     * document with no such spaces in front of it does not draw the document
     * again at every step.
     */
    const [spacesFrom, spacesTo] = React.useMemo(() => {
      const at = selection.start;
      let from = at;

      while (from > 0 && (value[from - 1] === ' ' || value[from - 1] === '\t')) {
        from -= 1;
      }

      const stop = value.indexOf('\n', at);
      const rest = value.slice(at, stop === -1 ? value.length : stop);

      return focused && selection.end === at && from < at && /^[ \t]*(?:\||$)/.test(rest)
        ? [from, at]
        : [-1, -1];
    }, [focused, selection.end, selection.start, value]);
    const spaces = React.useMemo(
      () => (spacesFrom === -1 ? null : { start: spacesFrom, end: spacesTo }),
      [spacesFrom, spacesTo]
    );
    /**
     * A task's box pressed on the page, written into the document. The caret
     * stays where it was: the box is one character either way.
     */
    const onTask = React.useCallback((at: number) => {
      const now = latest.current;
      const next = now.readOnly ? null : toggledTask(now.value, at);

      if (next !== null) {
        now.onEdit({ value: next, caret: selectionRef.current.start });
      }
    }, []);
    /**
     * What the caret is inside, of the things a floating bar is for, told to
     * the editor, which hangs the bar. Only while there is a caret to be inside
     * anything and a document it could change.
     */
    const target = React.useMemo(
      () =>
        focused && !readOnly
          ? targetAt(document_.root.children, selection.start, selection.end, value)
          : null,
      [document_, focused, readOnly, selection.end, selection.start, value]
    );

    React.useEffect(() => {
      onTarget?.(target);
    }, [onTarget, target]);

    /**
     * Whether what is selected is one picture and nothing else, which is what a
     * press on a picture leaves. The selection is what `Delete` and the next
     * letter act on, so it stays; the browser's tint over it goes, since the
     * bar beside the picture already says it is the one being acted on, and a
     * picture washed over in blue reads as a picture that has stopped loading.
     */
    const pictureSelected =
      target?.kind === 'image' &&
      selection.start === target.range.start &&
      selection.end === target.range.end;

    /**
     * The picture selected, marked so that it can be drawn as selected.
     *
     * The browser's tint is taken off it above, and the bar beside it is above
     * it and can be off the screen, so a picture pressed looked like a picture
     * nothing had happened to. Set on the element rather than through the
     * drawing: the whole document would be drawn again for a press.
     */
    const pictureRange = pictureSelected ? `${selection.start},${selection.end}` : null;

    React.useLayoutEffect(() => {
      const picture = pictureRange
        ? root.current?.querySelector(`img[data-mawy-range="${pictureRange}"]`)
        : null;

      picture?.setAttribute('data-mawy-picked', '');

      return () => picture?.removeAttribute('data-mawy-picked');
    }, [pictureRange]);

    /**
     * The divider selected, marked so that it can be drawn as selected, the
     * way a picture is: a browser draws no tint over one. Set on the element as
     * the selection changes, rather than through the drawing. See
     * `selectedRule`.
     */
    React.useEffect(() => {
      const element = root.current;

      if (!element) {
        return;
      }

      const owner = element.ownerDocument;
      let marked: Element | null = null;
      const mark = () => {
        const rule = selectedRule(element);

        if (rule !== marked) {
          marked?.removeAttribute('data-mawy-picked');
          rule?.setAttribute('data-mawy-picked', '');
          marked = rule;
        }
      };

      owner.addEventListener('selectionchange', mark);

      return () => {
        owner.removeEventListener('selectionchange', mark);
        marked?.removeAttribute('data-mawy-picked');
      };
    }, []);

    /** Which picture is fetched with the page rather than when it is reached. */
    const picture = React.useMemo(() => firstImage(document_.root.children), [document_]);
    const context: RenderContext = React.useMemo(
      () => ({
        html,
        highlighter,
        strings,
        footnotes,
        directives,
        image,
        resolveUrl,
        anchorPrefix,
        headingBase,
        linkTarget,
        linkRel,
        links,
        images,
        firstImage: picture,
        source: value,
        reveal,
        spaces,
        onTask: readOnly ? undefined : onTask,
        live: LIVE,
        editing: true
      }),
      [
        html,
        highlighter,
        strings,
        footnotes,
        directives,
        image,
        resolveUrl,
        anchorPrefix,
        headingBase,
        linkTarget,
        linkRel,
        links,
        images,
        picture,
        value,
        reveal,
        spaces,
        readOnly,
        onTask
      ]
    );

    /**
     * The document, drawn.
     *
     * Kept until the blocks or the context change, which is the boundary the
     * viewer has had all along and this surface had not. This component
     * re-renders for everything the editor around it does — a caret moving, a
     * toolbar button lighting up, a query being typed into the find bar — and
     * every one of those was the whole document built again as elements. React
     * skips a subtree whose element it has already seen.
     */
    const notes = React.useMemo(
      () => withNoteRoom(document_.footnotes, inNote, room),
      [document_, inNote, room]
    );
    const content = React.useMemo(
      () => (
        <>
          {renderBlocks(blocks, context)}
          {renderFootnotes(notes, context)}
        </>
      ),
      [blocks, notes, context]
    );

    /**
     * The caret, put back after a reveal changed what is under it.
     *
     * Drawing a link as markup and drawing it back again both replace the nodes
     * the selection was anchored in, and a selection whose nodes are gone is a
     * caret that has left the surface. Nothing was edited, so the editor's own
     * restoring — which runs after an edit — has nothing to run for; this is the
     * same job for the other reason.
     *
     * Compared by where it is rather than by which object says so, since every
     * selection reads it afresh: a selection that left the same thing revealed
     * was put back all the same, collapsed to its start, so `Mod`+`A` over a
     * document that was a `#` and nothing else selected nothing, and the
     * `Delete` after it had nothing to take. And put back whole, so that a
     * selection that changed what is revealed is still the selection it was.
     */
    const drawnReveal = React.useRef(reveal);

    React.useLayoutEffect(() => {
      const element = root.current;
      const was = drawnReveal.current;

      drawnReveal.current = reveal;

      if (
        !element ||
        (was?.start === reveal?.start && was?.end === reveal?.end) ||
        composing.current ||
        !focused
      ) {
        return;
      }

      const owner = element.ownerDocument;

      // Only when the caret was in here to begin with. A reveal that changed
      // because the document did, with the focus somewhere else entirely, has
      // no caret of ours to put back.
      if (!element.contains(owner.getSelection()?.anchorNode ?? null)) {
        return;
      }

      const at = domAt(element, selection.start, value);
      const to = selection.end === selection.start ? at : domAt(element, selection.end, value);

      if (!at || !to) {
        return;
      }

      const range = owner.createRange();

      range.setStart(at.node, at.offset);
      range.setEnd(to.node, to.offset);
      owner.getSelection()?.removeAllRanges();
      owner.getSelection()?.addRange(range);
    }, [focused, reveal, selection.start, selection.end, value]);

    /**
     * `beforeinput` rather than React's `onBeforeInput`, and a listener of our
     * own rather than a delegated one: this is the only place the browser is
     * told no, and it has to be told before it touches the tree.
     */
    React.useEffect(() => {
      const element = root.current;

      if (!element) {
        return;
      }

      const refuse = (event: Event) => {
        // `Shift`+`Enter` is a line break whatever the browser calls it, which
        // is not the same thing everywhere. The source reads the key as well.
        const input =
          shifted.current && (event as InputEvent).inputType === 'insertParagraph'
            ? new InputEvent('beforeinput', { inputType: 'insertLineBreak' })
            : (event as InputEvent);

        // A composition is the one thing the browser is allowed to do to this
        // tree. Refusing an `insertCompositionText` is refusing the composition
        // itself, and an editor that does that to a Korean keyboard eats
        // characters. What it did is read back in `compositionend` below.
        if (composing.current && /Composition/.test(input.inputType)) {
          return;
        }

        event.preventDefault();

        const now = latest.current;

        // Anything else that arrives before the composition has said it is
        // over is a change to a tree nothing is reading back yet.
        if (now.readOnly || composing.current) {
          return;
        }

        // The word a fence was just opened for. See `namedFence`.
        const fenced = fence.current;

        if (input.inputType !== 'insertText' && input.inputType !== 'deleteContentBackward') {
          fence.current = null;
        }

        if (input.inputType === 'insertParagraph' && fenced !== null) {
          const named = namedFence(now.value, fenced, selectionRef.current.start);

          if (named) {
            now.onEdit(named);

            return;
          }
        }

        const edit = editFor(
          input,
          element,
          now.value,
          aim.current,
          now.options,
          drag.current,
          now.held,
          now.nested
        );

        if (!edit) {
          return;
        }

        if (edit.fence) {
          fence.current = edit.caret;
        }

        /*
         * A space or an `Enter` that would leave a second space in a row or a
         * second empty paragraph is refused and said out loud instead, so this
         * surface and the source can only ever show the same document.
         *
         * `Enter` is asked about the paragraph it was pressed in rather than
         * about the line endings its edit writes: here one press writes the
         * blank lines a new paragraph is made of, and the same count means
         * something else on the source, where a press writes one line ending.
         * An empty item, an empty quoted line and an empty line of a code block
         * are all somewhere `Enter` still has work to do, and `breakAt` has
         * already done it by the time this is asked.
         *
         * A paragraph drawn straight under the document, because only those
         * are the blank lines the document holds. The one drawn inside a
         * quotation is the room a caret was given on a line the parser reads
         * as blank, and `Enter` there is how a quotation is left — the very
         * work this would be refusing. See `withinQuote`.
         *
         * Only those two keys: `Shift`+`Enter` writes the two spaces a hard
         * break is made of, and a paste is left exactly as it came. See
         * `crowdedBy`.
         *
         * Before either is refused, a caret in front of what the key would
         * write steps over it: into the empty paragraph under the line, down
         * out of an empty paragraph, past a space. Only the press with nothing
         * left to step over is refused. See `stepDown` and `overSpaces`.
         */
        const anchor = element.ownerDocument.getSelection();
        const block = blockAt(element, anchor?.anchorNode ?? element);
        const collapsed = Boolean(anchor?.isCollapsed && anchor.anchorNode);
        const below =
          input.inputType === 'insertParagraph' && collapsed && anchor?.anchorNode
            ? stepDown(
                element,
                anchor.anchorNode,
                anchor.anchorOffset,
                now.value,
                aim.current,
                now.options
              )
            : null;

        if (below !== null) {
          now.onEdit({ value: now.value, caret: below });

          return;
        }

        const crowding: MawyCrowding | null =
          input.inputType === 'insertParagraph'
            ? (block?.tagName === 'P' && !block.firstChild && block.parentElement === element) ||
              (collapsed &&
                anchor?.anchorNode &&
                blankAbove(element, anchor.anchorNode, anchor.anchorOffset))
              ? 'break'
              : null
            : input.inputType === 'insertText' && input.data === ' '
              ? crowdedBy({ value: edit.value, caret: edit.caret })
              : null;
        const over =
          crowding === 'space' && collapsed ? overSpaces(now.value, edit.caret - 1) : null;

        if (crowding && !over) {
          now.onCrowded(crowding);

          return;
        }

        now.onEdit(over ?? edit);
      };

      /**
       * A paste comes in as its own event rather than through `beforeinput`,
       * because that is the one every browser puts the clipboard on. What is on
       * it as HTML is read back as Markdown; what is on it as text is text.
       */
      const paste = (event: ClipboardEvent) => {
        event.preventDefault();

        const now = latest.current;

        if (now.readOnly) {
          return;
        }

        // A picture this editor put on the clipboard, which is already what it
        // is written as. See `copied`.
        const own = event.clipboardData?.getData(MAWY_SOURCE);

        if (own) {
          const edit = editForText(element, now.value, own, aim.current, now.options, now.nested);

          if (edit) {
            now.onEdit(edit);
          }

          return;
        }

        const selection = element.ownerDocument.getSelection();
        const where = selection?.anchorNode;
        // A directive's label takes words and nothing else, the way a code
        // block takes characters and nothing else. See `forLabel`.
        const label = Boolean(where && inLabel(element, where));
        const literal = Boolean(where && blockAt(element, where)?.tagName === 'PRE') || label;
        const images = now.onImages && !literal ? pastedImagesIn(event.clipboardData) : [];

        /**
         * What is selected, in the document's offsets.
         *
         * The range rather than the anchor, which is the end of a selection made
         * backwards: what is selected is replaced, whichever way it was dragged.
         */
        const selected = () => {
          const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
          const from =
            range &&
            documentAt(element, range.startContainer, range.startOffset, now.value, aim.current);
          const to =
            range &&
            documentAt(element, range.endContainer, range.endOffset, now.value, aim.current);
          const start = from ?? now.value.length;

          return { start, end: Math.max(start, to ?? start) };
        };

        // Cells copied out of a table, into a table: written into the cells from
        // the one the caret is in, as a spreadsheet pastes a range. One cell is
        // its words, put in where the caret is like any other words. See
        // `cellsPasted`.
        const cell = Boolean(where && /^T[DH]$/.test(blockAt(element, where)?.tagName ?? ''));
        const cells = cell ? cellsOnClipboard(event.clipboardData, now.options) : null;

        if (cells && (cells.length > 1 || cells[0].length > 1)) {
          const edit = cellsPasted(now.value, selected().start, cells, now.options);

          if (edit) {
            now.onEdit(edit);

            return;
          }
        }

        if (images.length) {
          // A file on the clipboard with no markup beside it is a screenshot.
          // Inside a code block it is not one, because everything in there is
          // the characters it is.
          now.onImages?.(images, selected());

          return;
        }

        // Pictures carried inline, as bytes, go where the application says an
        // image goes. See `pasteFromHtml`.
        const pasted =
          now.onImages && !literal
            ? pasteFromHtml(
                event.clipboardData?.getData('text/html') ?? '',
                event.clipboardData?.getData('text/rtf') ?? ''
              )
            : null;

        if (pasted?.images.length) {
          const edit = pasted.markdown
            ? editForText(element, now.value, pasted.markdown, aim.current, now.options)
            : null;
          const start = edit ? edit.caret - pasted.markdown.length : 0;
          const range = edit ? null : selected();

          if (edit) {
            now.onEdit(edit);
          }

          for (const image of pasted.images) {
            const file = fileFromDataUrl(image.url, image.alt);

            if (file) {
              now.onImages?.(
                [file],
                range ?? { start: start + image.at, end: start + image.at },
                edit?.value ?? null
              );
            }
          }

          return;
        }

        // Into a table cell, on the one line a cell is: a line ending would end
        // the row, so each is the `<br>` a cell writes one with, and a pipe is
        // escaped, or it would be the edge of a cell of its own.
        const text = cells ? (cells[0][0] ?? '') : markdownFor(event.clipboardData, literal);
        const edit = editForText(
          element,
          now.value,
          label
            ? forLabel(text)
            : cell
              ? text.replace(/\r?\n/g, '<br>').replace(/(?<!\\)\|/g, '\\|')
              : text,
          aim.current,
          now.options,
          now.nested
        );

        if (edit) {
          now.onEdit(edit);
        }
      };

      /**
       * A picture copied or cut, as the Markdown it is written with.
       *
       * What the browser would have put on the clipboard is the picture's alt
       * text and a copy of the `<img>`, and pasting that here read the markup
       * back: a picture carried inline went through the application's upload
       * as a new file under a made-up name, and came back as another picture.
       * So the plain text is what is written in the document, the markup is one
       * clean `<img>` for anywhere else, and a third kind says it came from an
       * editor, so that a paste in here is put in as it is.
       */
      const copied = (event: ClipboardEvent) => {
        const now = latest.current;
        // More than one cell of a table: the cells, rather than the table they
        // are drawn in. See `copiedCells`.
        const cells = event.clipboardData
          ? copiedCells(element, now.value, aim.current, now.options)
          : null;

        if (cells && event.clipboardData) {
          event.preventDefault();
          event.clipboardData.setData('text/plain', cells.text);
          event.clipboardData.setData('text/html', cells.html);
          event.clipboardData.setData(MAWY_CELLS, JSON.stringify(cells.cells));

          // Refused here, the cut never reaches `beforeinput`, so the cells are
          // emptied here too, the way a deletion over them empties them.
          const cleared =
            event.type === 'cut' && !now.readOnly
              ? runTableCommand('clearCells', {
                  value: now.value,
                  start: cells.start,
                  end: cells.end
                })
              : null;

          if (cleared) {
            now.onEdit({ value: cleared.value, caret: cleared.start });
          }

          return;
        }

        const picture = selectedPicture(element);
        const range = picture ? rangeOf(picture) : null;

        if (!picture || !range || !event.clipboardData) {
          return;
        }

        const written = now.value.slice(range.start, range.end);
        const clean = element.ownerDocument.createElement('img');

        clean.alt = (picture as HTMLImageElement).alt;
        clean.src = (picture as HTMLImageElement).src;

        event.preventDefault();
        event.clipboardData.setData('text/plain', written);
        event.clipboardData.setData('text/html', clean.outerHTML);
        event.clipboardData.setData(MAWY_SOURCE, written);

        if (event.type === 'cut' && !now.readOnly) {
          now.onEdit({
            value: now.value.slice(0, range.start) + now.value.slice(range.end),
            caret: range.start
          });
        }
      };

      // A drag that ended without a drop in here — outside the surface, or
      // nowhere at all — leaves a run written down and nothing to do with it.
      // Forgotten here rather than at the next edit, so that a drop from
      // somewhere else later cannot be answered with it.
      const dragged = () => {
        drag.current.taken = null;
      };

      element.addEventListener('beforeinput', refuse);
      element.addEventListener('paste', paste);
      element.addEventListener('copy', copied);
      element.addEventListener('cut', copied);
      element.addEventListener('dragend', dragged);

      return () => {
        element.removeEventListener('beforeinput', refuse);
        element.removeEventListener('paste', paste);
        element.removeEventListener('copy', copied);
        element.removeEventListener('cut', copied);
        element.removeEventListener('dragend', dragged);
      };
    }, [aim]);

    /**
     * `selectionchange` on the document rather than anything on the element:
     * a caret that merely moved fires nothing an element can hear.
     */
    React.useEffect(() => {
      const element = root.current;

      if (!element) {
        return;
      }

      const owner = element.ownerDocument;

      const read = () => {
        const selection = owner.getSelection();

        // A composition moves the caret on every keystroke and reporting each
        // one is a render in the middle of one, which is how a composition dies.
        if (composing.current || !selection?.rangeCount) {
          return;
        }

        const range = selection.getRangeAt(0);

        if (!element.contains(range.startContainer)) {
          return;
        }

        const now = latest.current;

        // Put somewhere a caret has nothing to do. See `strayCaret`.
        if (arrowed.current && selection.isCollapsed && !now.readOnly) {
          const place = strayCaret(
            element,
            range.startContainer,
            range.startOffset,
            arrowed.current === 'forwards'
          );

          if (place) {
            selection.collapse(place.node, place.offset);

            return;
          }
        }

        const start = documentAt(
          element,
          range.startContainer,
          range.startOffset,
          now.value,
          aim.current
        );
        const end = documentAt(
          element,
          range.endContainer,
          range.endOffset,
          now.value,
          aim.current
        );

        if (start !== null && end !== null) {
          // What the commands read, so it stops where the words selected stop.
          // See `reachedBlock`.
          const reached = selection.isCollapsed ? null : reachedBlock(element, range, now.value);

          now.onSelect({
            start: Math.min(start, end),
            end: reached?.last ?? Math.max(start, end)
          });
        }
      };

      owner.addEventListener('selectionchange', read);

      return () => owner.removeEventListener('selectionchange', read);
    }, [aim]);

    /**
     * A composition, from the outside.
     *
     * Nothing is stopped and nothing is drawn again while one is running: the
     * browser owns that run of text until it says it is finished, and any
     * render in between takes the half-composed syllable with it. When it ends,
     * the run is compared with what it said before and the difference is put
     * into the document at the place that run came from.
     */
    React.useEffect(() => {
      const element = root.current;

      if (!element) {
        return;
      }

      const owner = element.ownerDocument;

      const opened = () => {
        composing.current = true;
        composed.current = null;

        const selection = owner.getSelection();

        if (!selection?.rangeCount || !element.contains(selection.anchorNode)) {
          return;
        }

        // A selection across more than one run of text is taken out by the
        // browser to make room for what is composed, and what it takes is the
        // tree between the two ends: the pipes and rows between two cells, the
        // blocks between two paragraphs. That cannot be refused, so the
        // selection is closed onto its start before anything is composed, and
        // what was composed replaces it when the composition ends.
        let over: { start: number; end: number } | null = null;
        const range = selection.getRangeAt(0);

        if (
          !selection.isCollapsed &&
          (range.startContainer !== range.endContainer || range.startContainer.nodeType !== 3)
        ) {
          // A selection of everything starts and ends on the surface itself,
          // which is the start and the end of the document.
          const edge = (node: Node, offset: number) =>
            node !== element
              ? documentAt(element, node, offset, value, aim.current)
              : offset === 0
                ? 0
                : offset >= element.childNodes.length
                  ? value.length
                  : null;
          const from = edge(range.startContainer, range.startOffset);
          const to = edge(range.endContainer, range.endOffset);
          const place = from === null ? null : domAt(element, from, value);

          if (from === null || to === null || !place) {
            return;
          }

          over = { start: Math.min(from, to), end: Math.max(from, to) };
          selection.collapse(place.node, place.offset);
        }

        const node = selection.anchorNode;
        const at = selection.anchorOffset;

        // The run of text the caret is in; the empty block it is in, with
        // nothing to type into yet, which is where a composition straight
        // after `Enter` lands; or the element it is between two things in.
        if (!node || !element.contains(node) || !blockAt(element, node)) {
          return;
        }

        // Anything in the element at all, a picture or a task's box included:
        // only an element with nothing in it can be emptied again afterwards,
        // and emptying one with a picture in it took React's own node away and
        // the whole editor with it on the next render.
        const between = node.nodeType === 1 && Boolean(node.firstChild);
        // Where the run of text starts rather than where the caret is, so the
        // caret's own answer is not the one being asked for here. Between two
        // things there is no run, and the caret's place is the answer.
        const start = sourceAt(element, node, between ? at : 0, value);

        if (start === null) {
          return;
        }

        const before = owner.createRange();

        before.selectNodeContents(node);
        before.setEnd(node, at);

        composed.current = {
          host: node,
          before: contentOf(node),
          start,
          offset: node.nodeType === 3 ? at : between ? before.toString().length : 0,
          between,
          over,
          beside:
            between || over
              ? null
              : besideLink(element, node, at, sourceAt(element, node, at, value) ?? start)
        };
      };

      const closed = (event: CompositionEvent) => {
        composing.current = false;

        const was = composed.current;

        composed.current = null;

        if (readOnly) {
          return;
        }

        if (!was || !element.contains(was.host)) {
          // Nothing was written down to read back, or the browser rearranged
          // the tree rather than changing one run of text inside it. The
          // drawing is thrown away and made again from the document, which is
          // still exactly what it was: a composition that cannot be read is a
          // composition that did not happen, and a tree React did not draw is
          // one the next render fails on.
          if (was || event.data) {
            setGeneration((each) => each + 1);
          }

          return;
        }

        const after = spacedBack(
          composedSpaces(contentOf(was.host), was.before, event.data),
          was.before,
          value.slice(was.start)
        );
        // The run as the document has it, since that is what `after` has been
        // put back into: a no-break space drawn for a space is a space here.
        const written = spacedBack(was.before, was.before, value.slice(was.start));
        const grown = after.length - written.length;
        const typed =
          grown > 0 &&
          after.slice(0, was.offset) === written.slice(0, was.offset) &&
          after.slice(was.offset + grown) === written.slice(was.offset)
            ? after.slice(was.offset, was.offset + grown)
            : '';

        // Composed at the outer edge of a link, where what was composed goes
        // beside the link rather than into its words. See `besideLink`.
        //
        // Chromium writes the run the other side of the `<a>`, as a run of
        // text React never drew, and the words were lost: nothing had changed
        // in the run the composition started in, so there was nothing to read
        // back. The drawing is thrown away and made again from the document,
        // and what the composition itself says it wrote is what goes in.
        if (was.beside !== null) {
          const outside = typed || event.data;

          setGeneration((each) => each + 1);

          if (outside) {
            onEdit({
              value: value.slice(0, was.beside) + outside + value.slice(was.beside),
              caret: was.beside + outside.length
            });
          }

          return;
        }

        if (was.between || was.over) {
          // Between two things the browser wrote a run of text of its own, and
          // the drawing is made again rather than taken apart by hand. A run
          // that was only changed goes back to what React last drew.
          if (was.between) {
            setGeneration((each) => each + 1);
          } else {
            restore(was.host, was.before);
          }

          if (!typed) {
            return;
          }

          if (was.over) {
            onEdit(typedOver(value, was.over.start, was.over.end, typed));

            return;
          }

          onEdit(
            (held.length && blockAt(element, was.host)?.tagName !== 'PRE'
              ? heldText(value, was.start, typed, held)
              : null) ?? {
              value: value.slice(0, was.start) + typed + value.slice(was.start),
              caret: was.start + typed.length
            }
          );

          return;
        }

        if (after === was.before) {
          return;
        }

        const anchor = owner.getSelection()?.anchorNode;
        const caret =
          anchor?.nodeType === 3 && was.host.contains(anchor)
            ? was.start + (owner.getSelection()?.anchorOffset ?? 0)
            : was.start + after.length;

        // What was composed in goes back to what React last drew before the new
        // document is handed over. React compares what it drew against what it
        // is about to draw rather than against what is on the screen, so a run
        // the browser changed underneath it is a run it would not think to
        // change back.
        restore(was.host, was.before);

        // Into an empty list item held a level in, which goes in with what was
        // composed into it, the way it does with a keystroke. See
        // `nestingWaits`.
        const inward =
          !was.before && nested === was.start
            ? indent({ value, start: was.start, end: was.start }, false)
            : null;

        if (inward && inward.value !== value) {
          onEdit(
            heldText(inward.value, inward.start, after, held) ?? {
              value: inward.value.slice(0, inward.start) + after + inward.value.slice(inward.start),
              caret: inward.start + (caret - was.start)
            }
          );

          return;
        }

        // An empty table cell is spaces between two pipes, and composing into
        // one gives the spaces back around the words the way typing into one
        // does. See `editFor`.
        const tag = (was.host as Element).tagName;

        if (!was.before && (tag === 'TD' || tag === 'TH')) {
          let from = was.start;

          while (from > 0 && (value[from - 1] === ' ' || value[from - 1] === '\t')) {
            from -= 1;
          }

          onEdit({
            value: `${value.slice(0, from)} ${after} ${value.slice(was.start)}`,
            caret: from + 1 + (caret - was.start)
          });

          return;
        }

        // Where in the document what was composed goes, where it went in at one
        // place in a run that had words in it already: the place in the run,
        // asked of the run as React drew it again just above. Counted from where
        // the run starts, it was wrong wherever the run is not the characters it
        // was written with — a `\[` drawn as `[` — and the whole run was written
        // back as it was drawn, which took the backslash out.
        const point = typed && was.before ? sourceAt(element, was.host, was.offset, value) : null;

        // Formatting the caret was holding, around what was composed, the way it
        // is around a keystroke. See `heldText`.
        const formatted =
          held.length && typed && blockAt(element, was.host)?.tagName !== 'PRE'
            ? heldText(value, point ?? was.start + was.offset, typed, held)
            : null;

        if (formatted) {
          onEdit(formatted);

          return;
        }

        if (point !== null) {
          onEdit(
            listKept(
              value,
              point,
              {
                value: value.slice(0, point) + typed + value.slice(point),
                caret: point + typed.length
              },
              options
            )
          );

          return;
        }

        // Into an empty paragraph with the blank lines that keep it one, the way
        // a keystroke is. See `openedAt`.
        const opened = was.before
          ? { value, at: was.start }
          : openedAt(element, was.host, value, was.start, options);
        const shift = opened.at - was.start;

        // And under a list the way a keystroke is. See `listKept`.
        onEdit(
          listKept(
            value,
            was.start,
            {
              value:
                opened.value.slice(0, opened.at) +
                after +
                opened.value.slice(opened.at + was.before.length),
              caret: caret + shift
            },
            options
          )
        );
      };

      element.addEventListener('compositionstart', opened);
      element.addEventListener('compositionend', closed);

      return () => {
        element.removeEventListener('compositionstart', opened);
        element.removeEventListener('compositionend', closed);
      };
    }, [value, readOnly, onEdit, aim, held, nested, options]);

    /**
     * The caret, put down by a press rather than by the browser, and whether
     * there was a place in the document to put it.
     *
     * The editor is told where it went straight away rather than on the
     * `selectionchange` that follows. The press gave the editor the focus, and
     * the render the focus causes draws out the link the editor's own record of
     * the caret is inside and puts the caret back where that record says — which,
     * until the editor has been told, is where the caret was before the press.
     */
    const put = (element: HTMLElement, at: { node: Node; offset: number } | null): boolean => {
      const owner = element.ownerDocument;
      const offset = at && documentAt(element, at.node, at.offset, value, aim.current);

      if (!at || offset === null) {
        return false;
      }

      const range = owner.createRange();

      range.setStart(at.node, at.offset);
      range.collapse(true);
      owner.getSelection()?.removeAllRanges();
      owner.getSelection()?.addRange(range);
      onSelect({ start: offset, end: offset });

      return true;
    };

    /**
     * A press in a table cell, and a drag from it, answered here rather than by
     * the browser.
     *
     * A browser selecting text across a table selects the text: a drag from
     * one cell to another covers the rest of the first row and the start of the
     * last, and a drag that starts in the padding of a cell starts at the end
     * of the words in the cell before it. What the table's controls and
     * `Delete` act on is the rectangle of cells between the cell a selection
     * starts in and the cell it ends in, so a drag is made to start in the cell
     * under the pointer and, once it reaches another cell, to cover whole cells
     * from the first to the one under the pointer — the way a table is selected
     * in every editor that has tables. Inside the one cell it is a text
     * selection, as it always was.
     *
     * A second press, `Shift` or any other modifier is the browser's: a word
     * double-clicked, a selection extended.
     */
    const pressCell = (event: React.MouseEvent<HTMLElement>) => {
      const element = root.current;
      const cell = (event.target as Element | null)?.closest?.('td, th');
      const modified = event.shiftKey || event.altKey || event.ctrlKey || event.metaKey;

      if (
        !element ||
        !cell ||
        readOnly ||
        modified ||
        (event.target as Element).closest?.('input') ||
        event.button !== 0 ||
        event.detail > 1 ||
        !element.contains(cell)
      ) {
        return;
      }

      const owner = element.ownerDocument;
      /** Where in a cell a point is, or its nearer edge where the browser says it is not in it. */
      const inCell = (target: Element, x: number, y: number) => {
        const point = caretFromPoint(x, y);

        if (point && target.contains(point.node)) {
          return point;
        }

        const box = target.getBoundingClientRect();

        return {
          node: target,
          offset: x < box.left + box.width / 2 ? 0 : target.childNodes.length
        };
      };
      const anchor = inCell(cell, event.clientX, event.clientY);

      event.preventDefault();
      element.focus({ preventScroll: true });
      put(element, anchor);

      const move = (moved: MouseEvent) => {
        if (!(moved.buttons & 1)) {
          up();

          return;
        }

        const over = owner.elementFromPoint(moved.clientX, moved.clientY)?.closest('td, th');
        const selection = owner.getSelection();

        if (!selection) {
          return;
        }

        if (over && over !== cell && over.closest('table') === cell.closest('table')) {
          selection.setBaseAndExtent(cell, 0, over, over.childNodes.length);
        } else if (over === cell) {
          const point = inCell(cell, moved.clientX, moved.clientY);

          selection.setBaseAndExtent(anchor.node, anchor.offset, point.node, point.offset);
        }
      };

      const up = () => {
        owner.removeEventListener('mousemove', move);
        owner.removeEventListener('mouseup', up);
      };

      owner.addEventListener('mousemove', move);
      owner.addEventListener('mouseup', up);
    };

    /**
     * A press on a picture, which selects the picture.
     *
     * A picture is one thing with no inside for a caret, and a press on it left
     * the caret on one side of it or the other depending on which half was
     * pressed. Selected whole, it is what its bar is for, what `Delete` takes out
     * and what the next letter replaces.
     */
    const pressImage = (event: React.MouseEvent<HTMLElement>) => {
      const element = root.current;
      const picture = event.target as Element;

      // The number of a footnote is drawn with no editing inside it, and a link
      // in a part of the page that is not being edited is a link. Pressed while
      // writing it is a place to put the caret beside rather than a way off it.
      if (picture.closest?.('.mawy-md-footnote-ref')) {
        event.preventDefault();
      }

      if (
        !element ||
        readOnly ||
        picture.tagName !== 'IMG' ||
        !element.contains(picture) ||
        !rangeOf(picture)
      ) {
        return;
      }

      const range = rangeOf(picture)!;
      const selection = element.ownerDocument.getSelection();

      selection?.setBaseAndExtent(
        picture.parentNode!,
        [...picture.parentNode!.childNodes].indexOf(picture as ChildNode),
        picture.parentNode!,
        [...picture.parentNode!.childNodes].indexOf(picture as ChildNode) + 1
      );
      onSelect({ start: range.start, end: range.end });
    };

    /**
     * A paragraph opened under the last block, or over the first, where that
     * block has no line of text around it for a caret to go to.
     *
     * A code block, a divider, raw HTML drawn as elements and a table all end
     * where their own characters end, and one of them ending the document left
     * nowhere after it: a press below put the caret back inside the block, or
     * on nothing at all under a divider, and the arrows stopped at its last
     * line. So the blank lines a paragraph is written with are written, and the
     * caret is put on it. `null` where the block has somewhere to go already.
     */
    const opened = (element: HTMLElement, below: boolean, tables = true): MawyEdit | null => {
      const edge = below ? lastBlock(element) : element.firstElementChild;
      const range = edge ? rangeOf(edge) : null;
      const kind = edge ? blockKind(edge) : '';

      if (!edge || !range || !CLOSED_BLOCK.test(kind) || (kind === 'table' && !tables)) {
        return null;
      }

      if (below) {
        if (value.slice(range.end).trim()) {
          return null;
        }

        const tail = value.endsWith('\n') ? '\n' : '\n\n';

        return { value: value + tail, caret: value.length + tail.length, betweenBlocks: true };
      }

      return value.slice(0, range.start).trim()
        ? null
        : { value: `\n\n${value}`, caret: 0, betweenBlocks: true };
    };

    /**
     * The caret put on a paragraph between the two blocks a press landed
     * between, or `null` where it landed somewhere else.
     *
     * Two dividers one after the other draw nothing between them but the space
     * their own margins leave, and a press there left the caret on the document
     * itself, between two elements: nothing could be typed there, and
     * `Backspace` had neither divider to take away. It goes on the blank line
     * the two blocks are already separated by, and the paragraph drawn for it
     * is the one `room` draws for a caret with nowhere else to be — nothing is
     * written until something is typed into it, so a document nobody changed is
     * left the way it was. Only where the two are on lines with nothing between
     * them at all is a blank line written, because there the caret has no line
     * of its own to go on.
     *
     * A caret the browser put in a text node is a caret with somewhere to be,
     * and a press in the space between two paragraphs is one of those: it goes
     * to the nearest word, as it always has. What says there is nowhere is the
     * browser anchoring it on an element instead. Which gap it was is then read
     * off the press's own `y` rather than off that anchor, because the anchor
     * disagrees from browser to browser — Chromium and WebKit leave it on the
     * document itself between the two blocks, and Firefox puts it at the start
     * of a divider the press was nowhere near. The press happened in one place
     * and the boxes say which two blocks that is between.
     */
    const openedInside = (element: HTMLElement, y: number): MawyEdit | null => {
      const anchor = element.ownerDocument.getSelection()?.anchorNode;

      if (!anchor || anchor.nodeType !== 1 || !element.contains(anchor)) {
        return null;
      }

      const blocks = [...element.children];
      const at = blocks.findIndex((block) => y < block.getBoundingClientRect().top);

      if (at < 1) {
        return null;
      }

      // Beside a paragraph with nothing in it — the one an earlier press here
      // opened, or a blank line's — the press is a press on that paragraph. It
      // was read as a press between two blocks like any other, and wrote a
      // blank line beside the one already there, so a second press a little
      // above or below the first opened a second paragraph.
      const blank = [blocks[at], blocks[at - 1]].find(
        (block) => block.tagName === 'P' && !block.firstChild && rangeOf(block)
      );

      if (blank) {
        return { value, caret: rangeOf(blank)!.start, betweenBlocks: true };
      }

      const top = rangeOf(blocks[at - 1]);
      const bottom = rangeOf(blocks[at]);
      // The line ending that closes the block above, and the line under it.
      const line = top ? value.indexOf('\n', top.end) : -1;

      if (!top || !bottom || line === -1 || value.slice(top.end, bottom.start).trim()) {
        return null;
      }

      return line + 1 < bottom.start
        ? { value, caret: line + 1, betweenBlocks: true }
        : {
            value: `${value.slice(0, line + 1)}\n${value.slice(line + 1)}`,
            caret: line + 1,
            betweenBlocks: true
          };
    };

    /**
     * The arrows at the edges of what a caret can reach, and at the edges of a
     * run of formatting.
     *
     * Past the last line of a code block or the last row of a table that ends
     * the document, `ArrowDown` opens a paragraph under it, and `ArrowUp` over
     * the first block does the same above. See `opened`.
     *
     * At the end of a code span, a bold run or any other formatting, the caret
     * is at one place on the page and at two in the document — in front of the
     * closing marker and after it — and a caret put down there was always the
     * first of those, so a code span at the end of a paragraph could not be
     * typed out of. `ArrowRight` there moves the caret past the marker without
     * moving it on the page, the way a caret is kept beside a space the page
     * does not draw (see `MawyAim`), and the next `ArrowRight` goes on as
     * usual. `ArrowLeft` at the start is the same, read the other way.
     */
    const navigate = (event: React.KeyboardEvent<HTMLElement>): void => {
      const element = root.current;
      const selection = element?.ownerDocument.getSelection();
      const modified = event.shiftKey || event.altKey || event.ctrlKey || event.metaKey;
      const node = selection?.anchorNode;

      // A divider selected by a press on it, taken out with the blank line that
      // set it off. See `selectedRule`.
      if (
        (event.key === 'Backspace' || event.key === 'Delete') &&
        element &&
        !readOnly &&
        !modified
      ) {
        const rule = selectedRule(element);
        const range = rule ? rangeOf(rule) : null;

        if (range) {
          const removed = removeBlock(value, range.start, range.end);

          event.preventDefault();
          onEdit({ value: removed.value, caret: removed.start });

          return;
        }
      }

      // See `firstMarkerGone`.
      if (event.key === 'Backspace' && element && !readOnly && !modified && !composing.current) {
        const edit = firstMarkerGone(element, value, aim.current, options);

        if (edit) {
          event.preventDefault();
          onEdit(edit);
        }

        return;
      }

      if (
        !element ||
        readOnly ||
        modified ||
        composing.current ||
        !selection?.isCollapsed ||
        !node ||
        !element.contains(node) ||
        !/^Arrow(?:Up|Down|Left|Right)$/.test(event.key)
      ) {
        return;
      }

      const offset = selection.anchorOffset;
      const forwards = event.key === 'ArrowDown' || event.key === 'ArrowRight';
      const across = event.key === 'ArrowLeft' || event.key === 'ArrowRight';
      const host = node.nodeType === 1 ? (node as Element) : node.parentElement;
      const cell = across ? null : host?.closest<HTMLTableCellElement>('td, th');

      // Up and down in a table, which is a line of the cell and then the cell
      // above or below. A browser asked to move a caret down out of a cell
      // moves it into the next cell of the same row, which is the next thing
      // after it in the tree and nowhere near under it.
      if (cell && element.contains(cell)) {
        const x = caretBox(selection)?.left ?? cell.getBoundingClientRect().left;

        event.preventDefault();

        if (lineInCell(selection, cell, forwards)) {
          return;
        }

        const row = cell.parentElement as HTMLTableRowElement;
        const edit = edgeOf(row, node, offset, forwards, false) ? opened(element, forwards) : null;

        if (edit) {
          onEdit(edit);

          return;
        }

        const place = cellBeside(cell, forwards, x) ?? pastTable(element, cell, forwards, x);

        if (place) {
          put(element, place);
        }

        return;
      }

      const holder = host?.closest('pre');

      if (holder && element.contains(holder) && edgeOf(holder, node, offset, forwards, across)) {
        const edit = opened(element, forwards);

        if (edit) {
          event.preventDefault();
          onEdit(edit);

          return;
        }
      }

      if (!across) {
        // Into a table from the line above it or below it, which a browser
        // takes to the last cell of the row it arrives in rather than the one
        // under the caret.
        const into = intoTable(element, selection, forwards);

        if (into) {
          event.preventDefault();
          put(element, into);
        }

        return;
      }

      const at = documentAt(element, node, offset, value, aim.current);

      for (
        let mark = host;
        mark && mark !== element && INLINE_MARK.test(mark.tagName) && !mark.closest('pre');
        mark = mark.parentElement
      ) {
        const probe = element.ownerDocument.createRange();

        probe.selectNodeContents(mark);

        if (forwards) {
          probe.setStart(node, offset);
        } else {
          probe.setEnd(node, offset);
        }

        if (probe.toString()) {
          return;
        }

        const range = rangeOf(mark);
        const past = range && (forwards ? range.end : range.start);

        if (
          past !== null &&
          past !== undefined &&
          at !== null &&
          (forwards ? at < past : at > past)
        ) {
          event.preventDefault();
          aim.current = { value, at: past, node, offset };
          onSelect({ start: past, end: past });

          return;
        }
      }
    };

    /** Whether a point on the page is lower than everything the document draws. */
    const belowAll = (element: HTMLElement, y: number) => {
      const last = element.lastElementChild;

      return !last || y > last.getBoundingClientRect().bottom;
    };

    /**
     * A press on the pane around the document, which takes no focus of its own.
     *
     * The document is as wide as the measure, and the pane is as wide as the
     * editor, so there is room either side of it that is not the document. A
     * press there put the caret nowhere, and what was typed next went nowhere
     * with it. Beside a line it is the line — the browser is asked about the
     * nearest point that is inside the document — and below the last block it is
     * the end, the way a press below the last line of a textarea is.
     *
     * `mousedown` with its default prevented, so the focus never leaves the
     * editor on its way back into it. A scroll bar is the pane too, and pressing
     * one is scrolling.
     */
    const pressPane = (event: React.MouseEvent<HTMLDivElement>) => {
      const element = root.current;
      const pane = event.currentTarget;
      const modified = event.shiftKey || event.altKey || event.ctrlKey || event.metaKey;

      if (!element || readOnly || event.target !== pane || event.button !== 0 || modified) {
        return;
      }

      const box = pane.getBoundingClientRect();
      const x = event.clientX - box.left - pane.clientLeft;
      const y = event.clientY - box.top - pane.clientTop;

      if (x < 0 || y < 0 || x >= pane.clientWidth || y >= pane.clientHeight) {
        return;
      }

      event.preventDefault();
      element.focus({ preventScroll: true });

      const inside = element.getBoundingClientRect();
      const point = belowAll(element, event.clientY)
        ? null
        : caretFromPoint(
            Math.min(Math.max(event.clientX, inside.left + 1), inside.right - 1),
            event.clientY
          );

      if (!point || !element.contains(point.node) || !put(element, point)) {
        const edit = opened(element, true, false);

        if (edit) {
          onEdit(edit);

          return;
        }

        put(element, domAt(element, value.length, value));
      }
    };

    /**
     * A click below the last block, on the document itself.
     *
     * The document is at least as tall as the pane, so a press below what is
     * written in it lands on it, and the browser puts the caret down — at the end
     * of the last paragraph or item, except below a table, where Chromium and
     * WebKit put it in the box the table scrolls inside and a keystroke has
     * nowhere to go. Moved to the end of the document on `click` rather than on
     * `mousedown`, so a drag that starts down there still selects, and only while
     * nothing is selected.
     */
    const clickBelow = (event: React.MouseEvent<HTMLDivElement>) => {
      const element = root.current;

      if (
        !element ||
        readOnly ||
        event.target !== element ||
        !element.ownerDocument.getSelection()?.isCollapsed
      ) {
        return;
      }

      // Between two blocks rather than below them all, where the caret the
      // browser put down has nowhere to be. See `openedInside`.
      if (!belowAll(element, event.clientY)) {
        const inside = openedInside(element, event.clientY);

        if (inside) {
          onEdit(inside);
        }

        return;
      }

      // Below a code block, a divider or drawn HTML, a paragraph to type in.
      // Below a table the caret goes into its last cell, as it always has, and
      // `ArrowDown` from its last row is the way out of it.
      const edit = opened(element, true, false);

      if (edit) {
        onEdit(edit);

        return;
      }

      put(element, domAt(element, value.length, value));
    };

    return (
      // Both handlers are for a pointer, and neither is the only way in: the
      // document is a `textbox` a keyboard reaches with `Tab`.
      <div className="mawy-document" onMouseDown={pressPane} onClick={clickBelow}>
        {/*
          A `div` rather than an `article`, which is what this used to be: ARIA
          does not let a document section be a `textbox`, and a role a browser
          refuses is a role a screen reader does not read. The viewer's drawn
          document is still an `article`, because there it is one.
        */}
        <div
          ref={root}
          className="mawy-md mawy-document-body"
          contentEditable={!readOnly}
          suppressContentEditableWarning
          role="textbox"
          aria-multiline="true"
          aria-label={label}
          onKeyDown={(event) => {
            shifted.current = event.key === 'Enter' && event.shiftKey;

            if (/^(?:Arrow|Home$|End$|Page)/.test(event.key)) {
              fence.current = null;
            }

            arrowed.current = /^(?:ArrowUp|ArrowLeft|Home|PageUp)$/.test(event.key)
              ? 'backwards'
              : /^(?:ArrowDown|ArrowRight|End|PageDown)$/.test(event.key)
                ? 'forwards'
                : arrowed.current;
            navigate(event);
            onKeyDown(event);
          }}
          onMouseDown={(event) => {
            arrowed.current = null;
            fence.current = null;
            pressCell(event);
          }}
          onClick={(event) => {
            const element = root.current;
            const selection = element?.ownerDocument.getSelection();

            pressImage(event);

            // A press on a divider selects it, for `Delete` and `Backspace` to
            // take away. See `selectedRule`.
            if (element && !readOnly && pressRule(element, event.target as Element)) {
              return;
            }

            // A press beside a divider leaves the caret beside it on the
            // document itself. The gap between two blocks has an answer of its
            // own. See `strayCaret` and `openedInside`.
            if (
              element &&
              selection?.isCollapsed &&
              selection.anchorNode &&
              event.target !== element &&
              !readOnly
            ) {
              const place = strayCaret(element, selection.anchorNode, selection.anchorOffset, true);

              if (place) {
                put(element, place);
              }
            }
          }}
          data-mawy-picture-selected={pictureSelected ? '' : undefined}
          style={{ '--mawy-placeholder': JSON.stringify(placeholder ?? '') } as React.CSSProperties}
        >
          <React.Fragment key={generation}>{content}</React.Fragment>
        </div>
      </div>
    );
  }
);

/**
 * The picture a selection is exactly, or `null`.
 *
 * A press leaves a selection of one child of the paragraph, and `Shift` with an
 * arrow across a picture leaves the same one.
 */
function selectedPicture(element: HTMLElement): Element | null {
  const selection = element.ownerDocument.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  const child =
    range &&
    range.startContainer === range.endContainer &&
    range.endOffset === range.startOffset + 1 &&
    element.contains(range.startContainer)
      ? range.startContainer.childNodes[range.startOffset]
      : null;

  return child?.nodeName === 'IMG' ? (child as Element) : null;
}

/**
 * The divider a selection is exactly, or `null`.
 *
 * A divider draws no character, so nothing a caret or a drag could do reached
 * it: a press on one put the caret on the next line of words, and the only way
 * to take one away was `Backspace` from the line under it, which a reader had
 * no reason to guess. A press on it selects it the way a press on a picture
 * selects that, and `Delete` or `Backspace` takes it out.
 */
function selectedRule(element: HTMLElement): Element | null {
  const selection = element.ownerDocument.getSelection();
  const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
  const child =
    range &&
    range.startContainer === element &&
    range.endContainer === element &&
    range.endOffset === range.startOffset + 1
      ? element.childNodes[range.startOffset]
      : null;

  return child?.nodeName === 'HR' ? (child as Element) : null;
}

/** A press on a divider, which selects it and says it did. See `selectedRule`. */
function pressRule(element: HTMLElement, target: Element): boolean {
  if (target.tagName !== 'HR' || target.parentElement !== element || !rangeOf(target)) {
    return false;
  }

  const at = [...element.childNodes].indexOf(target);

  element.focus({ preventScroll: true });
  element.ownerDocument.getSelection()?.setBaseAndExtent(element, at, element, at + 1);

  return true;
}

/**
 * Where a caret the keyboard left on a thing with nothing to type into goes
 * instead, or `null` for a caret with somewhere to be.
 *
 * A browser's arrows stop on a divider, and on the box a wide table scrolls
 * inside, either side of the table. Nothing is written from there — a keystroke
 * has no block to be in, so it is refused — and the caret looks as though it is
 * on the line it came from, so every letter typed vanished. And `Cmd`+`Down`
 * under a table ended there too.
 *
 * Stepped over, the way the caret meant to go, to the first run of words or the
 * first block with nothing in it to take a caret. Where there is none that way
 * the document ends in the thing, and it goes back the other way, to the last
 * place before it.
 */
function strayCaret(
  element: HTMLElement,
  node: Node,
  offset: number,
  forwards: boolean
): { node: Node; offset: number } | null {
  const host = node.nodeType === 1 ? (node as Element) : node.parentElement;

  if (blockAt(element, node) || host?.closest('.mawy-md-html, .mawy-md-alert-label')) {
    return null;
  }

  const deepest = (from: Node): Node => {
    let at = from;

    while (at.lastChild) {
      at = at.lastChild;
    }

    return at;
  };
  const search = (ahead: boolean) => {
    const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_ALL);
    const child = node.childNodes[ahead ? offset : offset - 1];
    const step = () => (ahead ? walker.nextNode() : walker.previousNode());
    const first = child ? (ahead ? child : deepest(child)) : null;

    walker.currentNode = first ?? (ahead ? deepest(node) : node);

    for (let at: Node | null = first ?? step(); at; at = step()) {
      const block = blockAt(element, at);

      if (block && at.nodeType === 3 && (at as Text).data.trim()) {
        return { node: at, offset: ahead ? 0 : (at as Text).data.length };
      }

      if (block && at === block && !block.textContent) {
        return { node: at, offset: ahead ? 0 : at.childNodes.length };
      }
    }

    return null;
  };

  return search(forwards) ?? search(!forwards);
}

/** The formatting a caret can be at the edge of, drawn as an element of its own. */
const INLINE_MARK = /^(?:CODE|STRONG|EM|DEL|S)$/;

/** The blocks with no line of text around them for a caret to go on to. See `opened`. */
const CLOSED_BLOCK = /^(?:code|rule|html|table)$/;

/** What kind of block an element drawn straight under the document is. */
function blockKind(element: Element): string {
  return element.matches('.mawy-md-pre')
    ? 'code'
    : element.matches('hr')
      ? 'rule'
      : element.matches('.mawy-md-html')
        ? 'html'
        : element.matches('table, .mawy-md-table-scroll')
          ? 'table'
          : '';
}

/** The last block the document draws, which is before the notes when there are any. */
function lastBlock(element: HTMLElement): Element | null {
  let last = element.lastElementChild;

  while (last && !last.hasAttribute('data-mawy-range')) {
    last = last.previousElementSibling;
  }

  return last;
}

/**
 * The caret moved a line up or down inside the cell it is in, and whether there
 * was a line there to move it to.
 *
 * The browser's own step, because what a line is — a line break, words wrapped
 * at the edge of the cell — is the layout's question. It is taken back where it
 * left the cell or did not change the line.
 */
function lineInCell(selection: Selection, cell: Element, forwards: boolean): boolean {
  const node = selection.anchorNode;
  const offset = selection.anchorOffset;
  const was = caretBox(selection);

  if (!node || !was || typeof selection.modify !== 'function') {
    return false;
  }

  selection.modify('move', forwards ? 'forward' : 'backward', 'line');

  const now = caretBox(selection);

  if (
    selection.anchorNode &&
    cell.contains(selection.anchorNode) &&
    now &&
    (forwards ? now.top > was.top + 1 : now.top < was.top - 1)
  ) {
    return true;
  }

  selection.collapse(node, offset);

  return false;
}

/**
 * The place on the first line of a block, or its last, nearest a point across.
 *
 * Asked of the page at that point first, which is one question. Where the page
 * answers with somewhere else — the bar of a table's controls is over the
 * point, or the block is out of view — each place in the block's text is
 * measured instead, and the block's own edge is the answer where it has none.
 */
function lineOf(block: Element, first: boolean, x: number): { node: Node; offset: number } {
  const box = block.getBoundingClientRect();
  const style = getComputedStyle(block);
  const length = (name: string) => Number.parseFloat(style.getPropertyValue(name)) || 0;
  const line = length('line-height') || length('font-size') * 1.5;
  const y = first
    ? box.top + length('border-top-width') + length('padding-top') + line / 2
    : box.bottom - length('border-bottom-width') - length('padding-bottom') - line / 2;
  const left = box.left + length('padding-left') + 1;
  const right = box.right - length('padding-right') - 1;
  const point = caretFromPoint(Math.min(Math.max(x, left), Math.max(left, right)), y);

  if (point && block.contains(point.node)) {
    return point;
  }

  block.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });

  const range = block.ownerDocument.createRange();
  const walker = block.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let best: { node: Node; offset: number; top: number; apart: number } | null = null;

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (let offset = 0; offset <= (node as Text).data.length; offset += 1) {
      range.setStart(node, offset);
      range.collapse(true);

      const place = range.getClientRects()[0];

      if (!place) {
        continue;
      }

      const apart = Math.abs(place.left - x);
      const higher = best && (first ? place.top < best.top - 1 : place.top > best.top + 1);
      const level = best && Math.abs(place.top - best.top) <= 1;

      if (!best || higher || (level && apart < best.apart)) {
        best = { node, offset, top: place.top, apart };
      }
    }
  }

  return best
    ? { node: best.node, offset: best.offset }
    : { node: block, offset: first ? 0 : block.childNodes.length };
}

/** The cell under a cell, or over it, in the same column. */
function cellBeside(
  cell: HTMLTableCellElement,
  forwards: boolean,
  x: number
): { node: Node; offset: number } | null {
  const row = cell.parentElement as HTMLTableRowElement;
  const rows = [...(cell.closest('table')?.rows ?? [])];
  const next = rows[rows.indexOf(row) + (forwards ? 1 : -1)];
  const into = next?.cells[Math.min(cell.cellIndex, next.cells.length - 1)];

  return into ? lineOf(into, forwards, x) : null;
}

/**
 * Where a line up or down from the caret is, where that line is in a table: the
 * cell of the table's first row or its last nearest the caret across. `null`
 * where the line is not in a table, with the caret left where it was.
 */
function intoTable(
  element: HTMLElement,
  selection: Selection,
  forwards: boolean
): { node: Node; offset: number } | null {
  const node = selection.anchorNode;
  const offset = selection.anchorOffset;
  const x = caretBox(selection)?.left;

  if (!node || x === undefined || typeof selection.modify !== 'function') {
    return null;
  }

  selection.modify('move', forwards ? 'forward' : 'backward', 'line');

  const landed = selection.anchorNode;
  const table = (landed?.nodeType === 1 ? (landed as Element) : landed?.parentElement)?.closest(
    'table'
  );

  selection.collapse(node, offset);

  const row =
    table && element.contains(table) ? table.rows[forwards ? 0 : table.rows.length - 1] : null;
  const cells = row ? [...row.cells] : [];
  const apart = (cell: Element) => {
    const box = cell.getBoundingClientRect();

    return x < box.left ? box.left - x : x > box.right ? x - box.right : 0;
  };
  const into = cells.reduce<HTMLTableCellElement | null>(
    (best, cell) => (!best || apart(cell) < apart(best) ? cell : best),
    null
  );

  return into ? lineOf(into, forwards, x) : null;
}

/**
 * The first place after a table a caret can be, going down from its last row,
 * or the last before it going up from its header.
 */
function pastTable(
  element: HTMLElement,
  cell: Element,
  forwards: boolean,
  x: number
): { node: Node; offset: number } | null {
  const table = cell.closest('.mawy-md-table-scroll') ?? cell.closest('table');

  if (!table) {
    return null;
  }

  const walker = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_ALL);

  walker.currentNode = table;

  for (
    let node = forwards ? walker.nextNode() : walker.previousNode();
    node;
    node = forwards ? walker.nextNode() : walker.previousNode()
  ) {
    if (table.contains(node) || node.contains(table)) {
      continue;
    }

    const block = blockAt(element, node);

    if (
      block &&
      ((node.nodeType === 3 && (node as Text).data.trim()) ||
        (node === block && !block.textContent))
    ) {
      return lineOf(block, forwards, x);
    }
  }

  return null;
}

/**
 * Whether a caret is on the last line of a code block or the last row of a
 * table, going down, or on the first going up — and, for the arrows across, at
 * the very end or the very start of it.
 */
function edgeOf(
  holder: Element,
  node: Node,
  offset: number,
  forwards: boolean,
  across: boolean
): boolean {
  if (holder.tagName === 'TR') {
    const rows = holder.closest('table')?.querySelectorAll('tr');

    return !across && Boolean(rows?.length) && rows![forwards ? rows!.length - 1 : 0] === holder;
  }

  const range = holder.ownerDocument.createRange();

  range.selectNodeContents(holder);

  if (forwards) {
    range.setStart(node, offset);
  } else {
    range.setEnd(node, offset);
  }

  const rest = range.toString();

  return across ? !rest.replace(/\n$/, '') : !rest.replace(/\n$/, '').includes('\n');
}

/**
 * A run of text as a composition left it, with the no-break spaces the page
 * drew for spaces in the document read back as the spaces they are. See
 * `spaces` in `render.tsx`.
 *
 * Only in what the composition did not change, found as the part at either end
 * that is still what the run said before it: a no-break space typed on purpose
 * is a no-break space.
 */
function spacedBack(after: string, before: string, source: string): string {
  if (
    !before.includes('\u00a0') ||
    source.slice(0, before.length).replace(/[ \t]/g, '\u00a0') !==
      before.replace(/[ \t]/g, '\u00a0')
  ) {
    return after;
  }

  const { head, tail } = unchangedEnds(after, before);

  return (
    source.slice(0, head) +
    after.slice(head, after.length - tail) +
    source.slice(before.length - tail, before.length)
  );
}

/**
 * A run of text as a composition left it, with a space it wrote read as a space.
 *
 * A Korean keyboard ends a syllable with the space bar, and Chrome on a Mac hands
 * over the syllable and the space as one commit, so the space comes through here
 * rather than as a key. A browser writes a space at the end of a run of text as a
 * no-break space, so that it shows. In the document that is a character the parser
 * takes off the end of a paragraph and the page has no reason to draw, so the
 * space was in the source and nowhere on the page, and the next one was refused
 * for standing beside it.
 *
 * Only in what the composition changed, and not where the composition itself says
 * it wrote one, which is one somebody asked for.
 */
function composedSpaces(after: string, before: string, data: string): string {
  if (!after.includes('\u00a0') || data.includes('\u00a0')) {
    return after;
  }

  const { head, tail } = unchangedEnds(after, before);
  const end = after.length - tail;

  return after.slice(0, head) + after.slice(head, end).replace(/\u00a0/g, ' ') + after.slice(end);
}

/** How much of a run of text is still what it said before, from either end. */
function unchangedEnds(after: string, before: string): { head: number; tail: number } {
  let head = 0;

  while (head < before.length && head < after.length && after[head] === before[head]) {
    head += 1;
  }

  let tail = 0;

  while (
    tail < before.length - head &&
    tail < after.length - head &&
    after[after.length - 1 - tail] === before[before.length - 1 - tail]
  ) {
    tail += 1;
  }

  return { head, tail };
}

/** What a composition changed: a run of text, or an empty block's contents. */
function contentOf(host: Node): string {
  return host.nodeType === 3 ? (host as Text).data : (host.textContent ?? '');
}

function restore(host: Node, content: string): void {
  if (host.nodeType === 3) {
    (host as Text).data = content;
  } else {
    host.textContent = content;
  }
}

/**
 * The document's blocks, with a paragraph with nothing in it wherever the
 * source has one to draw and wherever the caret has nowhere else to be.
 *
 * Markdown cannot write an empty paragraph, but it can write blank lines, and
 * those are drawn: every second blank line past the one two blocks need
 * between them is an empty paragraph, so what `Enter` wrote is what is on the
 * page, and it stays there when the caret goes elsewhere. `blankParagraphs` has
 * the counting.
 *
 * The caret can still be left somewhere no blank line says anything — a list
 * that goes on under the item that was just given up — and one more is drawn
 * there, at the position the last edit left the caret, for as long as the caret
 * is in it.
 *
 * Between two items that blank line is the list's own, and the list is drawn
 * as two with the paragraph between them. `Enter` on an empty item in the
 * middle of a list writes exactly that blank line, and one blank line does not
 * end a list: `- one`, nothing, `- two` is one loose list to CommonMark, so
 * the caret was left inside a block that has nowhere to put it — it went to
 * the end of the item above, and the list opened up to the spacing a loose one
 * is drawn with. Split, it is the document the first letter typed will make,
 * which is `- one`, a paragraph, `- two`.
 */
function withRoom(
  blocks: MdBlock[],
  room: number | null,
  value: string,
  notes: readonly { range: MdRange }[] = []
): MdBlock[] {
  // The notes among them, because a footnote is written in the document like
  // anything else and its lines are its own: a blank line inside one is the
  // note's, the way a blank line inside a list is the list's. They are not in
  // `root.children`, so without this every line of every note counted as a
  // line outside every block.
  const blanks = blankParagraphs(
    value,
    [...blocks, ...notes].sort((one, other) => one.range.start - other.range.start)
  );
  const holding = room === null ? undefined : blocks.find(holds(room));
  /** The list the caret was left between two items of. */
  const parting =
    room !== null &&
    !blanks.includes(room) &&
    holding?.type === 'list' &&
    !holding.children.some(holds(room))
      ? holding
      : null;
  /** The quotation the caret was left on a line of that draws nothing. */
  const quoted =
    room !== null && !blanks.includes(room) && holding?.type === 'blockquote'
      ? withinQuote(holding, room)
      : null;

  if (room !== null && !blanks.includes(room) && !holding) {
    // In place of a blank line's paragraph on the same line: a caret left after
    // a list item's indentation is on a line that is blank to the parser, and
    // one paragraph is drawn for it rather than two.
    const line = value.lastIndexOf('\n', room - 1) + 1;

    blanks.splice(0, blanks.length, ...blanks.filter((at) => at < line || at > room), room);
    blanks.sort((one, other) => one - other);
  }

  if (!blanks.length && !parting && !quoted) {
    return blocks.length ? blocks : [empty(0)];
  }

  const out: MdBlock[] = [];
  let next = 0;

  for (const block of blocks) {
    while (next < blanks.length && blanks[next] < block.range.start) {
      out.push(empty(blanks[next]));
      next += 1;
    }

    if (block === parting) {
      out.push(...parted(parting, room as number, value));
    } else if (quoted && block === holding) {
      out.push(quoted);
    } else {
      out.push(block);
    }
  }

  for (; next < blanks.length; next += 1) {
    out.push(empty(blanks[next]));
  }

  return out;
}

/** Whether a block or an item is the one this offset is in. */
const holds =
  (at: number) =>
  (node: { range: MdRange }): boolean =>
    node.range.start <= at && at <= node.range.end;

/**
 * The footnotes, with the caret's paragraph drawn inside whichever of them was
 * left holding it.
 *
 * A note's later paragraphs are written indented under its first line, and
 * `Enter` there leaves the caret on a line the parser reads as blank — which
 * has no block of its own, and so nowhere on the page for a caret to be. The
 * same room `withRoom` gives one between the document's blocks, given inside
 * the note instead. See `continueNote`.
 *
 * Nothing to do where a block already drawn holds the caret, which is what the
 * blocks above answer for: the room is in one place or the other, never both.
 */
function withNoteRoom(
  notes: readonly MdFootnoteDefinition[],
  held: MdFootnoteDefinition | null,
  room: number | null
): readonly MdFootnoteDefinition[] {
  if (!held || room === null || held.children.some(holds(room))) {
    return notes;
  }

  const index = held.children.findIndex((child) => room < child.range.start);
  const children = [...held.children];

  children.splice(index === -1 ? children.length : index, 0, empty(room));

  // The note is drawn as reaching the room as well, because what the note says
  // it covers is what a place on the page is looked for in: a note that ended
  // at its last words was stepped over whole, and the paragraph inside it with
  // it. See `drawnAt`.
  return notes.map((note) =>
    note === held
      ? {
          ...note,
          range: { start: note.range.start, end: Math.max(note.range.end, room) },
          children
        }
      : note
  );
}

/**
 * The footnote the caret's room belongs inside, or `null`.
 *
 * A note that has just been carried down ends where its last words end, so the
 * line the caret was left on is past it: what says the line is still the
 * note's is the indentation it opens with, and nothing but line endings
 * between the two.
 */
function noteFor(
  notes: readonly MdFootnoteDefinition[],
  room: number | null,
  value: string
): MdFootnoteDefinition | null {
  if (room === null) {
    return null;
  }

  const line = value.lastIndexOf('\n', room - 1) + 1;

  return (
    notes.find(
      (note) =>
        holds(room)(note) ||
        (note.range.end <= line &&
          !value.slice(note.range.end, line).trim() &&
          value.slice(line, room).startsWith(NOTE_INDENT))
    ) ?? null
  );
}

/**
 * A quotation with the caret's paragraph drawn among its own blocks, or `null`
 * where the quotation has a block of its own there already.
 *
 * `Enter` at the end of a quoted paragraph ends that paragraph and opens
 * another, and the line it opens is a `>` with nothing after it — a line the
 * parser reads as blank and gives no block for. So the caret was left where
 * the page draws nothing: it stayed at the end of the line above, the key
 * looked as though it had done nothing at all, and the letter typed next went
 * to the new line all the same.
 */
function withinQuote(block: MdBlockquote, at: number): MdBlock | null {
  const held = block.children.find(holds(at));

  if (held) {
    // A quotation inside a quotation is the only one of these that can hold
    // the caret's line; anything else there is a block with somewhere to be.
    const deeper = held.type === 'blockquote' ? withinQuote(held, at) : null;

    return deeper
      ? { ...block, children: block.children.map((child) => (child === held ? deeper : child)) }
      : null;
  }

  const index = block.children.findIndex((child) => at < child.range.start);
  const children = [...block.children];

  children.splice(index === -1 ? children.length : index, 0, empty(at));

  return { ...block, children };
}

/**
 * A list drawn as the two lists and the paragraph between them that the blank
 * line at `at` will part it into. See `withRoom`.
 *
 * Each half is loose only if its own span has a blank line left in it, rather
 * than because the list it came from had the one being drawn on.
 */
function parted(list: MdList, at: number, value: string): MdBlock[] {
  const above = list.children.filter((item) => item.range.end <= at);
  const below = list.children.filter((item) => item.range.start >= at);

  if (!above.length || !below.length) {
    return [list];
  }

  const opens = below[0].range.start;
  const closes = above[above.length - 1].range.end;

  return [
    {
      ...list,
      range: { start: list.range.start, end: closes },
      loose: value.slice(list.range.start, closes).includes('\n\n'),
      children: above
    },
    empty(at),
    {
      ...list,
      range: { start: opens, end: list.range.end },
      // The number the half actually opens with, which is what the parser will
      // read off it once the paragraph between them is written.
      start: list.ordered
        ? Number.parseInt(value.slice(opens, below[0].range.end), 10) || list.start
        : list.start,
      loose: value.slice(opens, list.range.end).includes('\n\n'),
      children: below
    }
  ];
}

function empty(at: number): MdBlock {
  return { type: 'paragraph', range: { start: at, end: at }, children: [] };
}

/**
 * The document's blocks, with the hard break the caret is under drawn at the end
 * of the paragraph it ends, and a line for the caret after it. See `trailingBreak`.
 *
 * The paragraph, and everything around it, is drawn as reaching the caret, or
 * the search for a place on the page would step over all of them. The second
 * break is what makes the second line: a block's last `<br>` ends the line in
 * front of it and starts none, so with only one the caret is drawn on the line
 * above. It says it was drawn from the place the caret is, so a caret between the
 * two reads back as that place.
 */
function withBreak(blocks: MdBlock[], from: number, to: number): MdBlock[] {
  if (from === -1) {
    return blocks;
  }

  const visit = <T extends MdNode>(nodes: readonly T[]): T[] =>
    nodes.map((node) => {
      if (from < node.range.start || from > node.range.end || !('children' in node)) {
        return node;
      }

      const children = node.children as MdNode[];
      const range = { start: node.range.start, end: Math.max(node.range.end, to) };

      if (node.type === 'paragraph') {
        const last = children[children.length - 1];
        // The backslash a break on an empty line is written with, which the
        // parser reads as the character it is at the end of a paragraph. The
        // break is drawn in its place. See `trailingBreak`.
        const kept =
          last?.type === 'text' && last.value === '\\' && last.range.start === from
            ? children.slice(0, -1)
            : children;

        return kept[kept.length - 1]?.range.end === from
          ? ({
              ...node,
              range,
              children: [
                ...kept,
                { type: 'break', range: { start: from, end: to } },
                { type: 'break', range: { start: to, end: to } }
              ]
            } as T)
          : node;
      }

      const inner = visit(children);

      return inner.some((child, index) => child !== children[index])
        ? ({ ...node, range, children: inner } as T)
        : node;
    });

  return visit(blocks);
}

/**
 * The document's blocks, with the empty list item `Tab` is holding a level in
 * drawn there: as the first item of a list inside the item above it, which is
 * where the first letter typed into it will write it. See `nestingWaits`.
 *
 * The item keeps its own range, and the item above is drawn as reaching to the
 * end of it, which is the shape the parser gives an item with a list inside
 * it; a place on the page and a place in the document still say the same
 * thing about each other. Only the path down to the item is copied.
 */
function withNesting(blocks: MdBlock[], at: number | null): MdBlock[] {
  if (at === null) {
    return blocks;
  }

  let moved = false;

  const visit = <T extends MdNode>(nodes: readonly T[]): T[] =>
    nodes.map((node) => {
      if (moved || at < node.range.start || at > node.range.end || !('children' in node)) {
        return node;
      }

      if (node.type === 'list') {
        const items = node.children;
        const index = items.findIndex(
          (item) => item.range.start <= at && at <= item.range.end && !item.children.length
        );

        if (index > 0) {
          const item = items[index];
          const above = items[index - 1];
          const inner: MdList = {
            type: 'list',
            // From the end of the item above rather than the start of this one,
            // or the list and its one empty item are the same range, and the
            // list is taken for the marker the caret is in and written out as
            // its characters. See `revealedIn`.
            range: { start: above.range.end, end: item.range.end },
            ordered: node.ordered,
            start: 1,
            loose: false,
            children: [item]
          };

          moved = true;

          return {
            ...node,
            children: [
              ...items.slice(0, index - 1),
              {
                ...above,
                range: { start: above.range.start, end: item.range.end },
                children: [...above.children, inner]
              },
              ...items.slice(index + 1)
            ]
          };
        }
      }

      const children = visit(node.children as MdNode[]);

      return moved ? ({ ...node, children } as T) : node;
    });

  return visit(blocks);
}
