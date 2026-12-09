/**
 * Every glyph the library draws, named once.
 *
 * The drawings are [Lucide](https://lucide.dev)'s, under the ISC licence, and
 * they arrive through `lucide-react` — the one runtime dependency this package
 * has. It is here rather than spread across the components for the reason any
 * shared module exists: two copies of "which icon means line height" drift, and
 * an editor whose toolbar and whose menu disagree about a glyph is an editor
 * with two vocabularies.
 *
 * The five alert icons are not here. They are in `markdown/glyphs.tsx`, written
 * out, because a document drawn on a server cannot import this file without
 * shipping Lucide to the browser, and the alert's bar draws its kinds with the
 * same ones so that the package has one copy of each.
 *
 * Nothing in this file is re-exported from `src/index.ts`. An application that
 * wants Lucide has Lucide; what it gets from Mawy is a viewer, and the shape of
 * the icon on a toolbar button is not part of that contract.
 */

import { createLucideIcon } from 'lucide-react';

export {
  ALargeSmall as FontSizeIcon,
  BetweenHorizontalEnd as RowBelowIcon,
  BetweenHorizontalStart as RowAboveIcon,
  BetweenVerticalEnd as ColumnAfterIcon,
  BetweenVerticalStart as ColumnBeforeIcon,
  Bold as BoldIcon,
  Braces as CodeBlockIcon,
  Code as CodeIcon,
  Columns2 as SplitIcon,
  Eye as PreviewIcon,
  Heading1 as Heading1Icon,
  Heading2 as Heading2Icon,
  Heading3 as Heading3Icon,
  Heading4 as Heading4Icon,
  Heading5 as Heading5Icon,
  Heading6 as Heading6Icon,
  Heading as HeadingIcon,
  Image as ImageIcon,
  Italic as ItalicIcon,
  List as BulletListIcon,
  ListChecks as TaskListIcon,
  ListOrdered as OrderedListIcon,
  Ellipsis as MoreIcon,
  Minus as RuleIcon,
  PencilLine as SourceIcon,
  Pilcrow as ParagraphIcon,
  SquarePen as WysiwygIcon,
  Strikethrough as StrikethroughIcon,
  Superscript as FootnoteIcon,
  Table as TableIcon,
  Trash2 as RemoveIcon,
  Redo2 as RedoIcon,
  Undo2 as UndoIcon,
  TextQuote as QuoteIcon,
  Check as CheckIcon,
  ChevronDown as ChevronDownIcon,
  Copy as CopyIcon,
  FileText as DocumentIcon,
  FolderOpen as OpenFileIcon,
  ListTree as OutlineIcon,
  Moon as DarkIcon,
  StretchHorizontal as MeasureIcon,
  Sun as LightIcon,
  SunMoon as SystemThemeIcon,
  Type as FontFamilyIcon,
  UnfoldHorizontal as LetterSpacingIcon,
  UnfoldVertical as LineHeightIcon,
  Upload as UploadIcon,
  X as CloseIcon,
  CaseSensitive as CaseSensitiveIcon,
  Regex as RegexIcon,
  Eraser as ClearCellsIcon,
  ExternalLink as OpenLinkIcon,
  TextAlignCenter as AlignCenterIcon,
  TextAlignEnd as AlignRightIcon,
  TextAlignStart as AlignLeftIcon,
  ChevronUp as PreviousMatchIcon,
  Download as SaveIcon,
  Replace as ReplaceIcon,
  ReplaceAll as ReplaceAllIcon,
  Search as FindIcon
} from 'lucide-react';

// `ChevronDown` is already the glyph a menu opens with, and it is the one that
// means "the next one down" here too. Named twice rather than drawn twice.
export { ChevronDown as NextMatchIcon } from 'lucide-react';

/*
 * A link, and a link taken off, as Lucide drew them up to 1.81.
 *
 * A release of Lucide after 1.81 redrew the chain, and the Flutter package's
 * icon set, `lucide_icons_flutter`, still carries 1.81: drawn from
 * `lucide-react` the two toolbars had two different links on them. These are
 * the 1.81 drawings, under the names Lucide gave them then, so that the class
 * on the `<svg>` is the one it was before 1.11.0. They go back to being
 * imported once the Flutter icon set carries the new chain.
 */
export const LinkIcon = /* @__PURE__ */ createLucideIcon('link', [
  ['path', { d: 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71', key: 'left' }],
  ['path', { d: 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71', key: 'right' }]
]);

export const UnlinkIcon = /* @__PURE__ */ createLucideIcon('unlink', [
  [
    'path',
    {
      d: 'm18.84 12.25 1.72-1.71h-.02a5.004 5.004 0 0 0-.12-7.07 5.006 5.006 0 0 0-6.95 0l-1.72 1.71',
      key: 'upper'
    }
  ],
  [
    'path',
    {
      d: 'm5.17 11.75-1.71 1.71a5.004 5.004 0 0 0 .12 7.07 5.006 5.006 0 0 0 6.95 0l1.71-1.71',
      key: 'lower'
    }
  ],
  ['line', { x1: '8', x2: '8', y1: '2', y2: '5', key: 'top' }],
  ['line', { x1: '2', x2: '5', y1: '8', y2: '8', key: 'left' }],
  ['line', { x1: '16', x2: '16', y1: '19', y2: '22', key: 'bottom' }],
  ['line', { x1: '19', x2: '22', y1: '16', y2: '16', key: 'right' }]
]);

/*
 * A row taken out of a table, and a column: the bar the glyphs for putting a row
 * or a column in draw it with, and a cross beside it. Lucide draws the putting
 * in and not the taking out, and the bin all three of a table's deletions were
 * drawn with made the row, the column and the whole table one button three
 * times over. Drawn through Lucide's own factory, so they take the same size,
 * stroke and class as every glyph above; the bin stays the whole table's.
 *
 * Marked pure so that a bundle with no table bar in it, the viewer's, can leave
 * the two calls out: a bundler keeps any call it cannot prove harmless.
 */
export const RowRemoveIcon = /* @__PURE__ */ createLucideIcon('mawy-row-remove', [
  ['rect', { width: '11', height: '8', x: '2', y: '8', rx: '1', key: 'bar' }],
  ['path', { d: 'm16 9 6 6', key: 'down' }],
  ['path', { d: 'm22 9-6 6', key: 'up' }]
]);

export const ColumnRemoveIcon = /* @__PURE__ */ createLucideIcon('mawy-column-remove', [
  ['rect', { width: '8', height: '11', x: '8', y: '2', rx: '1', key: 'bar' }],
  ['path', { d: 'm9 16 6 6', key: 'down' }],
  ['path', { d: 'm15 16-6 6', key: 'up' }]
]);
