import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import { MawyEditor, type MawyEditorHandle } from 'mawy-react';
import { rowHeight, rowRect } from '../../../src/internal/source.js';
import { PIXEL_HEX, wordHtml, wordRtf } from '../../support/word.js';
import { mawyHighlighter } from '../../../src/highlight.js';
// The one test file that needs the real stylesheet. The source surface is two
// layers that have to lay out identically, and without the CSS there is only
// one layout to check against itself.
import '../../../src/styles.css';

/**
 * The editor, once the pieces are put together.
 *
 * The commands and the highlighter have their own files and are tested as
 * functions there, so what is left here is what only exists in a browser: the
 * two layers of the source surface lining up, the value contract, the modes,
 * and the keyboard actually reaching a command.
 */

const DOCUMENT = ['# Title', '', 'Some words here.', '', '- one', '- two'].join('\n');

const sourceOf = (screen: { container: HTMLElement }) =>
  screen.container.querySelector('.mawy-source-input') as HTMLTextAreaElement;

const bodyOf = (screen: { container: HTMLElement }) =>
  screen.container.querySelector('.mawy-document-body') as HTMLElement;

/**
 * Room for the whole toolbar, for a test that means to press a button on it.
 *
 * The frame these run in is 414 pixels wide, which is narrower than eighteen
 * buttons — so a test that reaches for one by name has to say it is testing a
 * bar wide enough to have it, or it is testing the overflow menu by accident.
 */
const WIDE = { width: 900 } as const;

/**
 * Put the caret inside the run of text saying exactly this.
 *
 * The surface is focused first, because a caret somebody put somewhere is a
 * caret in a surface they are typing in — and the drawn document reads that: it
 * writes out what the caret is inside, and only while there is a caret.
 */
function put(root: HTMLElement, saying: string, offset: number, through = offset): void {
  root.focus();

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if ((node as Text).data === saying) {
      const range = document.createRange();
      const selection = document.getSelection() as Selection;

      range.setStart(node, offset);
      range.setEnd(node, through);
      selection.removeAllRanges();
      selection.addRange(range);

      return;
    }
  }

  if (saying === '') {
    // A block with nothing in it has no run of text to put the caret inside,
    // so the caret goes on the block.
    const element = [...root.querySelectorAll('p, h1, h2, h3, h4, h5, h6, li, blockquote')].find(
      (child) => !child.textContent
    );
    const range = document.createRange();
    const selection = document.getSelection() as Selection;

    if (element) {
      range.setStart(element, 0);
      range.collapse(true);
      selection.removeAllRanges();
      selection.addRange(range);

      return;
    }
  }

  throw new Error(`no run saying ${JSON.stringify(saying)}`);
}

const type = (root: HTMLElement, inputType: string, data?: string) =>
  root.dispatchEvent(
    new InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true })
  );

/** A shortcut, pressed. `metaKey` and `ctrlKey` are both accepted, so one does. */
const keys = (element: HTMLElement, key: string, shift = false) =>
  element.dispatchEvent(
    new KeyboardEvent('keydown', {
      key,
      metaKey: true,
      shiftKey: shift,
      bubbles: true,
      cancelable: true
    })
  );

/**
 * A `paste`, carrying this clipboard.
 *
 * Firefox throws the `clipboardData` handed to the constructor away and hands
 * the event an empty transfer of its own, so the clipboard goes on afterwards
 * as an own property, which shadows the getter in every browser.
 */
/**
 * The caret at the start of an empty document, where there is no run of text to
 * put it in: the paragraph the surface draws for a caret with nowhere else to
 * be is an element with nothing inside it.
 */
function caretIn(root: HTMLElement): void {
  const range = document.createRange();
  const selection = document.getSelection() as Selection;

  root.focus();
  range.selectNodeContents(root.firstElementChild ?? root);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

function clipboardEvent(
  clipboard: DataTransfer,
  kind: 'paste' | 'copy' | 'cut' = 'paste'
): ClipboardEvent {
  const event = new ClipboardEvent(kind, { bubbles: true, cancelable: true });

  if (event.clipboardData !== clipboard) {
    Object.defineProperty(event, 'clipboardData', { value: clipboard, configurable: true });
  }

  return event;
}

describe('the source surface', () => {
  it('draws a line number for every line, and a coloured copy of every line', async () => {
    const screen = await render(<MawyEditor defaultValue={DOCUMENT} modes={['plain']} />);

    expect(screen.container.querySelectorAll('.mawy-source-number')).toHaveLength(6);
    expect(screen.container.querySelectorAll('.mawy-source-line')).toHaveLength(6);
    expect(
      [...screen.container.querySelectorAll('.mawy-source-line')].map((line) => line.textContent)
    ).toEqual(DOCUMENT.split('\n'));
  });

  it('leaves the numbers out when asked, and keeps the lines', async () => {
    const screen = await render(
      <MawyEditor defaultValue={DOCUMENT} modes={['plain']} lineNumbers={false} />
    );

    expect(screen.container.querySelectorAll('.mawy-source-number')).toHaveLength(0);
    expect(screen.container.querySelectorAll('.mawy-source-line')).toHaveLength(6);
  });

  it('draws a rule down the gap between the numbers and the text, and none without them', async () => {
    const screen = await render(<MawyEditor defaultValue={DOCUMENT} modes={['plain']} />);
    const surface = screen.container.querySelector('.mawy-source') as HTMLElement;
    const field = screen.container.querySelector('.mawy-source-input') as HTMLElement;
    const rule = getComputedStyle(surface, '::before');
    const gap = Number.parseFloat(getComputedStyle(surface).getPropertyValue('--mawy-src-gap'));

    // Halfway along the gap, which means the `ch` the gutter is measured in
    // has to be the monospace one the numbers are drawn in — the whole reason
    // the rule declares a font of its own.
    expect(Number.parseFloat(rule.left)).toBeCloseTo(
      Number.parseFloat(getComputedStyle(field).paddingLeft) - gap / 2,
      1
    );
    expect(rule.width).toBe('1px');

    const bare = await render(
      <MawyEditor defaultValue={DOCUMENT} modes={['plain']} lineNumbers={false} />
    );

    expect(
      getComputedStyle(bare.container.querySelector('.mawy-source') as HTMLElement, '::before')
        .content
    ).toBe('none');
  });

  it('wraps the copy underneath exactly as the textarea wraps', async () => {
    // The one thing that cannot be checked anywhere but in a browser, and the
    // one that makes the whole surface wrong when it is off by a line.
    const long = `A line long enough to wrap. ${'word '.repeat(60)}\n${'x'.repeat(90)}`;
    const screen = await render(
      <MawyEditor
        defaultValue={long}
        modes={['plain']}
        style={{ height: '18rem', width: '24rem' }}
      />
    );

    const input = sourceOf(screen);
    const overlay = screen.container.querySelector('.mawy-source-lines') as HTMLElement;

    expect(input.scrollHeight).toBe(Math.round(overlay.getBoundingClientRect().height));
  });

  it('colours the syntax it finds', async () => {
    const screen = await render(<MawyEditor defaultValue={DOCUMENT} modes={['plain']} />);

    expect(screen.container.querySelector('.mawy-tok-heading')?.textContent).toBe(' Title');
    expect(screen.container.querySelectorAll('.mawy-tok-marker')).toHaveLength(3);
  });
});

/**
 * A document long enough that drawing all of it is the thing being avoided.
 *
 * Rendered into a box narrow enough that most of these lines wrap, because a
 * wrapped line is the case the arrangement has to survive: a chunk written as
 * one run of text has to be exactly as tall as the same lines drawn a row each,
 * and it only is if both wrap in the same places.
 */
const HUGE = [
  '# A long document',
  '',
  ...Array.from({ length: 700 }, (unused, at) =>
    at % 5 === 0
      ? `## Section ${at}`
      : `Paragraph ${at}, long enough to wrap, with **bold** and \`code\` in it.`
  ),
  '',
  'The last line, which nothing above it repeats.'
].join('\n');

const NARROW = { height: '18rem', width: '24rem' } as const;

describe('a source surface longer than the screen', () => {
  it('draws far fewer lines than the document has', async () => {
    const screen = await render(
      <MawyEditor defaultValue={HUGE} modes={['plain']} style={NARROW} />
    );

    await vi.waitFor(() =>
      expect(screen.container.querySelectorAll('.mawy-source-line').length).toBeLessThan(300)
    );

    expect(screen.container.querySelectorAll('.mawy-source-line').length).toBeGreaterThan(0);
  });

  it('is still exactly as tall as the field it lies under', async () => {
    // The whole of the arrangement, in one number. A copy that is not the
    // height of the textarea is a copy with every line below the difference in
    // the wrong place, and there is nowhere else that shows.
    const screen = await render(
      <MawyEditor defaultValue={HUGE} modes={['plain']} style={NARROW} />
    );

    const input = sourceOf(screen);
    const layer = screen.container.querySelector('.mawy-source-lines') as HTMLElement;

    await vi.waitFor(() =>
      expect(screen.container.querySelectorAll('.mawy-source-line').length).toBeLessThan(300)
    );

    expect(Math.abs(input.scrollHeight - layer.getBoundingClientRect().height)).toBeLessThan(1.5);
  });

  it('still holds every character, so the browser can find and print them', async () => {
    const screen = await render(
      <MawyEditor defaultValue={HUGE} modes={['plain']} style={NARROW} />
    );

    const layer = screen.container.querySelector('.mawy-source-lines') as HTMLElement;

    await vi.waitFor(() =>
      expect(screen.container.querySelectorAll('.mawy-source-line').length).toBeLessThan(300)
    );

    expect(layer.textContent).toContain('The last line, which nothing above it repeats.');
    expect(layer.textContent).toContain('Paragraph 349,');
  });

  it('colours whatever the reader scrolled to', async () => {
    const screen = await render(
      <MawyEditor defaultValue={HUGE} modes={['plain']} style={NARROW} />
    );

    const input = sourceOf(screen);

    input.scrollTop = input.scrollHeight;

    // Longer than a wait is usually given: the chunk is coloured when an
    // `IntersectionObserver` says it came into view, and WebKit on a shared CI
    // machine has taken more than the second a wait gets by default to say so.
    await vi.waitFor(
      () => {
        const drawn = [...screen.container.querySelectorAll('.mawy-source-line')].map(
          (line) => line.textContent
        );

        expect(drawn).toContain('The last line, which nothing above it repeats.');
      },
      { timeout: 5000 }
    );
  });

  it('says where a line nothing has coloured is drawn', async () => {
    // Which is what `split` stands on: a block of the preview is paired with
    // the line of the source it came from, and that line is now usually inside
    // a chunk written as one run of text rather than an element of its own.
    const screen = await render(
      <MawyEditor defaultValue={HUGE} modes={['plain']} style={NARROW} />
    );

    const layer = screen.container.querySelector('.mawy-source-lines') as HTMLElement;

    await vi.waitFor(() =>
      expect(screen.container.querySelectorAll('.mawy-source-line').length).toBeLessThan(300)
    );

    const drawn = screen.container.querySelectorAll('.mawy-source-line').length;
    const height = rowHeight(layer);
    // One line past the last coloured one, so the answer has to come out of a
    // chunk that is a run of text — and it has to carry on from where the
    // coloured lines left off rather than start again anywhere.
    const last = rowRect(layer, drawn - 1, height);
    const cold = rowRect(layer, drawn, height);
    const later = rowRect(layer, drawn + 120, height);

    expect(last).not.toBeNull();
    expect(cold).not.toBeNull();
    expect(cold!.top).toBeGreaterThan(last!.top);
    expect(cold!.top - last!.bottom).toBeLessThan(2);
    expect(later!.top).toBeGreaterThan(cold!.top);
  });

  it('draws the preview as wide as its pane, where the viewer keeps to a measure', async () => {
    const screen = await render(
      <MawyEditor defaultValue="# Title" mode="preview" style={{ width: 1400 }} />
    );
    const page = screen.container.querySelector('.mawy-editor-preview .mawy-md') as HTMLElement;

    expect(getComputedStyle(page).maxWidth).toBe('none');
  });

  it('lines the preview up with a block whose line is not coloured', async () => {
    const screen = await render(
      <MawyEditor defaultValue={HUGE} defaultMode="split" style={{ height: '20rem' }} />
    );

    const input = sourceOf(screen);
    const layer = screen.container.querySelector('.mawy-source-lines') as HTMLElement;
    const scroller = screen.container.querySelector('.mawy-viewer-scroll') as HTMLElement;

    const at = HUGE.indexOf('## Section 350');
    const line = HUGE.slice(0, at).split('\n').length - 1;

    await vi.waitFor(() => expect(rowRect(layer, line, rowHeight(layer))).not.toBeNull());

    input.scrollTop +=
      rowRect(layer, line, rowHeight(layer))!.top - layer.getBoundingClientRect().top;

    await vi.waitFor(() => {
      const element = scroller.querySelector(`[data-mawy-range^="${at},"]`);
      const top = element!.getBoundingClientRect().top - scroller.getBoundingClientRect().top;

      expect(Math.abs(top)).toBeLessThan(2);
    });
  });
});

describe('the document', () => {
  it('keeps its own when it was given a default, and reports every change', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="a" modes={['plain']} onChange={onChange} />
    );
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(1, 1);
    document.execCommand('insertText', false, 'b');

    await expect.element(screen.getByRole('textbox')).toHaveValue('ab');
    expect(onChange).toHaveBeenLastCalledWith('ab');
  });

  it('leaves a controlled document alone and only reports what was asked', async () => {
    const onChange = vi.fn();
    const screen = await render(<MawyEditor value="a" modes={['plain']} onChange={onChange} />);
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(1, 1);
    document.execCommand('insertText', false, 'b');

    expect(onChange).toHaveBeenLastCalledWith('ab');
    await expect.element(screen.getByRole('textbox')).toHaveValue('a');
  });

  it('can be read but not written when it is read-only', async () => {
    const screen = await render(<MawyEditor defaultValue="a" modes={['plain']} readOnly />);

    await expect.element(screen.getByRole('textbox')).toHaveAttribute('readonly');
  });
});

/**
 * Two editors on one page, which is a page showing one document per language.
 *
 * A heading's anchor is the author's own words and a footnote's is its label, so
 * two editors holding documents that share either give two elements one `id`,
 * and a reference in the second lands on the first one's note.
 */
describe('two editors on one page', () => {
  const SOURCE = '# Introduction\n\nSee [above](#introduction), and a note.[^a]\n\n[^a]: The note.';

  it('keeps their names apart on every drawn surface when each is given a prefix', async () => {
    for (const mode of ['wysiwyg', 'split', 'preview'] as const) {
      const screen = await render(
        <div>
          <MawyEditor defaultValue={SOURCE} mode={mode} anchorPrefix="en-" />
          <MawyEditor defaultValue={SOURCE} mode={mode} anchorPrefix="ko-" />
        </div>
      );
      const [, second] = screen.container.querySelectorAll('.mawy-editor');
      const named = [...screen.container.querySelectorAll('h1[id], .mawy-md-footnotes li[id]')];

      expect(new Set(named.map((element) => element.id)).size).toBe(named.length);
      expect(second.querySelector('h1')?.id).toBe('ko-introduction');
      expect(second.querySelector('.mawy-md-footnote-ref a')?.getAttribute('href')).toBe(
        '#ko-mawy-fn-a'
      );

      await screen.unmount();
    }
  });
});

describe('the modes', () => {
  it('shows the source, the preview, or both', async () => {
    const source = await render(<MawyEditor defaultValue={DOCUMENT} defaultMode="plain" />);

    expect(source.container.querySelector('.mawy-source')).not.toBeNull();
    expect(source.container.querySelector('.mawy-editor-preview')).toBeNull();

    const preview = await render(<MawyEditor defaultValue={DOCUMENT} defaultMode="preview" />);

    expect(preview.container.querySelector('.mawy-source')).toBeNull();
    await expect.element(preview.getByRole('heading', { name: 'Title' })).toBeInTheDocument();

    const both = await render(<MawyEditor defaultValue={DOCUMENT} defaultMode="split" />);

    expect(both.container.querySelector('.mawy-source')).not.toBeNull();
    expect(both.container.querySelector('.mawy-editor-preview')).not.toBeNull();
  });

  it('offers only the surfaces it was given, and none at all when given one', async () => {
    const screen = await render(
      <MawyEditor defaultValue={DOCUMENT} modes={['plain', 'preview']} />
    );
    const buttons = [...screen.container.querySelectorAll('[role="radio"]')].map((button) =>
      button.getAttribute('aria-label')
    );

    expect(buttons).toEqual(['Source', 'Preview']);

    const alone = await render(<MawyEditor defaultValue={DOCUMENT} modes={['plain']} />);

    expect(alone.container.querySelectorAll('[role="radio"]')).toHaveLength(1);
  });

  it('switches when the control is used, and says so', async () => {
    const onModeChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={DOCUMENT} defaultMode="plain" onModeChange={onModeChange} />
    );

    await screen.getByRole('radio', { name: 'Preview' }).click();

    expect(onModeChange).toHaveBeenCalledWith('preview');
    expect(screen.container.querySelector('.mawy-source')).toBeNull();
  });

  it('draws the document itself on the wysiwyg surface', async () => {
    const screen = await render(<MawyEditor defaultValue={DOCUMENT} mode="wysiwyg" />);

    expect(screen.container.querySelector('.mawy-source')).toBeNull();
    await expect
      .element(screen.getByRole('heading', { name: 'Title', level: 1 }))
      .toBeInTheDocument();
    expect(
      screen.container.querySelector('.mawy-document-body')?.getAttribute('contenteditable')
    ).toBe('true');
  });
});

describe('the bar between the panes of split', () => {
  // The frame these tests run in is narrower than the breakpoint below which
  // the panes stack, and stacked panes have nothing for a bar to sit between.
  // The breakpoint is the viewport's rather than the editor's, so widening a
  // box around the editor is not enough — the window has to be the wide one.
  beforeAll(async () => {
    await page.viewport(1100, 800);
  });

  afterAll(async () => {
    await page.viewport(414, 896);
  });

  const widths = (screen: Awaited<ReturnType<typeof render>>) =>
    [...screen.container.querySelectorAll<HTMLElement>('.mawy-editor-pane')].map(
      (pane) => pane.offsetWidth
    );

  it('is only there when there are two panes to be between', async () => {
    const screen = await render(<MawyEditor defaultValue={DOCUMENT} mode="plain" />);

    expect(screen.container.querySelector('.mawy-editor-divider')).toBeNull();

    await screen.rerender(<MawyEditor defaultValue={DOCUMENT} mode="split" />);
    await expect
      .element(screen.getByRole('separator', { name: 'Resize the panes' }))
      .toBeInTheDocument();
  });

  it('moves with the arrows, and Enter puts it back', async () => {
    const screen = await render(<MawyEditor defaultValue={DOCUMENT} mode="split" />);
    const bar = screen.container.querySelector('.mawy-editor-divider') as HTMLElement;
    const [source] = widths(screen);

    bar.focus();
    bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    await vi.waitFor(() => expect(widths(screen)[0]).toBeGreaterThan(source));

    expect(bar.getAttribute('aria-valuenow')).toBe('52');

    bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    await vi.waitFor(() => expect(widths(screen)[0]).toBeLessThan(source));

    bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await vi.waitFor(() => expect(widths(screen)[0]).toBe(source));
  });

  it('goes no further than the ends it says it goes to', async () => {
    const screen = await render(<MawyEditor defaultValue={DOCUMENT} mode="split" />);
    const bar = screen.container.querySelector('.mawy-editor-divider') as HTMLElement;

    bar.focus();

    for (let press = 0; press < 40; press += 1) {
      bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    }

    // A pane that can be pushed to nothing is a pane nobody can get back.
    await vi.waitFor(() => expect(bar.getAttribute('aria-valuenow')).toBe('85'));
    expect(widths(screen)[1]).toBeGreaterThan(0);

    bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    await vi.waitFor(() => expect(bar.getAttribute('aria-valuenow')).toBe('15'));
  });

  /**
   * A pointer, which is the half the keyboard tests above could not see.
   *
   * The second `pointermove` is the whole test. A drag that does not take its
   * own listeners off again keeps following the pointer after it has been let
   * go, and adds another set every time the bar is taken hold of.
   */
  it('follows the pointer, and stops when it is let go', async () => {
    const screen = await render(<MawyEditor defaultValue={DOCUMENT} mode="split" />);
    const bar = screen.container.querySelector('.mawy-editor-divider') as HTMLElement;
    const box = (
      screen.container.querySelector('.mawy-editor-body') as HTMLElement
    ).getBoundingClientRect();

    const at = (kind: string, x: number) =>
      bar.dispatchEvent(
        new PointerEvent(kind, { pointerId: 1, clientX: x, bubbles: true, cancelable: true })
      );

    at('pointerdown', box.left + box.width * 0.5);
    at('pointermove', box.left + box.width * 0.7);
    await vi.waitFor(() => expect(bar.getAttribute('aria-valuenow')).toBe('70'));

    at('pointerup', box.left + box.width * 0.7);
    at('pointermove', box.left + box.width * 0.3);

    // Long enough for a render the move would have caused, so that "unchanged"
    // is an answer rather than a race.
    await new Promise((settle) => setTimeout(settle, 100));

    // Still where it was let go, and not where the pointer has since gone.
    expect(bar.getAttribute('aria-valuenow')).toBe('70');
  });
});

/**
 * `split`, and the two panes staying on the same part of the document.
 *
 * Only a browser can answer this: it is two boxes, laid out, scrolled, and
 * measured against each other. A document with a code block in it is the shape
 * that catches a preview scrolled by the fraction of the way through the file
 * instead — sixty lines of source that are sixty lines of page, with prose on
 * either side that is neither.
 */
describe('the two panes of split', () => {
  const LONG = [
    '# Title',
    '',
    '```text',
    ...Array.from({ length: 60 }, (_, at) => `code line ${at}`),
    '```',
    '',
    ...Array.from({ length: 8 }, (_, at) => `## Section ${at}\n\nA short paragraph.\n`),
    'The end.',
    ''
  ].join('\n');

  /** Where the source has to be scrolled to for a line to be at the top of it. */
  function scrollTo(container: HTMLElement, offset: number): void {
    const input = container.querySelector('.mawy-source-input') as HTMLTextAreaElement;
    const layer = container.querySelector('.mawy-source-lines') as HTMLElement;
    const rows = [...container.querySelectorAll('.mawy-source-line')] as HTMLElement[];
    const row = rows[LONG.slice(0, offset).split('\n').length - 1];

    input.scrollTop = row.getBoundingClientRect().top - layer.getBoundingClientRect().top;
  }

  it('scrolls the preview to the block the top line of the source belongs to', async () => {
    const screen = await render(
      <MawyEditor
        defaultValue={LONG}
        defaultMode="split"
        style={{ height: '20rem', width: '60rem' }}
      />
    );

    const scroller = screen.container.querySelector('.mawy-viewer-scroll') as HTMLElement;

    // Two of them, at different depths of the document. One block landing at
    // the top could be a fraction that happened to be right; two cannot, since
    // a fraction is one straight line and this document is not.
    for (const heading of ['## Section 2', '## Section 6']) {
      const at = LONG.indexOf(heading);

      scrollTo(screen.container, at);

      await vi.waitFor(() => {
        const element = scroller.querySelector(`[data-mawy-range^="${at},"]`);
        const top = element!.getBoundingClientRect().top - scroller.getBoundingClientRect().top;

        expect(Math.abs(top)).toBeLessThan(2);
      });
    }
  });

  it('hears the textarea scroll, which does not bubble to the pane around it', async () => {
    const screen = await render(
      <MawyEditor
        defaultValue={LONG}
        defaultMode="split"
        style={{ height: '20rem', width: '60rem' }}
      />
    );

    const scroller = screen.container.querySelector('.mawy-viewer-scroll') as HTMLElement;

    scrollTo(screen.container, LONG.indexOf('## Section 6'));

    await vi.waitFor(() => expect(scroller.scrollTop).toBeGreaterThan(0));
  });

  it('leaves the caret where it was when the preview is clicked', async () => {
    const source = 'A paragraph with **strong** words.';
    const screen = await render(
      <MawyEditor defaultValue={source} defaultMode="split" style={{ height: '24rem' }} />
    );
    const input = sourceOf(screen);
    const strong = screen.container.querySelector('.mawy-editor-preview strong') as HTMLElement;
    const box = strong.getBoundingClientRect();

    input.focus();
    input.setSelectionRange(0, 0);
    strong.dispatchEvent(
      new MouseEvent('click', {
        bubbles: true,
        cancelable: true,
        clientX: box.left + box.width / 2,
        clientY: box.top + box.height / 2
      })
    );

    await new Promise((done) => setTimeout(done, 30));

    // The preview is the reading. Nothing is edited from that side of the bar.
    expect(input.selectionStart).toBe(0);
  });
});

describe('the status line', () => {
  /**
   * It was hidden wherever neither the source nor the drawn document was on
   * screen, which is `preview` and nothing else — so a count of words came and
   * went with a change of view over the same document.
   */
  it('is drawn in every mode, `preview` included', async () => {
    for (const mode of ['plain', 'preview', 'split'] as const) {
      const screen = await render(
        <MawyEditor defaultValue="# One" mode={mode} status={['words']} />
      );

      expect(screen.container.querySelector('.mawy-status'), mode).not.toBeNull();
    }
  });

  it('is drawn in none of them where nothing was asked for', async () => {
    const screen = await render(<MawyEditor defaultValue="# One" status={false} />);

    expect(screen.container.querySelector('.mawy-status')).toBeNull();
  });
});

describe('the frame', () => {
  it('says which frame it is and which end the toolbar is at', async () => {
    const screen = await render(<MawyEditor defaultValue="# One" />);
    const root = screen.container.querySelector('.mawy-root');

    expect(root?.getAttribute('data-mawy-frame')).toBe('box');
    expect(root?.getAttribute('data-mawy-toolbar')).toBe('top');
  });

  it('hangs a floating bar from the panes rather than from the editor', async () => {
    const screen = await render(
      <MawyEditor defaultValue="# One" frame="floating" toolbarPlacement="bottom" />
    );
    const chrome = screen.container.querySelector('.mawy-chrome');

    // Inside the body, so the status line — which does not move — stays under
    // it rather than beneath it.
    expect(chrome?.closest('.mawy-editor-body')).not.toBeNull();
    expect(screen.container.querySelector('.mawy-status')).not.toBeNull();
  });

  it('leaves a boxed bar a sibling of the panes, at whichever end', async () => {
    const screen = await render(<MawyEditor defaultValue="# One" toolbarPlacement="bottom" />);
    const chrome = screen.container.querySelector('.mawy-chrome');

    expect(chrome?.closest('.mawy-editor-body')).toBeNull();
    expect(chrome?.previousElementSibling?.className).toContain('mawy-editor-body');
  });

  /**
   * The preview is a `box` viewer drawn inside the editor, so a floating editor
   * has another root in the middle of it — and a descendant selector cannot
   * tell that the nearer root is the one that counts. See the stylesheet.
   */
  it('leaves a viewer nested inside it obeying its own frame', async () => {
    const screen = await render(<MawyEditor defaultValue="# One" mode="split" frame="floating" />);
    const inner = screen.container.querySelector('.mawy-editor-preview > .mawy-root');

    expect(inner?.getAttribute('data-mawy-frame')).toBe('box');

    const md = inner?.querySelector('.mawy-md');

    expect(md && getComputedStyle(md).paddingTop).not.toBe('0px');
  });
});

describe('the toolbar and the keyboard', () => {
  it('hangs the name of a button against either end of the bar from that end', async () => {
    // The surface switch is against the editor's own edge, and a name hung from
    // the middle of its first button reached past it, to be cut off by whatever
    // box the editor sits in.
    const screen = await render(<MawyEditor style={WIDE} defaultValue="Words." />);
    const tip = (label: string) =>
      getComputedStyle(page.getByRole('radio', { name: label }).element(), '::after');

    expect(tip('WYSIWYG').left).toBe('0px');
    expect(tip('WYSIWYG').translate).not.toContain('%');
    expect(tip('Source').left).toBe('0px');

    await screen.unmount();
  });

  it('inserts at the caret and takes the focus when something outside asks', async () => {
    for (const mode of ['plain', 'wysiwyg'] as const) {
      const onChange = vi.fn();
      const handle: { current: MawyEditorHandle | null } = { current: null };
      const screen = await render(
        <div>
          <MawyEditor defaultValue="one two" mode={mode} onChange={onChange} handle={handle} />
          <button type="button">Outside</button>
        </div>
      );
      const outside = screen.container.querySelector('button:not([data-mawy-toolbar-item])');

      if (mode === 'plain') {
        sourceOf(screen).focus();
        sourceOf(screen).setSelectionRange(4, 7);
      } else {
        put(bodyOf(screen), 'one two', 4, 7);
        await new Promise((done) => setTimeout(done, 30));
      }

      (outside as HTMLButtonElement).focus();
      handle.current?.insert('**three**');

      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('one **three**'));

      (outside as HTMLButtonElement).focus();
      handle.current?.focus();

      expect(document.activeElement).toBe(mode === 'plain' ? sourceOf(screen) : bodyOf(screen));

      await screen.unmount();
    }
  });

  it('wraps the selection when something outside asks, and keeps it selected', async () => {
    const onChange = vi.fn();
    const handle: { current: MawyEditorHandle | null } = { current: null };
    const screen = await render(
      <MawyEditor
        defaultValue="one two three"
        modes={['plain']}
        onChange={onChange}
        handle={handle}
      />
    );
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(4, 7);
    handle.current?.wrap(':kbd[', ']');

    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('one :kbd[two] three'));
    // Still on the word, so the same control pressed again wraps the same word.
    // Polled, because the selection is put back after the render the change
    // causes rather than with the change.
    await vi.waitFor(() => expect([input.selectionStart, input.selectionEnd]).toEqual([9, 12]));

    handle.current?.wrap('**', '**');

    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('one :kbd[**two**] three'));
  });

  it('puts the caret between the two halves when nothing is selected', async () => {
    const onChange = vi.fn();
    const handle: { current: MawyEditorHandle | null } = { current: null };
    const screen = await render(
      <MawyEditor defaultValue="one two" modes={['plain']} onChange={onChange} handle={handle} />
    );
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(4, 4);
    handle.current?.wrap(':kbd[', ']');

    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('one :kbd[]two'));
    await vi.waitFor(() => expect([input.selectionStart, input.selectionEnd]).toEqual([9, 9]));
  });

  it('wraps the Markdown under a selection on the drawn document', async () => {
    const onChange = vi.fn();
    const handle: { current: MawyEditorHandle | null } = { current: null };
    const screen = await render(
      <MawyEditor
        defaultValue="one **two** three"
        mode="wysiwyg"
        onChange={onChange}
        handle={handle}
      />
    );

    // The drawn word, which is the run inside the asterisks.
    put(bodyOf(screen), 'two', 0, 3);
    await new Promise((done) => setTimeout(done, 30));

    handle.current?.wrap(':kbd[', ']');

    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('one **:kbd[two]** three'));

    // And as one step: undone, it is the document it was.
    await userEvent.keyboard('{Control>}z{/Control}');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('one **two** three'));
  });

  /**
   * A selection from a run's words to the words outside it starts, in the
   * document, between the run's markers, and wrapping there crossed them:
   * `**:kbd[bold** text]`. The same drawn selection started before the
   * `<strong>` rather than inside its text gave `:kbd[**bold** text]`, so which
   * one a reader got depended on a DOM position nobody can see. The handle runs
   * over the range the toolbar's own formats do. See `wrapRange`.
   */
  it('wraps around a run the selection on the drawn document only half covers', async () => {
    const text = (root: HTMLElement, saying: string): Text => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);

      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if ((node as Text).data === saying) {
          return node as Text;
        }
      }

      throw new Error(`No run of text says ${JSON.stringify(saying)}.`);
    };
    type Place = (paragraph: HTMLElement) => [Node, number];
    const cases: [string, Place, Place, string][] = [
      [
        '**bold** text',
        (p) => [text(p, 'bold'), 0],
        (p) => [text(p, ' text'), 5],
        ':kbd[**bold** text]'
      ],
      [
        '**bold** text',
        (p) => [text(p, 'bold'), 2],
        (p) => [text(p, ' text'), 5],
        ':kbd[**bold** text]'
      ],
      [
        'text **bold**',
        (p) => [text(p, 'text '), 0],
        (p) => [text(p, 'bold'), 4],
        ':kbd[text **bold**]'
      ],
      [
        '*italic* text',
        (p) => [text(p, 'italic'), 0],
        (p) => [text(p, ' text'), 5],
        ':kbd[*italic* text]'
      ],
      [
        '~~struck~~ text',
        (p) => [text(p, 'struck'), 0],
        (p) => [text(p, ' text'), 5],
        ':kbd[~~struck~~ text]'
      ],
      [
        '[link](https://example.com) text',
        (p) => [text(p, 'link'), 0],
        (p) => [text(p, ' text'), 5],
        ':kbd[[link](https://example.com) text]'
      ],
      // The same drawn selections, started or ended on the paragraph rather
      // than in the run's text, which were already right.
      ['**bold** text', (p) => [p, 0], (p) => [text(p, ' text'), 5], ':kbd[**bold** text]'],
      [
        'text **bold**',
        (p) => [text(p, 'text '), 0],
        (p) => [p, p.childNodes.length],
        ':kbd[text **bold**]'
      ]
    ];

    for (const [value, from, to, expected] of cases) {
      const onChange = vi.fn();
      const handle: { current: MawyEditorHandle | null } = { current: null };
      const screen = await render(
        <MawyEditor defaultValue={value} mode="wysiwyg" onChange={onChange} handle={handle} />
      );
      const body = bodyOf(screen);
      const paragraph = body.querySelector('p') as HTMLElement;
      const range = document.createRange();
      const selection = document.getSelection() as Selection;

      body.focus();
      range.setStart(...from(paragraph));
      range.setEnd(...to(paragraph));
      selection.removeAllRanges();
      selection.addRange(range);
      await new Promise((done) => setTimeout(done, 30));

      handle.current?.wrap(':kbd[', ']');

      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(expected));
      await screen.unmount();
    }
  });

  it('wraps nothing in a read-only editor, or with nothing to wrap it in', async () => {
    const onChange = vi.fn();
    const handle: { current: MawyEditorHandle | null } = { current: null };
    const screen = await render(
      <div>
        <MawyEditor
          defaultValue="one"
          modes={['plain']}
          readOnly
          onChange={onChange}
          handle={handle}
        />
      </div>
    );

    handle.current?.wrap('**', '**');
    await screen.rerender(
      <div>
        <MawyEditor defaultValue="one" modes={['plain']} onChange={onChange} handle={handle} />
      </div>
    );
    handle.current?.wrap('', '');
    await new Promise((done) => setTimeout(done, 30));

    expect(onChange).not.toHaveBeenCalled();
  });

  it('inserts nothing into a read-only editor', async () => {
    const onChange = vi.fn();
    const handle: { current: MawyEditorHandle | null } = { current: null };

    await render(
      <MawyEditor
        defaultValue="one"
        modes={['plain']}
        readOnly
        onChange={onChange}
        handle={handle}
      />
    );

    handle.current?.insert('two');
    await new Promise((done) => setTimeout(done, 30));

    expect(onChange).not.toHaveBeenCalled();
  });

  it('offers the heading levels it was told to, from the menu and the keys alike', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue="Section"
        modes={['plain']}
        headingLevels={[2, 3, 4]}
        onChange={onChange}
        style={WIDE}
      />
    );
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(3, 3);
    await screen.getByRole('button', { name: 'Heading' }).click();

    await expect.element(screen.getByRole('radio', { name: 'Heading 4' })).toBeInTheDocument();
    expect(screen.container.querySelector('[role="radio"][aria-label="Heading 1"]')).toBe(null);
    expect(
      [...screen.container.querySelectorAll('.mawy-choice-option')].map((each) => each.textContent)
    ).toEqual(['Heading 2', 'Heading 3', 'Heading 4', 'Body text']);

    await screen.getByRole('radio', { name: 'Heading 4' }).click();
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('#### Section'));

    // `Mod`+`1` is not a level this editor offers, and `Mod`+`2` is.
    keys(input, '1');
    await new Promise((done) => setTimeout(done, 30));
    expect(onChange).toHaveBeenLastCalledWith('#### Section');

    keys(input, '2');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('## Section'));
  });

  it('holds the heading button down over a heading, and draws its level', async () => {
    const screen = await render(
      <MawyEditor defaultValue={'## Title\n\nWords'} mode="wysiwyg" style={WIDE} />
    );
    const button = () => screen.getByRole('button', { name: 'Heading' }).element();

    put(bodyOf(screen), 'Title', 2);
    await vi.waitFor(() => expect(button()).toHaveAttribute('data-mawy-pressed', 'true'));
    // The level's own icon, the one its option in the menu has.
    expect(button().querySelector('svg')?.getAttribute('class')).toContain('heading-2');
    // Drawn and not said: a button that opens a menu is not a toggle, and the
    // level is the option checked inside it.
    expect(button()).not.toHaveAttribute('aria-pressed');

    put(bodyOf(screen), 'Words', 2);
    await vi.waitFor(() => expect(button()).not.toHaveAttribute('data-mawy-pressed'));
    expect(button().querySelector('svg')?.getAttribute('class')).not.toContain('heading-2');
  });

  it('offers all six heading levels until it is told otherwise', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="Section" modes={['plain']} onChange={onChange} style={WIDE} />
    );
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(3, 3);
    await screen.getByRole('button', { name: 'Heading' }).click();

    await expect.element(screen.getByRole('radio', { name: 'Heading 6' })).toBeInTheDocument();
    expect(
      [...screen.container.querySelectorAll('.mawy-choice-option')].map((each) => each.textContent)
    ).toEqual([
      'Heading 1',
      'Heading 2',
      'Heading 3',
      'Heading 4',
      'Heading 5',
      'Heading 6',
      'Body text'
    ]);

    await screen.getByRole('radio', { name: 'Heading 6' }).click();
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('###### Section'));

    keys(input, '5');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('##### Section'));
  });

  it('draws the document the way a page with its own `h1` will', async () => {
    for (const mode of ['wysiwyg', 'preview'] as const) {
      const screen = await render(
        <MawyEditor defaultValue={'# Title\n\n## Part'} mode={mode} headingBase={2} />
      );

      expect(screen.container.querySelector('h1')).toBe(null);
      expect(screen.container.querySelector('h2')?.textContent).toBe('Title');
      expect(screen.container.querySelector('h3')?.textContent).toBe('Part');

      await screen.unmount();
    }
  });

  it('says what the application tells it to, placeholders and all', async () => {
    const screen = await render(
      <MawyEditor
        defaultValue={'one\ntwo'}
        modes={['plain', 'split']}
        locale="en"
        strings={{
          lang: 'de',
          bold: 'Fett',
          statusPosition: 'Zeile %L, Spalte %C (Zeile %L)',
          document: 'Dokument'
        }}
        style={WIDE}
      />
    );
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(5, 5);

    await expect.element(screen.getByRole('button', { name: 'Fett' })).toBeInTheDocument();
    await expect.element(screen.getByRole('button', { name: 'Italic' })).toBeInTheDocument();
    await vi.waitFor(() =>
      expect(screen.container.querySelector('.mawy-status')?.textContent).toContain(
        'Zeile 2, Spalte 2 (Zeile 2)'
      )
    );
    expect(screen.container.querySelector('.mawy-toolbar')?.getAttribute('lang')).toBe('de');

    // The preview is handed the same words.
    await screen.getByRole('radio', { name: 'Side by side' }).click();
    await expect.element(screen.getByRole('article', { name: 'Dokument' })).toBeInTheDocument();
  });

  it('runs a command on the selection, and draws itself as pressed once it has', async () => {
    const screen = await render(<MawyEditor defaultValue="one two three" modes={['plain']} />);
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(4, 7);

    await screen.getByRole('button', { name: 'Bold' }).click();

    expect(input.value).toBe('one **two** three');
    await expect
      .element(screen.getByRole('button', { name: 'Bold' }))
      .toHaveAttribute('aria-pressed', 'true');
  });

  it('reaches the same command from the keyboard', async () => {
    const screen = await render(<MawyEditor defaultValue="one two three" modes={['plain']} />);
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(4, 7);
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'b', metaKey: true, bubbles: true, cancelable: true })
    );

    await expect.element(screen.getByRole('textbox')).toHaveValue('one **two** three');
  });

  /**
   * Both halves of a footnote at once, because the parser draws one only where
   * there is a note to draw. `Mod`+`Alt`+`F` is where Word and Google Docs put
   * it, and it has to arrive before the find bar's own `Mod`+`F`.
   */
  it('writes a footnote and its note, from the button and from Mod+Alt+F', async () => {
    const screen = await render(
      <div style={WIDE}>
        <MawyEditor defaultValue="Garden notes." modes={['plain']} />
      </div>
    );
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(6, 6);

    await screen.getByRole('button', { name: 'Footnote' }).click();

    await expect.element(screen.getByRole('textbox')).toHaveValue('Garden[^1] notes.\n\n[^1]: ');
    expect(input.selectionStart).toBe(25);

    input.focus();
    input.setSelectionRange(17, 17);
    input.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'f',
        code: 'KeyF',
        metaKey: true,
        altKey: true,
        bubbles: true,
        cancelable: true
      })
    );

    // Counted on, and the second note goes on the line under the first.
    await expect
      .element(screen.getByRole('textbox'))
      .toHaveValue('Garden[^1] notes.[^2]\n\n[^1]: \n[^2]: ');
    expect(screen.container.querySelector('.mawy-find')).toBe(null);
  });

  /*
   * Pressed rather than dispatched, because which of these arrive at all is
   * the question: under `Shift` a `7` is `&` and a `.` is `>`, so a handler
   * reading the character would never see the key it was written for.
   */
  it('reaches the block commands and the image from the keyboard as well', async () => {
    const cases: [keys: string, after: string][] = [
      ['{Control>}{Shift>}.{/Shift}{/Control}', '> Words.'],
      ['{Control>}{Shift>}8{/Shift}{/Control}', '- Words.'],
      ['{Control>}{Shift>}7{/Shift}{/Control}', '1. Words.'],
      ['{Control>}{Shift>}9{/Shift}{/Control}', '- [ ] Words.'],
      ['{Control>}{Shift>}e{/Shift}{/Control}', '```\nWords.\n```'],
      ['{Control>}{Shift>}k{/Shift}{/Control}', '![Words.](url)'],
      ['{Control>}{Shift>},{/Shift}{/Control}', 'Words.\n\n---\n']
    ];

    for (const [pressed, after] of cases) {
      const screen = await render(<MawyEditor defaultValue="Words." modes={['plain']} />);
      const input = sourceOf(screen);

      input.focus();
      // The divider goes after the words, and everything else takes them.
      input.setSelectionRange(after.endsWith('---\n') ? 6 : 0, 6);
      await userEvent.keyboard(pressed);

      await expect.poll(() => input.value).toBe(after);
    }
  });

  /*
   * Dispatched, because what is under test is a keyboard this machine has not
   * got: the key's position is only asked about when what it typed was not a
   * letter, and never under `AltGr`, which arrives as `Ctrl` and `Alt` together.
   */
  it('reads a key by its position only where it typed no letter and no AltGr was held', async () => {
    const screen = await render(<MawyEditor defaultValue="Words." modes={['plain']} />);
    const input = sourceOf(screen);
    const press = (init: KeyboardEventInit) => {
      const event = new KeyboardEvent('keydown', {
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
        ...init
      });

      input.dispatchEvent(event);

      return event.defaultPrevented;
    };

    input.focus();
    input.setSelectionRange(0, 6);

    // Dvorak's `V` is where QWERTY has `.`, and `Ctrl`+`Shift`+`V` pastes as
    // plain text there.
    expect(press({ key: 'V', code: 'Period' })).toBe(false);
    // US-International's `AltGr`+`Shift`+`,` types `Ç`.
    expect(press({ key: 'Ç', code: 'Comma', altKey: true })).toBe(false);
    expect(input.value).toBe('Words.');

    // A mark typed under `Shift` is still read by where its key is.
    expect(press({ key: '>', code: 'Period' })).toBe(true);
    await expect.poll(() => input.value).toBe('> Words.');
  });

  it('carries a list marker down on Enter, and takes it away on the empty item', async () => {
    const screen = await render(<MawyEditor defaultValue="- one" modes={['plain']} />);
    const input = sourceOf(screen);
    const enter = () =>
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      );

    input.focus();
    input.setSelectionRange(5, 5);
    enter();

    await expect.element(screen.getByRole('textbox')).toHaveValue('- one\n- ');

    enter();

    // A blank line under the list, so the next thing typed is a paragraph of
    // its own rather than the item's lazy continuation. See `partedFrom`.
    await expect.element(screen.getByRole('textbox')).toHaveValue('- one\n\n');
  });

  /**
   * And the way out of it that is not a key at all. Nothing was typed on the
   * line, so there is nothing to keep it for: a reader who changed their mind
   * by moving the caret was left with the list drawn further apart than the
   * one they had, and nothing on the page to say why.
   */
  it('takes the line a given-up bullet left back when the caret leaves it', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <div style={WIDE}>
        <MawyEditor defaultValue={'- aa\n- bb\n- cc'} mode="wysiwyg" onChange={onChange} />
      </div>
    );
    const body = bodyOf(screen);

    put(body, 'bb', 2);
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('- aa\n- bb\n- \n- cc'));
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('- aa\n- bb\n\n- cc'));

    await userEvent.keyboard('{ArrowUp}');

    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('- aa\n- bb\n- cc'));
    await vi.waitFor(() =>
      expect([...body.children].map((block) => block.tagName)).toEqual(['UL'])
    );
  });

  /**
   * And the way back in. The paragraph the give-up leaves has nothing in it
   * and no blank line of its own, so the one thing a delete there can mean is
   * the list going back together — and without it the key was dead, which is
   * what a reader who changed their mind found. See `betweenItems`.
   */
  it('takes the line a given-up bullet left back, with Backspace or with Delete', async () => {
    for (const key of ['{Backspace}', '{Delete}'] as const) {
      const onChange = vi.fn();
      const screen = await render(
        <div style={WIDE}>
          <MawyEditor defaultValue={'- aa\n- bb\n- cc'} mode="wysiwyg" onChange={onChange} />
        </div>
      );
      const body = bodyOf(screen);

      put(body, 'bb', 2);
      await userEvent.keyboard('{Enter}');
      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('- aa\n- bb\n- \n- cc'));
      await userEvent.keyboard('{Enter}');
      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('- aa\n- bb\n\n- cc'));

      await userEvent.keyboard(key);
      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('- aa\n- bb\n- cc'));

      // And it is the one tight list it was, rather than the two it was drawn
      // as while the caret was between them.
      await vi.waitFor(() =>
        expect([...body.children].map((block) => block.tagName)).toEqual(['UL'])
      );
      await screen.unmount();
    }
  });

  /**
   * The same way out, taken from an item the previous `Enter` made, which is
   * how anybody reaches it: type a list, press `Enter` in the middle of it,
   * press it again on the item that opened.
   *
   * One blank line does not end a list — `- one`, nothing, `- two` is one
   * loose list to CommonMark — so the caret was left inside a block with
   * nowhere in it to put it. It went to the end of the item above, the list
   * opened up to the spacing a loose one is drawn with, and the next `Enter`
   * did nothing, because the caret the editor was holding was not the caret
   * that was on the page. See `withRoom`.
   */
  it('leaves the middle of a list on the second Enter, and draws the line it left', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <div style={WIDE}>
        <MawyEditor defaultValue={'- one\n- two'} mode="wysiwyg" onChange={onChange} />
      </div>
    );
    const body = bodyOf(screen);

    put(body, 'one', 3);
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('- one\n- \n- two'));

    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('- one\n\n- two'));

    // Drawn as the two lists and the paragraph between them that the first
    // letter typed will make, with the caret on that paragraph.
    await vi.waitFor(() =>
      expect([...body.children].map((block) => block.tagName)).toEqual(['UL', 'P', 'UL'])
    );
    expect(body.children[1].contains(document.getSelection()?.anchorNode ?? null)).toBe(true);

    // And the letter writes the blank line that parts it, which is the one
    // thing the source surface writes there too.
    await userEvent.keyboard('X');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('- one\n\nX\n- two'));
  });

  /**
   * The way out of the middle of a list. `Enter` gives the marker up, and
   * between two items there is nowhere to put the blank line that would part
   * the caret from them, so the first letter typed there writes it. Both
   * surfaces, because both draw the same parse. See `keptList`.
   */
  it('parts the line a given-up bullet left from the list, on the first letter typed', async () => {
    const screen = await render(
      <div style={WIDE}>
        <MawyEditor defaultValue={'- a\n- \n- b'} modes={['plain']} />
      </div>
    );
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(6, 6);
    input.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    );

    await expect.element(screen.getByRole('textbox')).toHaveValue('- a\n\n- b');

    await userEvent.keyboard('c');

    await expect.element(screen.getByRole('textbox')).toHaveValue('- a\n\nc\n- b');
    expect(input.selectionStart).toBe(6);

    // And the next letter is an ordinary one, written where the caret is.
    await userEvent.keyboard('d');

    await expect.element(screen.getByRole('textbox')).toHaveValue('- a\n\ncd\n- b');

    await screen.unmount();

    const drawn = vi.fn();
    const document_ = await render(
      <div style={WIDE}>
        <MawyEditor defaultValue={'- a\n- \n- b'} mode="wysiwyg" onChange={drawn} />
      </div>
    );

    put(bodyOf(document_), '', 0);
    await new Promise((done) => setTimeout(done, 30));
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(drawn).toHaveBeenLastCalledWith('- a\n\n- b'));
    await userEvent.keyboard('c');
    await vi.waitFor(() => expect(drawn).toHaveBeenLastCalledWith('- a\n\nc\n- b'));
  });

  /**
   * On a Mac the platform means the document by these two: `End` scrolls to the
   * bottom and leaves the caret where it was, and `Shift`+`End` selects to the
   * end of the whole document. An editor means the line.
   */
  it('goes to the ends of the line on Home and End', async () => {
    const wrapped = 'zero one two three four five six seven eight nine ten eleven twelve';
    const screen = await render(
      <div style={{ width: 320, height: 240 }}>
        <MawyEditor defaultValue={`first line\n${wrapped}\nlast line`} modes={['plain']} />
      </div>
    );
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(51, 51);
    await userEvent.keyboard('{Home}');

    // The line the gutter numbers, whichever row of it the caret was drawn on.
    await vi.waitFor(() => expect(input.selectionStart).toBe(11));

    await userEvent.keyboard('{End}');

    await vi.waitFor(() => expect(input.selectionEnd).toBe(11 + wrapped.length));

    // `Shift` extends from where the selection started rather than moving.
    input.setSelectionRange(51, 51);
    await userEvent.keyboard('{Shift>}{Home}{/Shift}');

    await vi.waitFor(() => expect([input.selectionStart, input.selectionEnd]).toEqual([11, 51]));
    expect(input.selectionDirection).toBe('backward');

    // On the drawn document the line is the row, which is what `Home` already
    // does there and what `End` is answered for.
    await screen.unmount();

    const long = `${wrapped} thirteen fourteen fifteen sixteen seventeen eighteen nineteen`;
    const drawn = await render(
      <div style={{ width: 320, height: 240 }}>
        <MawyEditor defaultValue={`first line\n\n${long}\n\nlast line`} mode="wysiwyg" />
      </div>
    );
    const body = bodyOf(drawn);
    const paragraph = [...body.querySelectorAll('p')].find((each) =>
      each.textContent?.startsWith('zero ')
    ) as HTMLElement;

    put(body, paragraph.textContent as string, 40);
    await new Promise((done) => setTimeout(done, 30));
    await userEvent.keyboard('{End}');

    const after = await vi.waitFor(() => {
      const at = (document.getSelection() as Selection).anchorOffset;

      expect(at).toBeGreaterThan(40);

      return at;
    });

    // The end of the row rather than of the paragraph, which is the line a
    // surface that draws rows and numbers nothing has.
    expect(after).toBeLessThan(long.length);
  });

  it('refuses a second space and a second blank line on the source, and says which', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="one" modes={['plain']} onChange={onChange} />
    );
    const input = sourceOf(screen);
    const said = () => screen.container.querySelector('.mawy-notice')?.textContent;

    input.focus();
    input.setSelectionRange(3, 3);
    await userEvent.keyboard('   two');

    // Markdown draws a run of spaces as one and a run of blank lines as
    // nothing, so a source that kept them said something the drawn document
    // could not show. See `crowdedBy`.
    await vi.waitFor(() => expect(input.value).toBe('one two'));
    expect(said()).toBe('Only one space in a row.');

    input.setSelectionRange(7, 7);
    await userEvent.keyboard('{Enter}{Enter}{Enter}three');

    await vi.waitFor(() => expect(input.value).toBe('one two\n\nthree'));
    expect(said()).toBe('Only one blank line in a row.');
  });

  it('steps over the space and the blank line in front of the caret on the source', async () => {
    const screen = await render(<MawyEditor defaultValue={'one two\n\nthree'} modes={['plain']} />);
    const input = sourceOf(screen);
    const said = () => screen.container.querySelector('.mawy-notice')?.textContent;

    input.focus();
    input.setSelectionRange(3, 3);
    await userEvent.keyboard(' ');

    // Over the space rather than refused, which is where a second one would
    // have put the caret. See `steppedOver`.
    await vi.waitFor(() => expect(input.selectionStart).toBe(4));
    expect(input.value).toBe('one two\n\nthree');
    expect(said()).toBeUndefined();

    // With nothing left in front of it to step over, the next is refused.
    await userEvent.keyboard(' ');
    await vi.waitFor(() => expect(said()).toBe('Only one space in a row.'));
    expect(input.value).toBe('one two\n\nthree');

    // Down the blank line a line at a time, and refused on the line under it.
    input.setSelectionRange(7, 7);
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(input.selectionStart).toBe(8));
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(input.selectionStart).toBe(9));
    expect(input.value).toBe('one two\n\nthree');

    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(said()).toBe('Only one blank line in a row.'));
    expect(input.value).toBe('one two\n\nthree');
  });

  it('keeps the spaces and the blank lines a code block is written with', async () => {
    const screen = await render(<MawyEditor defaultValue={'```\ncode\n```'} modes={['plain']} />);
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(8, 8);
    await userEvent.keyboard('  x{Enter}{Enter}y');

    // Every character in there is the character it is, which is the whole of
    // what a code block is for.
    await vi.waitFor(() => expect(input.value).toBe('```\ncode  x\n\ny\n```'));
    expect(screen.container.querySelector('.mawy-notice')).toBeNull();
  });

  it('writes a hard break on Shift+Enter, the way the drawn document does', async () => {
    const screen = await render(
      <MawyEditor defaultValue={'one two\n\n```\ncode\n```'} modes={['plain']} />
    );
    const input = sourceOf(screen);
    const press = () => {
      const event = new KeyboardEvent('keydown', {
        key: 'Enter',
        shiftKey: true,
        bubbles: true,
        cancelable: true
      });

      input.dispatchEvent(event);

      return event;
    };

    input.focus();
    input.setSelectionRange(3, 3);

    // Two spaces and a line ending. A bare line ending, which the field would
    // have written on its own, is one space to a Markdown parser.
    expect(press().defaultPrevented).toBe(true);
    await expect.element(screen.getByRole('textbox')).toHaveValue('one  \n two\n\n```\ncode\n```');

    // In a code block a line ending is a line ending and nothing else.
    input.setSelectionRange(18, 18);
    press();
    await expect
      .element(screen.getByRole('textbox'))
      .toHaveValue('one  \n two\n\n```\nco\nde\n```');
  });

  it('leaves Enter to the input method while a syllable is being composed', async () => {
    const screen = await render(<MawyEditor defaultValue="- 하" modes={['plain']} />);
    const input = sourceOf(screen);
    const enter = (composing: boolean) => {
      const event = new KeyboardEvent('keydown', {
        key: 'Enter',
        isComposing: composing,
        bubbles: true,
        cancelable: true
      });

      input.dispatchEvent(event);

      return event;
    };

    input.focus();
    input.setSelectionRange(3, 3);

    // The key that finishes a Korean syllable reaches the page as an ordinary
    // `Enter`, with `isComposing` set. Carrying the marker down there wrote
    // into a document the composition had not finished changing and ended the
    // composition to do it, so the syllable went and an empty item was left in
    // its place.
    expect(enter(true).defaultPrevented).toBe(false);
    expect(input.value).toBe('- 하');

    // And the key means what it says once the composition is over.
    expect(enter(false).defaultPrevented).toBe(true);
    await expect.element(screen.getByRole('textbox')).toHaveValue('- 하\n- ');
  });

  it('indents with Tab, and lets go of it after Escape', async () => {
    const screen = await render(<MawyEditor defaultValue="one" modes={['plain']} />);
    const input = sourceOf(screen);
    const press = (key: string, shift = false) => {
      const event = new KeyboardEvent('keydown', {
        key,
        shiftKey: shift,
        bubbles: true,
        cancelable: true
      });

      input.dispatchEvent(event);

      return event;
    };

    input.focus();
    input.setSelectionRange(0, 0);

    expect(press('Tab').defaultPrevented).toBe(true);
    await expect.element(screen.getByRole('textbox')).toHaveValue('  one');

    // Going back takes the line's indentation off rather than the two
    // characters in front of the caret, which is what `Shift`+`Tab` means.
    input.setSelectionRange(2, 2);
    expect(press('Tab', true).defaultPrevented).toBe(true);
    await expect.element(screen.getByRole('textbox')).toHaveValue('one');

    // A textarea that swallows Tab is a keyboard trap, so Escape opens it —
    // and the next Tab after that is the browser's, which is the way out.
    press('Escape');
    expect(press('Tab').defaultPrevented).toBe(false);
    await expect.element(screen.getByRole('textbox')).toHaveValue('one');

    // And the door closes again behind whatever is typed next.
    press('a');
    expect(press('Tab').defaultPrevented).toBe(true);
  });

  it('says how to get out, where a screen reader will hear it', async () => {
    const screen = await render(<MawyEditor defaultValue="one" modes={['plain']} />);
    const input = sourceOf(screen);
    const hint = screen.container.querySelector(`#${input.getAttribute('aria-describedby')}`);

    expect(hint?.textContent).toContain('Escape');
  });

  it('draws only the controls it was given', async () => {
    const screen = await render(
      <MawyEditor defaultValue={DOCUMENT} toolbar={['bold', 'italic']} modes={['plain']} />
    );
    const labels = [...screen.container.querySelectorAll<HTMLElement>('.mawy-toolbar .mawy-button')]
      .filter((button) => button.offsetParent !== null)
      .map((button) => button.getAttribute('aria-label'));

    // Two controls fit anywhere, so the overflow menu is not drawn either.
    expect(labels).toEqual(['Bold', 'Italic']);
  });

  /**
   * The toolbar in a bar too narrow for it.
   *
   * Eighteen buttons is wider than a narrow editor, and what used to happen was
   * a second row the layout above had made no room for — the buttons went on
   * and the bar did not grow. Now the row keeps what fits and the rest is one
   * menu at the end, whole groups at a time and from the end, so the order an
   * application wrote is the order they go in.
   */
  it('puts what does not fit into a menu, and gives it all back', async () => {
    const wide = { width: 900, height: 400 };
    const narrow = { width: 380, height: 400 };
    const screen = await render(
      <div style={wide}>
        <MawyEditor defaultValue={DOCUMENT} modes={['plain']} />
      </div>
    );

    // In the row itself: a control the menu is holding is on the page too once
    // the menu is open, and being open is the state this asks questions in.
    const inRow = () =>
      [...screen.container.querySelectorAll<HTMLElement>('.mawy-toolbar .mawy-button')]
        .filter((button) => button.offsetParent !== null && !button.closest('.mawy-menu-panel'))
        .map((button) => button.getAttribute('aria-label'));

    await vi.waitFor(() => expect(inRow()).toContain('Bold'));

    expect(inRow()).toContain('Find');
    expect(inRow()).not.toContain('More controls');

    const box = screen.container.firstElementChild as HTMLElement;

    box.style.width = `${narrow.width}px`;

    await vi.waitFor(() => expect(inRow()).toContain('More controls'));

    // From the end: the surface switch is still there and the file controls are
    // the first to go.
    expect(inRow()).toContain('Source');
    expect(inRow()).not.toContain('Find');

    // And in the menu, which is where the row said they were.
    await screen.getByRole('button', { name: 'More controls' }).click();
    await expect.element(screen.getByRole('button', { name: 'Find' })).toBeInTheDocument();

    box.style.width = `${wide.width}px`;

    await vi.waitFor(() => expect(inRow()).toContain('Find'));
    expect(inRow()).not.toContain('More controls');
  });

  /**
   * A group's own width is not what it takes up. The rule drawn before it is a
   * pixel wide with five of margin on each side, and the row puts two more
   * between every pair of children — about fifteen pixels a group, and none of
   * it in the number the group reports. Counted that way the row kept a group
   * it had no room for, and the row cannot grow: what it kept was drawn past
   * its own end.
   */
  it('keeps every control it shows inside the row it shows them in', async () => {
    const screen = await render(
      <div style={{ width: 620 }}>
        <MawyEditor defaultValue={DOCUMENT} modes={['plain']} />
      </div>
    );
    const row = screen.container.querySelector('.mawy-toolbar-controls') as HTMLElement;

    // The measuring is a layout effect, so it has already run by the time the
    // render resolves — what is on the page here is the row's answer.
    const edge = row.getBoundingClientRect().right;
    const drawn = [...row.querySelectorAll<HTMLElement>('.mawy-button')].filter(
      (button) => button.offsetParent !== null
    );
    const past = drawn
      .filter((button) => button.getBoundingClientRect().right > edge + 1)
      .map((button) => button.getAttribute('aria-label'));

    expect(drawn.length).toBeGreaterThan(1);
    expect(past).toEqual([]);
  });

  it('stays one row where even a single group cannot fit', async () => {
    // One group, and nothing for the menu to take that would help: what is left
    // when a bar is narrower than the smallest thing it can show. It clips
    // rather than wrapping, because a second row is one the layout above the
    // toolbar made no room for and the buttons on it leave the bar.
    const screen = await render(
      <div style={{ width: 200, height: 400 }}>
        <MawyEditor
          defaultValue={DOCUMENT}
          modes={['plain']}
          toolbar={[
            'bold',
            'italic',
            'strikethrough',
            'code',
            'link',
            'image',
            'quote',
            'codeBlock'
          ]}
        />
      </div>
    );

    const bar = screen.container.querySelector('.mawy-toolbar') as HTMLElement;
    const button = screen.container.querySelector('.mawy-toolbar .mawy-button') as HTMLElement;

    await vi.waitFor(() => expect(button.offsetHeight).toBeGreaterThan(0));

    // One row of buttons and the bar's own padding, and nothing like two.
    expect(bar.offsetHeight).toBeLessThan(button.offsetHeight * 2);
  });
});

/**
 * Finding and replacing.
 *
 * The arithmetic has its own file. What is left for a browser is the part that
 * only exists once there is a surface: the bar taking the focus, the selection
 * landing on the match, and `Escape` giving the focus back to the document
 * rather than dropping it on the page.
 */
describe('finding', () => {
  const open = async (screen: { container: HTMLElement }) => {
    sourceOf(screen).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true })
    );

    await vi.waitFor(() => expect(screen.container.querySelector('.mawy-find')).not.toBe(null));
  };

  const findField = (screen: { container: HTMLElement }) =>
    screen.container.querySelector('.mawy-find-input') as HTMLInputElement;

  /**
   * Typed into, rather than assigned to.
   *
   * React watches a controlled input through its own `value` setter, so writing
   * to the property directly tells the tracker the value is already what it is
   * and `onChange` never fires — the next render puts the old value back. Going
   * through the prototype's setter is what leaves the tracker behind.
   */
  const type = (field: HTMLInputElement, text: string) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;

    setter?.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  };

  it('finds on the drawn document what the page draws, and marks it there', async () => {
    const source = 'A **bold** word, [a link](https://bold.example) and bold.';
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={source} mode="wysiwyg" onChange={onChange} style={WIDE} />
    );

    put(bodyOf(screen), 'A ', 1);
    bodyOf(screen).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true })
    );
    await vi.waitFor(() => expect(document.activeElement).toBe(findField(screen)));

    type(findField(screen), 'bold');

    // Not the one in the address, which the page does not draw.
    await vi.waitFor(() =>
      expect(screen.container.querySelector('.mawy-find-count')?.textContent).toBe('1 of 2')
    );

    if (typeof CSS !== 'undefined' && 'highlights' in CSS) {
      await vi.waitFor(() => expect(CSS.highlights.get('mawy-find')?.size).toBe(2));
      expect(CSS.highlights.get('mawy-find-current')?.size).toBe(1);
    }

    // Stepping leaves the focus in the bar, and closing it selects the match.
    // The first press goes to the match after the caret, and the second on.
    for (let press = 0; press < 2; press += 1) {
      findField(screen).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
      );
      await new Promise((done) => setTimeout(done, 30));
    }

    await vi.waitFor(() =>
      expect(screen.container.querySelector('.mawy-find-count')?.textContent).toBe('2 of 2')
    );
    expect(document.activeElement).toBe(findField(screen));

    findField(screen).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    );
    await vi.waitFor(() => expect(document.activeElement).toBe(bodyOf(screen)));
    expect(document.getSelection()?.getRangeAt(0).toString()).toBe('bold');

    if (typeof CSS !== 'undefined' && 'highlights' in CSS) {
      expect(CSS.highlights.has('mawy-find')).toBe(false);
    }
  });

  it('replaces on the drawn document what it counted and nothing hidden', async () => {
    const source = 'A **bold** word, [a link](https://bold.example) and bold.';
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={source} mode="wysiwyg" onChange={onChange} style={WIDE} />
    );

    await userEvent.click(page.getByRole('button', { name: 'Find' }));
    type(findField(screen), 'bold');
    type(screen.container.querySelectorAll('.mawy-find-input')[1] as HTMLInputElement, 'b');

    await userEvent.click(page.getByRole('button', { name: 'Replace', exact: true }));
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith(
        'A **b** word, [a link](https://bold.example) and bold.'
      )
    );

    await userEvent.click(page.getByRole('button', { name: 'Replace all' }));
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith(
        'A **b** word, [a link](https://bold.example) and b.'
      )
    );
  });

  it('closes from the toolbar button that opened it', async () => {
    const screen = await render(
      <MawyEditor defaultValue="one two one" modes={['plain']} style={WIDE} />
    );
    const button = () => screen.getByRole('button', { name: 'Find' }).element();

    await userEvent.click(button());
    await vi.waitFor(() => expect(screen.container.querySelector('.mawy-find')).not.toBeNull());
    expect(button()).toHaveAttribute('aria-pressed', 'true');

    // Pressed while the bar is open, which is how it is turned back off.
    await userEvent.click(button());
    await vi.waitFor(() => expect(screen.container.querySelector('.mawy-find')).toBeNull());
  });

  it('reads the query as a regular expression when switched to, and says when it is not one', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue="On 2024-01-02 and 2025-12-31."
        modes={['plain']}
        onChange={onChange}
        style={WIDE}
      />
    );
    const count = () => screen.container.querySelector('.mawy-find-count')?.textContent;

    await open(screen);
    type(findField(screen), '(\\d{4})-(\\d\\d)-(\\d\\d)');
    await vi.waitFor(() => expect(count()).toBe('No matches'));

    await userEvent.click(screen.getByRole('button', { name: 'Regular expression' }));
    await vi.waitFor(() => expect(count()).toBe('1 of 2'));

    // What a match captured is written into its replacement.
    type(screen.container.querySelectorAll('.mawy-find-input')[1] as HTMLInputElement, '$3/$2/$1');
    await userEvent.click(screen.getByRole('button', { name: 'Replace all' }));
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('On 02/01/2024 and 31/12/2025.')
    );

    // A pattern half typed is not one, and finds nothing rather than failing.
    type(findField(screen), '(');
    await vi.waitFor(() => expect(count()).toBe('Invalid pattern'));
  });

  it('opens on the shortcut, takes the focus, and counts what it found', async () => {
    const screen = await render(<MawyEditor defaultValue="one two one" modes={['plain']} />);

    await open(screen);

    const field = findField(screen);

    await vi.waitFor(() => expect(document.activeElement).toBe(field));

    type(field, 'one');

    await vi.waitFor(() =>
      expect(screen.container.querySelector('.mawy-find-count')?.textContent).toBe('1 of 2')
    );
  });

  it('selects the match it went to, in the source', async () => {
    const screen = await render(<MawyEditor defaultValue="one two one" modes={['plain']} />);
    const input = sourceOf(screen);

    await open(screen);

    const field = findField(screen);

    type(field, 'one');

    field.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    );

    await vi.waitFor(() => expect([input.selectionStart, input.selectionEnd]).toEqual([8, 11]));
  });

  it('marks every match as the query is typed, and the current one apart', async () => {
    const screen = await render(<MawyEditor defaultValue="one two one" modes={['plain']} />);

    await open(screen);

    type(findField(screen), 'one');

    await vi.waitFor(() => {
      const hits = screen.container.querySelectorAll('.mawy-find-hit');

      expect(hits.length).toBe(2);
      expect([...hits].filter((hit) => hit.hasAttribute('data-mawy-current')).length).toBe(1);
    });
  });

  /**
   * Each line is handed only the matches that are on it, which means the
   * matches are cut against the lines once rather than looked through again for
   * every line. The arithmetic that does the cutting is what this checks: a
   * match against the very start of a line and one against its very end are
   * where an offset that is out by one shows up.
   */
  it('draws each match on the line it is actually on', async () => {
    const screen = await render(
      <MawyEditor defaultValue={'aa bb\ncc\nbb aa bb'} modes={['plain']} />
    );

    await open(screen);

    type(findField(screen), 'bb');

    /** Where a drawn piece starts in the line it is drawn on. */
    const columnOf = (line: Element, hit: Element) => {
      const range = document.createRange();

      range.setStart(line, 0);
      range.setEndBefore(hit);

      return range.toString().length;
    };

    await vi.waitFor(() => {
      const drawn = [...screen.container.querySelectorAll('.mawy-source-line')].map((line) =>
        [...line.querySelectorAll('.mawy-find-hit')].map((hit) => [
          hit.textContent,
          columnOf(line, hit)
        ])
      );

      expect(drawn).toEqual([
        [['bb', 3]],
        [],
        [
          ['bb', 0],
          ['bb', 6]
        ]
      ]);
    });
  });

  it('steps to the next match on Enter without handing the document the focus', async () => {
    const screen = await render(<MawyEditor defaultValue="one two one" modes={['plain']} />);

    await open(screen);

    const field = findField(screen);

    type(field, 'one');

    await vi.waitFor(() =>
      expect(screen.container.querySelector('.mawy-find-count')?.textContent).toBe('1 of 2')
    );

    field.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    );

    await vi.waitFor(() =>
      expect(screen.container.querySelector('.mawy-find-count')?.textContent).toBe('2 of 2')
    );

    // The whole point of the change: the query is still being typed, so the
    // next keystroke has to reach the field and not the document.
    expect(document.activeElement).toBe(field);
  });

  it('opens with what was selected already in it', async () => {
    const screen = await render(<MawyEditor defaultValue="one two one" modes={['plain']} />);
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(4, 7);
    await open(screen);

    await vi.waitFor(() => expect(findField(screen).value).toBe('two'));
  });

  it('replaces the one it is on, and then all of them', async () => {
    const screen = await render(<MawyEditor defaultValue="one two one" modes={['plain']} />);

    await open(screen);

    const field = findField(screen);

    type(field, 'one');

    const replacement = screen.container.querySelectorAll(
      '.mawy-find-input'
    )[1] as HTMLInputElement;

    type(replacement, 'ONE');

    (
      screen.container.querySelector('button[data-mawy-tip="Replace"]') as HTMLButtonElement
    ).click();

    await vi.waitFor(() => expect(sourceOf(screen).value).toBe('ONE two one'));

    (
      screen.container.querySelector('button[data-mawy-tip="Replace all"]') as HTMLButtonElement
    ).click();

    await vi.waitFor(() => expect(sourceOf(screen).value).toBe('ONE two ONE'));
  });

  it('closes on Escape and gives the focus back to the source', async () => {
    const screen = await render(<MawyEditor defaultValue="one two one" modes={['plain']} />);

    await open(screen);

    findField(screen).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    );

    await vi.waitFor(() => expect(screen.container.querySelector('.mawy-find')).toBe(null));
    expect(document.activeElement).toBe(sourceOf(screen));
  });

  it('is not offered where there is no source to search', async () => {
    const screen = await render(<MawyEditor defaultValue="one" modes={['preview']} />);

    expect(screen.container.querySelector('.mawy-find')).toBe(null);
  });
});

/**
 * Opening a file, and saving one.
 *
 * The naming and the reading are pure functions with a file of their own. What
 * is left here is the wiring: the picker reaching the document, and `onSave`
 * being handed the text and the name rather than the browser being handed a
 * download.
 */
describe('files', () => {
  it('opens a file into the document, and offers its name back when saving', async () => {
    const saved: [string, string][] = [];
    const screen = await render(
      <MawyEditor
        defaultValue="Before."
        modes={['plain']}
        onSave={(value, name) => saved.push([value, name])}
      />
    );
    const picker = screen.container.querySelector('input[type="file"]') as HTMLInputElement;
    const transfer = new DataTransfer();

    transfer.items.add(new File(['# Opened'], 'notes.md', { type: 'text/markdown' }));
    picker.files = transfer.files;
    picker.dispatchEvent(new Event('change', { bubbles: true }));

    await vi.waitFor(() => expect(sourceOf(screen).value).toBe('# Opened'));

    (screen.container.querySelector('button[data-mawy-tip="Save"]') as HTMLButtonElement).click();

    expect(saved).toEqual([['# Opened', 'notes.md']]);
  });

  it('names a document nobody opened after its first heading', async () => {
    const saved: string[] = [];
    const screen = await render(
      <MawyEditor
        defaultValue={'# Getting started\n\nWords.'}
        modes={['plain']}
        onSave={(_, name) => saved.push(name)}
      />
    );

    (screen.container.querySelector('button[data-mawy-tip="Save"]') as HTMLButtonElement).click();

    expect(saved).toEqual(['Getting started.md']);
  });

  it('reaches saving from the keyboard, where the browser would have saved the page', async () => {
    const saved: string[] = [];
    const screen = await render(
      <MawyEditor defaultValue="Words." modes={['plain']} onSave={(value) => saved.push(value)} />
    );
    const event = new KeyboardEvent('keydown', {
      key: 's',
      metaKey: true,
      bubbles: true,
      cancelable: true
    });

    sourceOf(screen).focus();
    sourceOf(screen).dispatchEvent(event);

    expect(event.defaultPrevented).toBe(true);
    expect(saved).toEqual(['Words.']);
  });

  it('says so about a file it will not read, rather than reading it', async () => {
    const screen = await render(<MawyEditor defaultValue="Before." modes={['plain']} />);
    const picker = screen.container.querySelector('input[type="file"]') as HTMLInputElement;
    const huge = new File(['x'], 'big.md');
    const transfer = new DataTransfer();

    Object.defineProperty(huge, 'size', { value: 6 * 1024 * 1024 });
    transfer.items.add(huge);
    picker.files = transfer.files;
    picker.dispatchEvent(new Event('change', { bubbles: true }));

    await vi.waitFor(() =>
      expect(screen.container.querySelector('.mawy-editor-note')?.textContent).toContain('large')
    );
    expect(sourceOf(screen).value).toBe('Before.');
  });
});

describe('the status bar', () => {
  it('counts lines, words, characters and bytes', async () => {
    const screen = await render(
      <MawyEditor
        defaultValue={'one two\nthree'}
        modes={['plain']}
        status={['lines', 'words', 'characters', 'size']}
      />
    );
    const status = screen.container.querySelector('.mawy-status') as HTMLElement;

    expect(status.textContent).toContain('2 lines');
    expect(status.textContent).toContain('3 words');
    expect(status.textContent).toContain('13 characters');
    expect(status.textContent).toContain('13 B');
  });

  it('counts a language that is written without spaces as its characters', async () => {
    const screen = await render(
      <MawyEditor defaultValue={'漢字漢字 and words'} modes={['plain']} status={['words']} />
    );

    // Four ideographs and two English words, rather than three space-separated
    // tokens or fourteen characters.
    expect(screen.container.querySelector('.mawy-status')?.textContent).toContain('6 words');
  });

  it('counts bytes rather than characters, which are not the same outside ASCII', async () => {
    const screen = await render(
      <MawyEditor defaultValue="한글" modes={['plain']} status={['characters', 'size']} />
    );
    const status = screen.container.querySelector('.mawy-status') as HTMLElement;

    expect(status.textContent).toContain('2 characters');
    expect(status.textContent).toContain('6 B');
  });

  it('follows the caret', async () => {
    const screen = await render(
      <MawyEditor defaultValue={'one\ntwo'} modes={['plain']} status={['position']} />
    );
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(5, 5);

    await expect.element(screen.getByText('Ln 2, Col 2')).toBeInTheDocument();
  });

  it("puts the caret's place at the start and the counts at the end", async () => {
    const screen = await render(
      <MawyEditor defaultValue={'one two'} modes={['plain']} style={WIDE} />
    );
    const status = screen.container.querySelector('.mawy-status') as HTMLElement;
    const cells = [...status.querySelectorAll('.mawy-status-cell')];
    const bar = status.getBoundingClientRect();

    expect(cells[0].textContent).toBe('Ln 1, Col 1');
    expect(cells[0].getBoundingClientRect().left - bar.left).toBeLessThan(16);
    expect(bar.right - cells[cells.length - 1].getBoundingClientRect().right).toBeLessThan(16);
    expect(cells[cells.length - 1].textContent).toBe('7 B');
  });

  /**
   * Every cell beside a count moved when the count gained a digit, and moved
   * back when it lost it, so typing and deleting across `9` and `10` shuffled
   * the bar on every key. A count keeps the width of the widest it has been.
   */
  it('keeps a count as wide as it has been, and a selection from moving the rest', async () => {
    const screen = await render(
      <MawyEditor defaultValue={'123456789'} modes={['plain']} style={WIDE} />
    );
    const status = screen.container.querySelector('.mawy-status') as HTMLElement;
    const words = () =>
      [...status.querySelectorAll('.mawy-status-cell')]
        .find((cell) => cell.textContent?.endsWith('words'))!
        .getBoundingClientRect().left;
    const input = sourceOf(screen);
    const before = words();

    input.focus();
    input.setSelectionRange(9, 9);
    await userEvent.keyboard('0');
    await vi.waitFor(() => expect(status.textContent).toContain('10 characters'));

    const grown = words();

    expect(grown).toBeLessThan(before);

    await userEvent.keyboard('{Backspace}');
    await vi.waitFor(() => expect(status.textContent).toContain('9 characters'));
    expect(words()).toBe(grown);

    // A selection's count comes in at the start of the counts, which are held
    // at the end, so nothing else moves.
    input.setSelectionRange(0, 4);
    input.dispatchEvent(new Event('select', { bubbles: true }));
    await vi.waitFor(() => expect(status.textContent).toContain('4 selected'));
    expect(words()).toBe(grown);
  });

  it('writes a size to the same number of places whether or not it is round', async () => {
    const screen = await render(
      <MawyEditor defaultValue={'a'.repeat(2048)} modes={['plain']} status={['size']} />
    );

    expect(screen.container.querySelector('.mawy-status')?.textContent).toContain('2.0 KB');
  });

  it('is left out when it was turned off', async () => {
    const screen = await render(<MawyEditor defaultValue="a" modes={['plain']} status={false} />);

    expect(screen.container.querySelector('.mawy-status')).toBeNull();
  });
});

/**
 * The document, edited in place.
 *
 * Every assertion here goes through `beforeinput`, because that is the only way
 * anything reaches this surface: the browser is refused and the event is turned
 * into an edit to the Markdown, which is then parsed and drawn again. So what is
 * being checked each time is the *string* that came out, which is the thing the
 * application is given and the thing that has to be right.
 */
describe('the document surface', () => {
  it('fills its pane, and draws no ring around itself while it has the focus', async () => {
    const screen = await render(
      <MawyEditor style={{ height: 344, width: 1200 }} modes={['wysiwyg']} defaultValue="Words." />
    );
    const pane = screen.container.querySelector('.mawy-document') as HTMLElement;

    put(bodyOf(screen), 'Words.', 2);

    expect(bodyOf(screen).getBoundingClientRect().width).toBe(pane.clientWidth);
    expect(getComputedStyle(bodyOf(screen)).outlineStyle).toBe('none');

    await screen.unmount();
  });

  /**
   * The editable element is as tall as what is written in it, and the pane
   * around it fills the editor and scrolls. A press on the part of the pane the
   * document does not reach landed on nothing that takes the focus, and what was
   * typed next went nowhere.
   */
  it('puts the caret at the end for a press below the document', async () => {
    for (const [source, typed] of [
      ['One line', 'One lineX'],
      // Chromium and WebKit put the caret for a press below a table in the box
      // the table scrolls inside, where a keystroke has nowhere to go.
      ['| a | b |\n| --- | --- |\n| c | d |', '| a | b |\n| --- | --- |\n| c | dX |']
    ]) {
      const onChange = vi.fn();
      const screen = await render(
        <MawyEditor
          style={{ height: 344 }}
          modes={['wysiwyg']}
          defaultValue={source}
          onChange={onChange}
        />
      );
      const pane = screen.container.querySelector('.mawy-document') as HTMLElement;

      // The empty part of the pane is the document, so a drag that starts
      // there is the browser's own.
      expect(bodyOf(screen).offsetHeight).toBe(pane.clientHeight);

      await userEvent.click(page.elementLocator(pane), {
        position: { x: 40, y: pane.clientHeight - 12 }
      });
      await userEvent.keyboard('X');

      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(typed));
      await screen.unmount();
    }
  });

  it('puts the caret on the line beside a press in the room either side of it', async () => {
    const onChange = vi.fn();
    // A measure narrower than the editor, so there is room either side.
    const screen = await render(
      <MawyEditor
        style={
          { height: 344, width: 400, '--mawy-doc-edit-measure': '14rem' } as React.CSSProperties
        }
        modes={['wysiwyg']}
        defaultValue={'One line\n\nTwo'}
        onChange={onChange}
      />
    );
    const pane = screen.container.querySelector('.mawy-document') as HTMLElement;
    const line = bodyOf(screen).querySelector('p')!.getBoundingClientRect();
    const y = line.top + line.height / 2 - pane.getBoundingClientRect().top;

    expect(bodyOf(screen).getBoundingClientRect().left - pane.getBoundingClientRect().left).toBe(
      (pane.clientWidth - 224) / 2
    );

    await userEvent.click(page.elementLocator(pane), { position: { x: 8, y } });
    await userEvent.keyboard('X');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('XOne line\n\nTwo'));

    await userEvent.click(page.elementLocator(pane), { position: { x: pane.clientWidth - 8, y } });
    await userEvent.keyboard('Y');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('XOne lineY\n\nTwo'));
  });

  it('keeps the caret a press put down when the focus it gives reveals a link', async () => {
    const onChange = vi.fn();
    const source = '[A link](https://example.com) first';
    const screen = await render(
      <MawyEditor
        style={
          { height: 344, width: 400, '--mawy-doc-edit-measure': '14rem' } as React.CSSProperties
        }
        modes={['wysiwyg']}
        defaultValue={source}
        onChange={onChange}
      />
    );
    const pane = screen.container.querySelector('.mawy-document') as HTMLElement;
    const line = bodyOf(screen).querySelector('p')!.getBoundingClientRect();

    // The editor had its caret at the start, inside the link, until it was told
    // otherwise — and the render the focus caused put the caret back there.
    await userEvent.click(page.elementLocator(pane), {
      position: { x: pane.clientWidth - 8, y: line.bottom - 6 - pane.getBoundingClientRect().top }
    });
    await userEvent.keyboard('X');

    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(`${source}X`));
  });

  it('leaves a read-only document to be selected rather than focused', async () => {
    const screen = await render(
      <MawyEditor style={{ height: 344 }} modes={['wysiwyg']} defaultValue="One line" readOnly />
    );
    const pane = screen.container.querySelector('.mawy-document') as HTMLElement;

    await userEvent.click(page.elementLocator(pane), {
      position: { x: 40, y: pane.clientHeight - 12 }
    });

    expect(document.activeElement).not.toBe(bodyOf(screen));
  });

  it('types into a paragraph and into the middle of a bold run', async () => {
    const onChange = vi.fn();
    const source = 'One two.\n\nA **bold** word.';
    const screen = await render(
      <MawyEditor defaultValue={source} mode="wysiwyg" onChange={onChange} />
    );
    const body = bodyOf(screen);

    put(body, 'One two.', 3);
    type(body, 'insertText', ' and');

    expect(onChange).toHaveBeenLastCalledWith('One and two.\n\nA **bold** word.');

    // The surface reads the document it was last given, so the next edit is
    // made against the one that is now drawn rather than the one that was.
    await vi.waitFor(() => expect(bodyOf(screen).textContent).toContain('One and two.'));

    put(bodyOf(screen), 'bold', 2);
    type(bodyOf(screen), 'insertText', 'LD');

    // Inside the asterisks, which is what the markers being part of the range
    // rather than part of the text is for.
    expect(onChange).toHaveBeenLastCalledWith('One and two.\n\nA **boLDld** word.');
  });

  /**
   * A run of text is found in the document by where the elements before it
   * ended, so a link that is not drawn still leaves an element saying where it
   * was, and a picture drawn as its description is found inside what it was
   * written with.
   */
  it('types beside a link it does not draw, and into a picture drawn as words', async () => {
    const onChange = vi.fn();
    // The words after the link are the link's own words too, which is what
    // makes the element it leaves behind the only way to tell them apart.
    const source = 'See [end.](/end.)end.\n\n![the cat](/cat.png)';
    const screen = await render(
      <MawyEditor
        defaultValue={source}
        mode="wysiwyg"
        links="hide"
        images="text"
        onChange={onChange}
      />
    );

    expect(bodyOf(screen).querySelector('p')?.textContent).toBe('See end.');

    put(bodyOf(screen), 'end.', 1);
    type(bodyOf(screen), 'insertText', 'X');

    expect(onChange).toHaveBeenLastCalledWith('See [end.](/end.)eXnd.\n\n![the cat](/cat.png)');

    await vi.waitFor(() => expect(bodyOf(screen).textContent).toContain('eXnd.'));

    put(bodyOf(screen), 'the cat', 4);
    type(bodyOf(screen), 'insertText', 'Y');

    expect(onChange).toHaveBeenLastCalledWith('See [end.](/end.)eXnd.\n\n![the Ycat](/cat.png)');
  });

  it('keeps a marker on the page until it is the block it looks like', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="One two." mode="wysiwyg" onChange={onChange} />
    );

    put(bodyOf(screen), 'One two.', 8);
    type(bodyOf(screen), 'insertParagraph');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('One two.\n\n'));

    put(bodyOf(screen), '', 0);
    type(bodyOf(screen), 'insertText', '#');

    // `#` on its own is an empty heading to the specification, and drawing one
    // draws nothing at all — so the character somebody just typed used to
    // disappear as they typed it.
    await vi.waitFor(() => {
      expect(bodyOf(screen).querySelector('.mawy-md-source')?.textContent).toBe('#');
    });
    // In the heading it is, so that the line is already as tall as the heading
    // will be. See `revealedIn`.
    expect(bodyOf(screen).querySelector('.mawy-md-source')?.tagName).toBe('H1');

    // And the space that means a heading is one keystroke away rather than an
    // undo away.
    put(bodyOf(screen), '#', 1);
    type(bodyOf(screen), 'insertText', ' a');

    await vi.waitFor(() => {
      expect(bodyOf(screen).querySelector('h1')?.textContent).toBe('a');
    });
    expect(bodyOf(screen).querySelector('.mawy-md-source')).toBeNull();
  });

  it('keeps a bullet, a quote and a number on the page the same way', async () => {
    for (const [marker, drawn] of [
      ['-', 'ul'],
      ['>', 'blockquote'],
      ['1.', 'ol']
    ] as const) {
      const screen = await render(<MawyEditor defaultValue={marker} mode="wysiwyg" />);

      // Nothing is revealed until the caret is in it: with the focus elsewhere
      // this surface draws what the viewer draws.
      expect(bodyOf(screen).querySelector('.mawy-md-source')).toBeNull();

      put(bodyOf(screen), '', 0);

      await vi.waitFor(() => {
        expect(bodyOf(screen).querySelector('.mawy-md-source')?.textContent).toBe(marker);
      });
      // The list is written out rather than the item inside it, or the bullet
      // would still be drawn beside the `-` that is a drawing of it.
      expect(bodyOf(screen).querySelector(drawn)).toBeNull();

      // And in the paragraph's own type, as the characters somebody is typing
      // past, rather than in a grey box of source.
      const written = getComputedStyle(bodyOf(screen).querySelector('.mawy-md-source')!);

      expect(written.backgroundColor).toBe('rgba(0, 0, 0, 0)');
      expect(written.fontFamily).toBe(getComputedStyle(bodyOf(screen)).fontFamily);
      expect(written.fontSize).toBe(getComputedStyle(bodyOf(screen)).fontSize);

      await screen.unmount();
    }
  });

  it('keeps a link drawn with the caret in it, and edits its address and words from its bar', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue="See [the **docs**](/guide) for more."
        mode="wysiwyg"
        onChange={onChange}
        style={{ height: 400 }}
      />
    );

    put(bodyOf(screen), 'docs', 2);

    // Still a link, with a bar under it holding what the link is written with.
    await vi.waitFor(() =>
      expect(page.getByRole('textbox', { name: 'Link address' }).element()).toHaveValue('/guide')
    );
    expect(bodyOf(screen).querySelector('a')?.textContent).toBe('the docs');
    expect(bodyOf(screen).querySelector('.mawy-md-source')).toBeNull();
    expect(page.getByRole('textbox', { name: 'Link text' }).element()).toHaveValue('the docs');

    // One field a row, each named on the page by the label in front of it,
    // which is the name a screen reader is given as well.
    const address = page.getByRole('textbox', { name: 'Link address' }).element();
    const words = page.getByRole('textbox', { name: 'Link text' }).element();
    const labels = [...screen.container.querySelectorAll('.mawy-block-label')].map(
      (each) => each.textContent
    );

    expect(labels).toEqual(['Link address', 'Link text']);
    expect(words.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      address.getBoundingClientRect().bottom
    );

    // The address changed and written with `Enter`, the words and their bold
    // left as they were, and the focus back on the document.
    await userEvent.fill(page.getByRole('textbox', { name: 'Link address' }), '/guide/2');
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('See [the **docs**](/guide/2) for more.')
    );
    await vi.waitFor(() => expect(document.activeElement).toBe(bodyOf(screen)));

    await userEvent.click(page.getByRole('button', { name: 'Remove the link and keep the words' }));
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('See the **docs** for more.'));
  });

  it('types beside a link rather than into its words, at either edge', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue="Read [the office](https://example.org) now."
        mode="wysiwyg"
        onChange={onChange}
      />
    );

    // At the end of the words, where a space used to be swallowed: Markdown
    // keeps none of the whitespace at either end of a link's words.
    put(bodyOf(screen), 'the office', 10);
    await userEvent.keyboard('!');
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('Read [the office](https://example.org)! now.')
    );

    await screen.unmount();

    const other = await render(
      <MawyEditor
        defaultValue="[the office](https://example.org) matters"
        mode="wysiwyg"
        onChange={onChange}
      />
    );

    // At the start, which is otherwise the one place in the paragraph nothing
    // can be typed at all.
    put(bodyOf(other), 'the office', 0);
    await userEvent.keyboard('Read ');
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('Read [the office](https://example.org) matters')
    );

    // Among the words, which is still the words.
    put(bodyOf(other), 'the office', 4);
    await userEvent.keyboard('X');
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('Read [the Xoffice](https://example.org) matters')
    );
  });

  it('refuses a second space on the drawn document, and says which', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="Words" mode="wysiwyg" onChange={onChange} />
    );

    put(bodyOf(screen), 'Words', 5);
    await userEvent.keyboard('   more');

    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('Words more'));
    expect(screen.container.querySelector('.mawy-notice')?.textContent).toBe(
      'Only one space in a row.'
    );
  });

  it('takes the bar away once the caret has left the link', async () => {
    const screen = await render(
      <MawyEditor defaultValue="See [the docs](/guide) for more." mode="wysiwyg" />
    );

    put(bodyOf(screen), 'the docs', 3);
    await vi.waitFor(() =>
      expect(screen.container.querySelector('.mawy-block-tools')).not.toBeNull()
    );

    put(bodyOf(screen), 'See ', 1);
    await vi.waitFor(() => expect(screen.container.querySelector('.mawy-block-tools')).toBeNull());
  });

  it('selects a picture pressed, and changes or deletes it from its bar', async () => {
    const onChange = vi.fn();
    const picture =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    const source = `Before ![a hill](${picture}) after.`;
    const screen = await render(
      <MawyEditor
        defaultValue={source}
        mode="wysiwyg"
        onChange={onChange}
        style={{ height: 400 }}
      />
    );

    // A press on the picture itself, which is a pixel square: a pointer aimed
    // at its middle lands on the paragraph around it in Firefox and WebKit.
    bodyOf(screen).focus();
    bodyOf(screen)
      .querySelector('img')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

    // The picture stays a picture: its address is in the bar, not written out
    // in its place.
    await vi.waitFor(() =>
      expect(page.getByRole('textbox', { name: 'Image description' }).element()).toHaveValue(
        'a hill'
      )
    );
    expect(bodyOf(screen).querySelector('img')).not.toBeNull();
    expect(bodyOf(screen).querySelector('.mawy-md-source')).toBeNull();
    // Selected, and said to be, so the stylesheet draws it without the tint a
    // selected picture is washed over with: the bar is what says it is chosen.
    expect(bodyOf(screen)).toHaveAttribute('data-mawy-picture-selected');
    expect(page.getByText('Image address').element()).toBeVisible();

    await userEvent.fill(page.getByRole('textbox', { name: 'Image description' }), 'a big hill');
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith(source.replace('a hill', 'a big hill'))
    );

    await userEvent.click(page.getByRole('button', { name: 'Delete the image' }));
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('Before  after.'));
  });

  /**
   * An application whose addresses are a storage path or a signed URL keeps
   * them off the bar. What is left is still the whole of what the bar does to a
   * picture that is there, and a new one is still asked where it is.
   */
  it("keeps a picture's address off its bar when told to, and asks a new one for it", async () => {
    const onChange = vi.fn();
    const picture =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    const screen = await render(
      <div style={WIDE}>
        <MawyEditor
          defaultValue={`Before ![a hill](${picture}) after.`}
          mode="wysiwyg"
          imageAddress={false}
          onChange={onChange}
          style={{ height: 400 }}
        />
      </div>
    );

    bodyOf(screen).focus();
    bodyOf(screen)
      .querySelector('img')!
      .dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));

    const description = page.getByRole('textbox', { name: 'Image description' });

    await vi.waitFor(() => expect(description.element()).toHaveValue('a hill'));
    expect(screen.container.querySelector('.mawy-block-tools')?.textContent).not.toContain(
      'Image address'
    );
    expect(screen.container.querySelector('.mawy-block-tools input[type="url"]')).toBeNull();

    // The toolbar's image button, in a picture, is the way into its bar; with
    // no address to go to, it goes to the description.
    await screen.getByRole('button', { name: 'Image' }).click();
    await vi.waitFor(() => expect(document.activeElement).toBe(description.element()));

    await userEvent.click(page.getByRole('button', { name: 'Delete the image' }));
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('Before  after.'));

    await vi.waitFor(() => expect(document.activeElement).toBe(bodyOf(screen)));
    await screen.getByRole('button', { name: 'Image' }).click();
    await vi.waitFor(() =>
      expect(page.getByRole('textbox', { name: 'Image address' }).element()).toHaveValue('https://')
    );
  });

  it('marks the words a new link is going on while its bar has the focus', async () => {
    const screen = await render(
      <div style={WIDE}>
        <MawyEditor defaultValue="Words here." mode="wysiwyg" />
      </div>
    );
    const marked = () =>
      typeof CSS !== 'undefined' && 'highlights' in CSS
        ? [...((CSS.highlights.get('mawy-pending') as Highlight | undefined) ?? [])].map((range) =>
            (range as Range).toString()
          )
        : ['Words'];

    put(bodyOf(screen), 'Words here.', 0, 5);
    await screen.getByRole('button', { name: 'Link' }).click();

    // The page's selection went with the focus to the address, and the words
    // stay marked. See `paintPending`.
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(
        page.getByRole('textbox', { name: 'Link address' }).element()
      )
    );
    expect(marked()).toEqual(['Words']);

    await userEvent.keyboard('{Escape}');
    await vi.waitFor(() => expect(marked()).toEqual([]));
  });

  it('asks for a new link from a bar, and writes it once it has an address', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <div style={WIDE}>
        <MawyEditor defaultValue="Words here." mode="wysiwyg" onChange={onChange} />
      </div>
    );

    put(bodyOf(screen), 'Words here.', 0, 5);
    await screen.getByRole('button', { name: 'Link' }).click();

    // Nothing written yet, and the address asked for, starting `https://`.
    const address = page.getByRole('textbox', { name: 'Link address' });

    await vi.waitFor(() => expect(document.activeElement).toBe(address.element()));
    expect(address.element()).toHaveValue('https://');
    expect(page.getByRole('textbox', { name: 'Link text' }).element()).toHaveValue('Words');
    expect(onChange).not.toHaveBeenCalled();

    await userEvent.keyboard('example.org{Enter}');
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('[Words](https://example.org) here.')
    );
    // The focus goes back to the document a frame after the edit, at the end
    // of the link's words; a caret put anywhere before then is put back there.
    // The focus arrives inside that frame and the caret at the end of it, so
    // the frame is what is waited for — waiting for the focus alone left the
    // line below moving a caret the editor had not finished putting down.
    await vi.waitFor(() => expect(document.activeElement).toBe(bodyOf(screen)));
    await new Promise((ran) => requestAnimationFrame(() => ran(null)));

    // And `Escape` gives a new one up with nothing written. Off the link first,
    // or the button is asking for that link's address.
    put(bodyOf(screen), ' here.', 6);
    await vi.waitFor(() => expect(screen.container.querySelector('.mawy-block-tools')).toBeNull());
    await screen.getByRole('button', { name: 'Link' }).click();
    await vi.waitFor(() => expect(document.activeElement).toBe(address.element()));
    await userEvent.keyboard('{Escape}');
    await vi.waitFor(() => expect(screen.container.querySelector('.mawy-block-tools')).toBeNull());
    expect(onChange).toHaveBeenCalledTimes(1);

    // With the caret back where it was, rather than at the start of the document.
    await vi.waitFor(() => expect(document.activeElement).toBe(bodyOf(screen)));
    await userEvent.keyboard('!');
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('[Words](https://example.org) here.!')
    );
  });

  it('writes raw HTML out when the caret is inside it, and edits it there', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue={'Before.\n\n<div>drawn</div>\n\nAfter.'}
        mode="wysiwyg"
        html="raw"
        onChange={onChange}
      />
    );

    // Drawn as the markup it is, until something is in it.
    expect(bodyOf(screen).querySelector('.mawy-md-html')).not.toBeNull();

    // The caret goes into the paragraph before it and then to the end of it,
    // which is inside the block's own range.
    put(bodyOf(screen), 'Before.', 7);
    await vi.waitFor(() => expect(bodyOf(screen).querySelector('.mawy-md-html')).not.toBeNull());

    put(bodyOf(screen), 'drawn', 5);

    await vi.waitFor(() => {
      expect(bodyOf(screen).querySelector('.mawy-md-source')?.textContent).toBe('<div>drawn</div>');
    });
    expect(bodyOf(screen).querySelector('.mawy-md-html')).toBeNull();

    put(bodyOf(screen), '<div>drawn</div>', 10);
    type(bodyOf(screen), 'insertText', ' more');

    expect(onChange).toHaveBeenLastCalledWith('Before.\n\n<div>drawn more</div>\n\nAfter.');
  });

  it('draws it as markup again once the caret has left', async () => {
    const screen = await render(
      <MawyEditor defaultValue={'Before.\n\n<div>drawn</div>'} mode="wysiwyg" html="raw" />
    );

    put(bodyOf(screen), 'drawn', 5);
    await vi.waitFor(() => expect(bodyOf(screen).querySelector('.mawy-md-source')).not.toBeNull());

    put(bodyOf(screen), 'Before.', 1);
    await vi.waitFor(() => expect(bodyOf(screen).querySelector('.mawy-md-source')).toBeNull());

    expect(bodyOf(screen).querySelector('.mawy-md-html')).not.toBeNull();
  });

  it('replaces what was selected', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="One two three." mode="wysiwyg" onChange={onChange} />
    );
    const body = bodyOf(screen);

    put(body, 'One two three.', 4, 7);
    type(body, 'insertText', 'six');

    expect(onChange).toHaveBeenLastCalledWith('One six three.');
  });

  it('deletes one drawn character, not one written one', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="A **bold** word." mode="wysiwyg" onChange={onChange} />
    );
    const body = bodyOf(screen);

    // The caret after `bold`, where the next character written is an asterisk
    // and the next character drawn is the `d`.
    put(body, 'bold', 4);
    type(body, 'deleteContentBackward');

    expect(onChange).toHaveBeenLastCalledWith('A **bol** word.');
  });

  it('joins a paragraph to the one above it when backspace starts it', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={'First.\n\n## Second'} mode="wysiwyg" onChange={onChange} />
    );
    const body = bodyOf(screen);

    put(body, 'Second', 0);
    type(body, 'deleteContentBackward');

    // The blank line and the heading's own hashes both go, which is what joining
    // two blocks means when one of them was a heading.
    expect(onChange).toHaveBeenLastCalledWith('First.Second');
  });

  /**
   * A cut is a copy the browser has already made, and a deletion it asks for.
   * Refused like an input type nothing here names, it was only ever the copy.
   */
  it('takes the selection out on a cut', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="One two three." mode="wysiwyg" onChange={onChange} />
    );
    const body = bodyOf(screen);

    put(body, 'One two three.', 4, 8);
    type(body, 'deleteByCut');

    expect(onChange).toHaveBeenLastCalledWith('One three.');
  });

  /**
   * The range the browser says it meant, carried on the event.
   *
   * Which characters a word is, and where a soft line ends, are the platform's
   * answers rather than this library's — `Alt`+`Backspace` means one thing on a
   * Mac and `Ctrl`+`Backspace` another elsewhere, and both mean something
   * different again inside a wrapped paragraph. So what is asserted here is the
   * half that is ours: a range the browser hands over is read back into the
   * document and taken out of it. A constructed `InputEvent` carries no target
   * ranges, so one is put on it.
   */
  const deleteTargeting = (
    root: HTMLElement,
    inputType: string,
    node: Node,
    from: number,
    to: number
  ) => {
    const event = new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true });
    const target = new StaticRange({
      startContainer: node,
      startOffset: from,
      endContainer: node,
      endOffset: to
    });

    Object.defineProperty(event, 'getTargetRanges', { value: () => [target] });
    root.dispatchEvent(event);
  };

  /**
   * A run dragged from one place in the document to another.
   *
   * Two events, in the order a browser fires them and both measured against
   * the document as it stands: the taking out, carrying the run it took as its
   * target range, and then the putting in at wherever the caret has landed.
   * Answered one at a time the second would win, and the run would be copied.
   */
  /**
   * A `beforeinput` carrying what was dropped.
   *
   * WebKit's `InputEvent` constructor takes the `dataTransfer` it is handed and
   * throws it away — the event arrives with the right `inputType` and a null
   * `dataTransfer` — so it is put back afterwards, the way `getTargetRanges` is
   * below. A real drop in that browser carries one; what is being worked around
   * is the constructor, not the editor.
   */
  const dropOf = (text: string): InputEvent => {
    const transfer = new DataTransfer();

    transfer.setData('text/plain', text);

    const event = new InputEvent('beforeinput', {
      inputType: 'insertFromDrop',
      bubbles: true,
      cancelable: true,
      dataTransfer: transfer
    });

    if (!event.dataTransfer) {
      Object.defineProperty(event, 'dataTransfer', { value: transfer });
    }

    return event;
  };

  const dragWithin = (
    root: HTMLElement,
    taken: { node: Node; from: number; to: number },
    dropped: string
  ) => {
    const out = new InputEvent('beforeinput', {
      inputType: 'deleteByDrag',
      bubbles: true,
      cancelable: true
    });

    Object.defineProperty(out, 'getTargetRanges', {
      value: () => [
        new StaticRange({
          startContainer: taken.node,
          startOffset: taken.from,
          endContainer: taken.node,
          endOffset: taken.to
        })
      ]
    });

    root.dispatchEvent(out);
    root.dispatchEvent(dropOf(dropped));
  };

  it('moves a run dragged from one place in the document to another', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="One two three." mode="wysiwyg" onChange={onChange} />
    );
    const body = bodyOf(screen);
    const run = runSaying(body, 'One two three.');

    // The caret at the end, which is where the drop landed.
    put(body, 'One two three.', 14);
    dragWithin(body, { node: run, from: 4, to: 7 }, 'two');

    expect(onChange).toHaveBeenLastCalledWith('One  three.two');
  });

  it('only puts in what came from somewhere else', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="One two three." mode="wysiwyg" onChange={onChange} />
    );
    const body = bodyOf(screen);

    put(body, 'One two three.', 14);
    body.dispatchEvent(dropOf('four'));

    expect(onChange).toHaveBeenLastCalledWith('One two three.four');
  });

  it('forgets a run whose drag ended without a drop in here', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="One two three." mode="wysiwyg" onChange={onChange} />
    );
    const body = bodyOf(screen);
    const run = runSaying(body, 'One two three.');
    const out = new InputEvent('beforeinput', {
      inputType: 'deleteByDrag',
      bubbles: true,
      cancelable: true
    });

    Object.defineProperty(out, 'getTargetRanges', {
      value: () => [
        new StaticRange({
          startContainer: run,
          startOffset: 4,
          endContainer: run,
          endOffset: 7
        })
      ]
    });

    put(body, 'One two three.', 14);
    body.dispatchEvent(out);
    body.dispatchEvent(new DragEvent('dragend', { bubbles: true }));

    // A drop from another application, later. What was written down for the
    // drag that went elsewhere must not take a bite out of this.
    body.dispatchEvent(dropOf('four'));

    expect(onChange).toHaveBeenLastCalledWith('One two three.four');
  });

  const runSaying = (root: HTMLElement, saying: string): Text => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);

    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if ((node as Text).data === saying) {
        return node as Text;
      }
    }

    throw new Error(`no run saying ${JSON.stringify(saying)}`);
  };

  // `deleteEntireSoftLine` is answered for in `editing.ts` and is not on this
  // list: Chromium's `InputEvent` constructor does not know the name and hands
  // back an event whose `inputType` is the empty string, so a test for it would
  // be a test of the constructor.
  for (const inputType of [
    'deleteWordBackward',
    'deleteWordForward',
    'deleteSoftLineBackward',
    'deleteHardLineForward'
  ]) {
    it(`takes out the run ${inputType} says it meant`, async () => {
      const onChange = vi.fn();
      const screen = await render(
        <MawyEditor defaultValue="One two three." mode="wysiwyg" onChange={onChange} />
      );
      const body = bodyOf(screen);

      put(body, 'One two three.', 7);
      deleteTargeting(body, inputType, runSaying(body, 'One two three.'), 4, 7);

      expect(onChange).toHaveBeenLastCalledWith('One  three.');
    });
  }

  it('takes the markers of formatting whose words it takes all of, and no more', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="A **bold** word." mode="wysiwyg" onChange={onChange} />
    );
    const body = bodyOf(screen);

    // The drawn run says `bold` and the document says `**bold**`. Taking the
    // four drawn characters and leaving the four written ones drew `****` as
    // itself — the same answer a selection over them gets, which is that a
    // bold word deleted whole goes whole.
    put(body, 'bold', 4);
    deleteTargeting(body, 'deleteWordBackward', runSaying(body, 'bold'), 0, 4);

    expect(onChange).toHaveBeenLastCalledWith('A  word.');

    // Part of a bold word is part of it, and what is left stays bold.
    const partly = vi.fn();
    const again = await render(
      <MawyEditor defaultValue="A **bold** word." mode="wysiwyg" onChange={partly} />
    );

    put(bodyOf(again), 'bold', 0, 2);
    type(bodyOf(again), 'deleteContentBackward');

    expect(partly).toHaveBeenLastCalledWith('A **ld** word.');
  });

  it('deletes everything a selection of the whole document holds', async () => {
    for (const source of [
      '# **Title** here\n\n- a _b_\n- c\n\nend `x`',
      'Words[^1] here.\n\n[^1]: A note.'
    ]) {
      const onChange = vi.fn();
      const screen = await render(
        <MawyEditor defaultValue={source} mode="wysiwyg" onChange={onChange} />
      );

      put(bodyOf(screen), source.startsWith('#') ? ' here' : 'Words', 1);
      // The end of it is wherever the browser likes: on the document itself, or
      // in the last note's way back, which is in no block at all.
      await userEvent.keyboard('{ControlOrMeta>}a{/ControlOrMeta}{Backspace}');

      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(''));
      await screen.unmount();
    }
  });

  it('changes nothing when the browser offers no range to go on', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="One two three." mode="wysiwyg" onChange={onChange} />
    );
    const body = bodyOf(screen);

    put(body, 'One two three.', 7);
    type(body, 'deleteWordBackward');

    // A deletion that does not happen rather than one that guesses at what a
    // word is on the keyboard in front of the reader.
    expect(onChange).not.toHaveBeenCalled();
  });

  it('leaves the document alone on a cut with nothing selected', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="One two three." mode="wysiwyg" onChange={onChange} />
    );
    const body = bodyOf(screen);

    put(body, 'One two three.', 4);
    type(body, 'deleteByCut');

    expect(onChange).not.toHaveBeenCalled();
  });

  it('deletes forward, and across a block boundary', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={'One.\n\nTwo.'} mode="wysiwyg" onChange={onChange} />
    );
    const body = bodyOf(screen);

    put(body, 'One.', 4);
    type(body, 'deleteContentForward');

    expect(onChange).toHaveBeenLastCalledWith('One.Two.');
  });

  it('splits a paragraph in two', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="One two." mode="wysiwyg" onChange={onChange} />
    );
    const body = bodyOf(screen);

    put(body, 'One two.', 4);
    type(body, 'insertParagraph');

    // Without the space in front of the break, which no line draws.
    expect(onChange).toHaveBeenLastCalledWith('One\n\ntwo.');
  });

  it('draws the paragraph Enter made, keeps it once the caret has gone, and refuses a second', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <div>
        <MawyEditor defaultValue="Hello" mode="wysiwyg" onChange={onChange} />
        <button type="button">Outside</button>
      </div>
    );
    const body = bodyOf(screen);
    const drawn = () => [...body.children].map((block) => block.textContent);

    put(body, 'Hello', 5);
    await userEvent.keyboard('{Enter}');

    // One press, one paragraph, and the source says the same: a blank line
    // under the words to type on.
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('Hello\n\n'));
    expect(drawn()).toEqual(['Hello', '']);

    // A second writes nothing and says why. See `crowdedBy`.
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() =>
      expect(screen.container.querySelector('.mawy-notice')?.textContent).toBe(
        'Only one blank line in a row.'
      )
    );
    expect(onChange).toHaveBeenLastCalledWith('Hello\n\n');
    expect(drawn()).toEqual(['Hello', '']);

    (screen.container.querySelector('button:not([data-mawy-toolbar-item])') as HTMLElement).focus();
    await new Promise((done) => setTimeout(done, 30));

    expect(drawn()).toEqual(['Hello', '']);

    body.focus();
    await userEvent.keyboard('x');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('Hello\n\nx'));
    expect(drawn()).toEqual(['Hello', 'x']);
  });

  it('steps down into an empty paragraph and out of it on Enter, rather than writing another', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={'One\n\n\n\nTwo'} mode="wysiwyg" onChange={onChange} />
    );
    const body = bodyOf(screen);
    const drawn = () => [...body.children].map((block) => block.textContent);

    expect(drawn()).toEqual(['One', '', 'Two']);

    // At the end of a paragraph with an empty one under it, into that one. The
    // next letter is typed there, and nothing was written for the press.
    put(body, 'One', 3);
    await userEvent.keyboard('{Enter}x');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('One\n\nx\n\nTwo'));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(screen.container.querySelector('.mawy-notice')).toBeNull();

    await userEvent.keyboard('{Backspace}');
    await vi.waitFor(() => expect(drawn()).toEqual(['One', '', 'Two']));

    // In the empty paragraph, down to the start of the block under it.
    put(body, '', 0);
    await userEvent.keyboard('{Enter}y');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('One\n\n\n\nyTwo'));
    expect(screen.container.querySelector('.mawy-notice')).toBeNull();
  });

  it('draws a formatting button pressed over words selected inside its run', async () => {
    const screen = await render(
      <MawyEditor defaultValue="A **bold word** here" mode="wysiwyg" style={WIDE} />
    );

    // Selected in the middle, where the characters beside the selection are
    // letters rather than markers. See `formattedRun`.
    put(bodyOf(screen), 'bold word', 1, 4);
    await vi.waitFor(() =>
      expect(screen.getByRole('button', { name: 'Bold' }).element()).toHaveAttribute(
        'aria-pressed',
        'true'
      )
    );
  });

  it('formats words selected with a space either side, and italic inside a word', async () => {
    for (const [name, selected, written] of [
      ['Bold', [3, 8], 'foo **bar** baz'],
      ['Italic', [4, 7], 'foo _bar_ baz'],
      ['Strikethrough', [3, 7], 'foo ~~bar~~ baz']
    ] as const) {
      const onChange = vi.fn();
      const screen = await render(
        <MawyEditor defaultValue="foo bar baz" mode="wysiwyg" onChange={onChange} style={WIDE} />
      );

      // A space selected with the word, as a double-click on Windows does.
      put(bodyOf(screen), 'foo bar baz', selected[0], selected[1]);
      // From this editor's own toolbar: each of the three is on the page.
      await userEvent.click(
        screen.container.querySelector(`button[aria-label="${name}"]`) as HTMLElement
      );
      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(written));
      expect(bodyOf(screen).textContent).toBe('foo bar baz');
    }
  });

  it('takes the code span off on the source when its button is pressed inside it', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue="Say `code` here"
        modes={['plain']}
        onChange={onChange}
        style={WIDE}
      />
    );
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(7, 7);
    await vi.waitFor(() =>
      expect(screen.getByRole('button', { name: 'Code', exact: true }).element()).toHaveAttribute(
        'aria-pressed',
        'true'
      )
    );

    // A pair of backticks written at the caret was a second span in the middle
    // of the first.
    await userEvent.click(screen.getByRole('button', { name: 'Code', exact: true }));
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('Say code here'));
  });

  it('takes inline code off the word the caret is in when its button is pressed', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="Say `code` here" mode="wysiwyg" onChange={onChange} style={WIDE} />
    );
    const button = () => screen.getByRole('button', { name: 'Code', exact: true }).element();

    put(bodyOf(screen), 'code', 2);
    await vi.waitFor(() => expect(button()).toHaveAttribute('aria-pressed', 'true'));

    // Among its words, the run comes off whole, rather than being held off for
    // words not typed yet while the word stays in code. See `unwrappedAt`.
    await userEvent.click(button());
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('Say code here'));
    expect(bodyOf(screen).querySelector('code')).toBeNull();
    expect(button()).toHaveAttribute('aria-pressed', 'false');
  });

  it('sets a list item taken out of the middle of a list apart, as a paragraph', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue={'- one\n- two\n- three'}
        mode="wysiwyg"
        onChange={onChange}
        style={WIDE}
      />
    );

    put(bodyOf(screen), 'two', 1);
    await userEvent.click(screen.getByRole('button', { name: 'Bulleted list' }));

    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('- one\n\ntwo\n\n- three'));
    expect([...bodyOf(screen).children].map((block) => block.tagName)).toEqual(['UL', 'P', 'UL']);
  });

  it('selects all of a block written as its marker, and deletes it', async () => {
    for (const marker of ['# ', '- ', '> ']) {
      const onChange = vi.fn();
      const screen = await render(
        <MawyEditor defaultValue={`Words\n\n${marker}`} mode="wysiwyg" onChange={onChange} />
      );

      put(bodyOf(screen), '', 0);
      await vi.waitFor(() =>
        expect(bodyOf(screen).querySelector('.mawy-md-source')?.textContent).toBe(marker)
      );

      // A selection that changed what is drawn written out is put back whole,
      // and not collapsed to its start. See `drawnReveal`.
      await userEvent.keyboard('{ControlOrMeta>}a{/ControlOrMeta}{Backspace}');
      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(''));
    }
  });

  it('writes Shift+Enter pressed again as a backslash, and keeps the caret going down', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="Text" mode="wysiwyg" onChange={onChange} />
    );
    const body = bodyOf(screen);

    put(body, 'Text', 4);
    await userEvent.keyboard(
      '{Shift>}{Enter}{/Shift}{Shift>}{Enter}{/Shift}{Shift>}{Enter}{/Shift}'
    );

    // Two spaces on a line of their own would be a blank line, which ends the
    // paragraph; a backslash is a break that can stand there. See `hardBreak`.
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('Text  \n\\\n\\\n'));
    // Drawn as empty lines while the caret is under them, not as a backslash.
    expect(body.textContent).toBe('Text');
    expect(body.querySelectorAll('p')).toHaveLength(1);

    await userEvent.keyboard('x');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('Text  \n\\\n\\\nx'));

    await userEvent.keyboard('{Backspace}{Backspace}{Backspace}');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('Text  \n'));
  });

  it('steps over a space on the drawn document before refusing the next', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="One two" mode="wysiwyg" onChange={onChange} />
    );

    put(bodyOf(screen), 'One two', 3);
    await userEvent.keyboard(' ');
    await new Promise((done) => setTimeout(done, 30));

    expect(onChange).not.toHaveBeenCalled();
    expect(screen.container.querySelector('.mawy-notice')).toBeNull();

    await userEvent.keyboard(' x');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('One xtwo'));
    expect(screen.container.querySelector('.mawy-notice')?.textContent).toBe(
      'Only one space in a row.'
    );
  });

  it('draws an empty heading and an empty quotation as tall with the caret in them', async () => {
    for (const marker of ['# ', '## ', '> ']) {
      const screen = await render(
        <MawyEditor defaultValue={`One\n\n${marker}\n\nThree`} mode="wysiwyg" />
      );
      const body = bodyOf(screen);
      const below = () =>
        [...body.querySelectorAll('p')]
          .find((each) => each.textContent === 'Three')!
          .getBoundingClientRect().top;

      put(body, 'One', 1);
      await new Promise((done) => setTimeout(done, 30));

      const away = below();

      // The block written out as its marker, the way it is with the caret in
      // it, and nothing under it moved to make room. See `revealedIn`.
      put(body, '', 0);
      await vi.waitFor(() =>
        expect(body.querySelector('.mawy-md-source')?.textContent).toBe(marker)
      );
      expect(Math.abs(below() - away)).toBeLessThan(0.5);
    }
  });

  it('takes an empty paragraph out with Backspace and Delete, one at a time', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={'One\n\n\n\n\n\nTwo'} mode="wysiwyg" onChange={onChange} />
    );
    const body = bodyOf(screen);
    const drawn = () => [...body.children].map((block) => block.textContent);

    expect(drawn()).toEqual(['One', '', '', 'Two']);

    // At the start of a block, the empty paragraph above it goes and the block
    // stays where it was rather than joining the words at the top.
    put(body, 'Two', 0);
    await userEvent.keyboard('{Backspace}');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('One\n\n\n\nTwo'));
    expect(drawn()).toEqual(['One', '', 'Two']);

    put(body, 'One', 3);
    await userEvent.keyboard('{Delete}');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('One\n\nTwo'));
    expect(drawn()).toEqual(['One', 'Two']);

    put(body, 'One', 3);
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('One\n\n\n\nTwo'));
    expect(drawn()).toEqual(['One', '', 'Two']);

    await userEvent.keyboard('{Backspace}');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('One\n\nTwo'));
    expect(drawn()).toEqual(['One', 'Two']);
  });

  it('makes a list item an item of the one above it with Tab, and brings it back', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <div>
        <MawyEditor defaultValue={'1. one\n2. two'} mode="wysiwyg" onChange={onChange} />
        <button type="button">Outside</button>
      </div>
    );
    const body = bodyOf(screen);

    put(body, 'two', 3);
    // `selectionchange` is how the editor hears where the caret went, and it
    // arrives on a task of its own; a key pressed before it acts on the caret
    // the editor had.
    await new Promise((done) => setTimeout(done, 30));
    await userEvent.keyboard('{Tab}');

    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('1. one\n   1. two'));
    expect(body.querySelectorAll('ol ol li')).toHaveLength(1);
    expect(document.activeElement).toBe(body);

    await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('1. one\n2. two'));

    // Typing carries on where the caret was.
    await userEvent.keyboard('!');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('1. one\n2. two!'));

    // Outside a list `Tab` is still the way on through the page.
    await screen.unmount();

    const paragraph = await render(
      <div>
        <MawyEditor defaultValue="Words." mode="wysiwyg" />
        <button type="button">Outside</button>
      </div>
    );

    put(bodyOf(paragraph), 'Words.', 2);
    await userEvent.keyboard('{Tab}');

    expect(document.activeElement).not.toBe(bodyOf(paragraph));
  });

  it('holds an empty item a level in until its first words, rather than writing what reads as something else', async () => {
    // `- one` over `  - ` is `one` underlined, a heading, and `1. one` over
    // `   1. ` is `one 1.`. An item with nothing in it cannot begin a list inside
    // the item above, so it waits for its first letter to be written there.
    for (const [source, typed, written] of [
      ['- one\n- ', 'x', '- one\n  - x'],
      ['1. one\n2. ', 'x', '1. one\n   1. x']
    ] as const) {
      const onChange = vi.fn();
      const screen = await render(
        <MawyEditor defaultValue={source} mode="wysiwyg" onChange={onChange} />
      );
      const body = bodyOf(screen);

      put(body, '', 0);
      await new Promise((done) => setTimeout(done, 30));
      await userEvent.keyboard('{Tab}');

      // Drawn a level in, with nothing written and nothing drawn as a heading.
      await vi.waitFor(() => expect(body.querySelectorAll('li li')).toHaveLength(1));
      expect(onChange).not.toHaveBeenCalled();
      expect(body.querySelector('h2')).toBeNull();
      expect(body.querySelector('li')?.firstChild?.textContent).toBe('one');

      // And back out with `Shift`+`Tab`, and in again.
      await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
      await vi.waitFor(() => expect(body.querySelectorAll('li li')).toHaveLength(0));
      await userEvent.keyboard('{Tab}');
      await vi.waitFor(() => expect(body.querySelectorAll('li li')).toHaveLength(1));

      await userEvent.keyboard(typed);
      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(written));
      expect(body.querySelectorAll('li li')).toHaveLength(1);
      await screen.unmount();
    }

    // Composed into, the same way.
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={'- one\n- '} mode="wysiwyg" onChange={onChange} />
    );
    const body = bodyOf(screen);

    put(body, '', 0);
    await new Promise((done) => setTimeout(done, 30));
    await userEvent.keyboard('{Tab}');
    await vi.waitFor(() => expect(body.querySelectorAll('li li')).toHaveLength(1));

    const item = body.querySelector('li li') as HTMLElement;
    const selection = document.getSelection() as Selection;

    selection.collapse(item, 0);
    body.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    item.textContent = '가';
    selection.collapse(item.firstChild, 1);
    body.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '가' }));

    expect(onChange).toHaveBeenLastCalledWith('- one\n  - 가');
  });

  it('writes an empty item into a list already inside the item above straight away', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={'- one\n  - two\n- '} mode="wysiwyg" onChange={onChange} />
    );

    put(bodyOf(screen), '', 0);
    await new Promise((done) => setTimeout(done, 30));
    await userEvent.keyboard('{Tab}');

    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('- one\n  - two\n  - '));
  });

  it('steps an empty item out a level at a time with Enter, and gives it up at the outermost', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue={'1. one\n   - two\n     - three'}
        mode="wysiwyg"
        onChange={onChange}
      />
    );
    const body = bodyOf(screen);

    put(body, 'three', 5);
    await new Promise((done) => setTimeout(done, 30));
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('1. one\n   - two\n     - three\n     - ')
    );

    // Out to the list the item was inside, and out beside the numbered item,
    // keeping the marker it has as `Shift`+`Tab` does; then out of the list
    // altogether.
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('1. one\n   - two\n     - three\n   - ')
    );
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('1. one\n   - two\n     - three\n- ')
    );
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(body.querySelectorAll('ol > li')).toHaveLength(1));
    expect(onChange.mock.lastCall![0]).toMatch(/^1\. one\n {3}- two\n {5}- three\n\n/);

    // An item held a level in steps back out the same way, with nothing written.
    await screen.unmount();

    const held = vi.fn();
    const holding = await render(
      <MawyEditor defaultValue={'- one\n- '} mode="wysiwyg" onChange={held} />
    );

    put(bodyOf(holding), '', 0);
    await new Promise((done) => setTimeout(done, 30));
    await userEvent.keyboard('{Tab}');
    await vi.waitFor(() => expect(bodyOf(holding).querySelectorAll('li li')).toHaveLength(1));
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(bodyOf(holding).querySelectorAll('li li')).toHaveLength(0));
    expect(held).not.toHaveBeenCalled();
  });

  it('carries a list on from a marker typed under it once it has been given up', async () => {
    // Given up with `Enter` twice, the list is a blank line away, and a marker
    // typed there joins it as CommonMark says. What it joins is the next item,
    // rather than a loose list with a gap between every item.
    for (const [source, saying, typed, written] of [
      ['- one\n- two', 'two', '- three', '- one\n- two\n- three'],
      ['1. one\n2. two', 'two', '3. three', '1. one\n2. two\n3. three']
    ] as const) {
      const onChange = vi.fn();
      const screen = await render(
        <MawyEditor defaultValue={source} mode="wysiwyg" onChange={onChange} />
      );
      const body = bodyOf(screen);

      put(body, saying, saying.length);
      await new Promise((done) => setTimeout(done, 30));
      await userEvent.keyboard('{Enter}{Enter}');
      await userEvent.keyboard(typed);

      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(written));
      expect(body.querySelectorAll('li')).toHaveLength(3);
      expect(body.querySelector('li p')).toBeNull();
      await screen.unmount();
    }

    // And a line that stops being an item on the next letter is a paragraph
    // under the list again, rather than words at the end of its last item.
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={'- one\n- two'} mode="wysiwyg" onChange={onChange} />
    );

    put(bodyOf(screen), 'two', 3);
    await new Promise((done) => setTimeout(done, 30));
    await userEvent.keyboard('{Enter}{Enter}-1');

    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('- one\n- two\n\n-1'));
    expect(bodyOf(screen).querySelectorAll('li')).toHaveLength(2);
  });

  it('makes a list, a quotation or a heading on a line with nothing on it yet', async () => {
    for (const [button, typed] of [
      ['Bulleted list', '- x'],
      ['Numbered list', '1. x'],
      ['Task list', '- [ ] x'],
      ['Quotation', '> x']
    ] as const) {
      const onChange = vi.fn();
      const screen = await render(
        <MawyEditor style={WIDE} defaultValue="One." mode="wysiwyg" onChange={onChange} />
      );

      put(bodyOf(screen), 'One.', 4);
      await userEvent.keyboard('{Enter}');
      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('One.\n\n'));

      await userEvent.click(page.getByRole('button', { name: button }));
      await userEvent.keyboard('x');

      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(`One.\n\n${typed}`));
      await screen.unmount();
    }
  });

  it('carries a list on from the line an item runs on over', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue={'- one\n- two  \n  more\n\nAfter.'}
        mode="wysiwyg"
        onChange={onChange}
      />
    );

    put(bodyOf(screen), 'more', 4);
    await userEvent.keyboard('{Enter}x');

    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('- one\n- two  \n  more\n- x\n\nAfter.')
    );
    expect(bodyOf(screen).querySelectorAll('li')).toHaveLength(3);
  });

  it('gives a list item up onto a paragraph the document has', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="- a" mode="wysiwyg" onChange={onChange} />
    );

    put(bodyOf(screen), 'a', 1);
    await userEvent.keyboard('{Enter}{Enter}x');

    // Not `- a\nx`, which is the item's lazy continuation.
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('- a\n\nx'));
    expect(bodyOf(screen).querySelector('li')?.textContent).toBe('a');
  });

  it('leaves somewhere to type when Enter ends the document', async () => {
    const screen = await render(<MawyEditor defaultValue="One." mode="wysiwyg" />);

    put(bodyOf(screen), 'One.', 4);
    type(bodyOf(screen), 'insertParagraph');

    // Markdown cannot write an empty paragraph, so the surface draws one for as
    // long as the caret is in it. Without it Enter would look like it did
    // nothing at all.
    await vi.waitFor(() => {
      const blocks = [...bodyOf(screen).children];

      expect(blocks).toHaveLength(2);
      expect(blocks[1].textContent).toBe('');
    });
  });

  it('draws an empty document as somewhere to start', async () => {
    const onChange = vi.fn();
    const screen = await render(<MawyEditor mode="wysiwyg" onChange={onChange} />);
    const body = bodyOf(screen);

    expect(body.children).toHaveLength(1);

    put(body, '', 0);
    type(body, 'insertText', 'Hello');

    // A paragraph, as it is anywhere else, and a heading once it is written as
    // one.
    expect(onChange).toHaveBeenLastCalledWith('Hello');
    await screen.unmount();

    for (const [typed, written] of [
      ['Words', 'Words'],
      ['# Title', '# Title'],
      ['-', '-']
    ] as const) {
      const changed = vi.fn();
      const empty = await render(<MawyEditor mode="wysiwyg" onChange={changed} />);

      put(bodyOf(empty), '', 0);
      await userEvent.keyboard(typed);

      await vi.waitFor(() => expect(changed).toHaveBeenLastCalledWith(written));
      await empty.unmount();
    }
  });

  it('composes the first words of an empty document into a paragraph', async () => {
    const onChange = vi.fn();
    const screen = await render(<MawyEditor mode="wysiwyg" onChange={onChange} />);
    const body = bodyOf(screen);
    const room = body.children[0] as HTMLElement;
    const selection = document.getSelection() as Selection;
    const at = document.createRange();

    body.focus();
    at.setStart(room, 0);
    at.collapse(true);
    selection.removeAllRanges();
    selection.addRange(at);

    body.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    room.textContent = '제목';

    const after = document.createRange();

    after.setStart(room.firstChild as Text, 2);
    after.collapse(true);
    selection.removeAllRanges();
    selection.addRange(after);
    body.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '제목' }));

    expect(onChange).toHaveBeenLastCalledWith('제목');
    await vi.waitFor(() => expect(body.querySelector('p')?.textContent).toBe('제목'));
  });

  it('types inside a list item, a quotation, a table cell and a code block', async () => {
    const cases: [string, string, string][] = [
      ['- one\n- two', 'one', '- one!\n- two'],
      ['> quoted', 'quoted', '> quoted!'],
      ['| a | b |\n| - | - |\n| 1 | 2 |', '1', '| a | b |\n| - | - |\n| 1! | 2 |'],
      ['```ts\nconst a = 1;\n```', 'const a = 1;', '```ts\nconst a = 1;!\n```']
    ];

    for (const [source, run, expected] of cases) {
      const onChange = vi.fn();
      const screen = await render(
        <MawyEditor defaultValue={source} mode="wysiwyg" onChange={onChange} />
      );

      put(bodyOf(screen), run, run.length);
      type(bodyOf(screen), 'insertText', '!');

      expect(onChange).toHaveBeenLastCalledWith(expected);
    }
  });

  it('carries a list marker down, and gives it up on an item still empty', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={'- one\n- two'} mode="wysiwyg" onChange={onChange} />
    );

    put(bodyOf(screen), 'one', 3);
    type(bodyOf(screen), 'insertParagraph');

    expect(onChange).toHaveBeenLastCalledWith('- one\n- \n- two');

    const gone = vi.fn();
    const empty = await render(
      <MawyEditor defaultValue={'- one\n- '} mode="wysiwyg" onChange={gone} />
    );

    expect(empty.container.querySelectorAll('li')).toHaveLength(2);

    put(bodyOf(empty), '', 0);
    type(bodyOf(empty), 'insertParagraph');

    // The bullet goes rather than a second empty one arriving, which is how a
    // list is left — the same rule the source surface has on `Enter`. With a
    // blank line under the list, so the paragraph the caret is left in is one
    // the document has rather than one drawn until the caret moves.
    expect(gone).toHaveBeenLastCalledWith('- one\n\n');
  });

  it('puts the caret inside a code block the toolbar makes, and takes the block off again', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor style={WIDE} defaultValue="One." mode="wysiwyg" onChange={onChange} />
    );

    put(bodyOf(screen), 'One.', 4);
    await userEvent.keyboard('{Enter}');
    await userEvent.click(page.getByRole('button', { name: 'Code block' }));
    await userEvent.keyboard('x');

    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('One.\n\n```\nx\n```'));
    expect(page.getByRole('button', { name: 'Code block' }).element()).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    await userEvent.click(page.getByRole('button', { name: 'Code block' }));
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('One.\n\nx'));
  });

  it('draws an empty code block a line tall, and gives it no focus of its own', async () => {
    const screen = await render(<MawyEditor defaultValue={'```\n\n```'} mode="wysiwyg" />);
    const code = bodyOf(screen).querySelector('code') as HTMLElement;

    // An inline element with nothing in it makes no line, and the caret put in
    // one was drawn half under the box's bottom border.
    expect(code.getBoundingClientRect().height).toBeGreaterThan(10);
    // The tab stop a viewer gives a code block is a second focusable element
    // inside the one being edited, and a press in it drew a ring around it.
    expect(bodyOf(screen).querySelector('pre')?.hasAttribute('tabindex')).toBe(false);
  });

  it('keeps every Enter inside a code block, and leaves it by ArrowDown', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor style={WIDE} defaultValue="One." mode="wysiwyg" onChange={onChange} />
    );

    put(bodyOf(screen), 'One.', 4);
    await userEvent.keyboard('{Enter}');
    await userEvent.click(page.getByRole('button', { name: 'Code block' }));
    // Two in a row is two blank lines in the code, not a way out of it.
    await userEvent.keyboard('code{Enter}{Enter}x');
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('One.\n\n```\ncode\n\nx\n```')
    );
    expect(bodyOf(screen).querySelector('code')?.textContent).toBe('code\n\nx');

    // Down past the last line is the way out, and it opens the paragraph a
    // block at the end of the document has nowhere else to put.
    await userEvent.keyboard('{ArrowDown}y');

    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('One.\n\n```\ncode\n\nx\n```\n\ny')
    );
  });

  it('offers no formatting in a code block but the way out of one', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        style={WIDE}
        defaultValue={'```\n> code\n```'}
        mode="wysiwyg"
        onChange={onChange}
      />
    );

    put(bodyOf(screen), '> code', 3);

    // A `>` among the characters of a code block is a greater-than sign, and
    // the quote button was being drawn pressed for it.
    await vi.waitFor(() =>
      expect(page.getByRole('button', { name: 'Quotation' }).element()).toBeDisabled()
    );
    expect(page.getByRole('button', { name: 'Quotation' }).element()).toHaveAttribute(
      'aria-pressed',
      'false'
    );
    expect(page.getByRole('button', { name: 'Bold' }).element()).toBeDisabled();
    expect(page.getByRole('button', { name: 'Heading' }).element()).toBeDisabled();
    // The block is left the way it is entered, so that one stays.
    expect(page.getByRole('button', { name: 'Code block' }).element()).not.toBeDisabled();

    // And the key does nothing either.
    await userEvent.keyboard('{ControlOrMeta>}{Shift>}.{/Shift}{/ControlOrMeta}');
    await new Promise((done) => setTimeout(done, 30));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('grows the fences around a code block a fence was typed into', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor style={WIDE} defaultValue={'```\ncode\n```'} mode="wysiwyg" onChange={onChange} />
    );

    put(bodyOf(screen), 'code', 4);
    // A fence typed into a code block is three characters somebody wants in
    // their code, and to the parser it is the end of the block.
    await userEvent.keyboard('{Enter}```');

    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('````\ncode\n```\n````'));
    expect(bodyOf(screen).querySelectorAll('pre')).toHaveLength(1);
    expect(bodyOf(screen).querySelector('code')?.textContent).toBe('code\n```');
  });

  it('takes a code block off with Backspace at its start', async () => {
    for (const [source, typed] of [
      ['One.\n\n```\n\n```', 'One.\n\nx'],
      ['One.\n\n```\ncode\n```', 'One.\n\nxcode']
    ]) {
      const onChange = vi.fn();
      const screen = await render(
        <MawyEditor defaultValue={source} mode="wysiwyg" onChange={onChange} />
      );
      const code = bodyOf(screen).querySelector('code') as HTMLElement;
      const range = document.createRange();

      bodyOf(screen).focus();
      range.setStart(code.firstChild ?? code, 0);
      range.collapse(true);
      document.getSelection()?.removeAllRanges();
      document.getSelection()?.addRange(range);

      await userEvent.keyboard('{Backspace}x');

      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(typed));
      expect(bodyOf(screen).querySelector('pre')).toBeNull();
      await screen.unmount();
    }
  });

  it('opens a paragraph past a code block at either end of the document', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={'```\ncode\n```'} mode="wysiwyg" onChange={onChange} />
    );

    put(bodyOf(screen), 'code', 2);
    await userEvent.keyboard('{ArrowDown}x');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('```\ncode\n```\n\nx'));

    put(bodyOf(screen), 'code', 0);
    await userEvent.keyboard('{ArrowUp}y');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('y\n\n```\ncode\n```\n\nx'));
  });

  it('opens a paragraph for a press below a code block or a divider that ends the document', async () => {
    for (const source of ['```\ncode\n```', 'Words.\n\n---']) {
      const onChange = vi.fn();
      const screen = await render(
        <MawyEditor
          style={{ height: 344 }}
          modes={['wysiwyg']}
          defaultValue={source}
          onChange={onChange}
        />
      );
      const pane = screen.container.querySelector('.mawy-document') as HTMLElement;

      await userEvent.click(page.elementLocator(pane), {
        position: { x: 40, y: pane.clientHeight - 12 }
      });
      await userEvent.keyboard('x');

      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(`${source}\n\nx`));
      await screen.unmount();
    }
  });

  it('opens a paragraph for a press between two blocks with nothing between them', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        style={{ height: 344 }}
        modes={['wysiwyg']}
        defaultValue={'a\n\n---\n\n---\n\nb'}
        onChange={onChange}
      />
    );
    const body = bodyOf(screen);
    const gap = () => {
      const [one, other] = [...body.querySelectorAll('hr')].map((rule) =>
        rule.getBoundingClientRect()
      );
      const box = body.getBoundingClientRect();

      return { x: one.width / 2, y: (one.top + other.top) / 2 - box.top };
    };

    // Two dividers one after the other draw nothing between them for a caret
    // to be on, so the press used to leave it on the document itself.
    await userEvent.click(page.elementLocator(body), { position: gap() });
    await userEvent.keyboard('X');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('a\n\n---\n\nX\n\n---\n\nb'));
  });

  it('leaves a press between two paragraphs on the word nearest it', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        style={{ height: 344 }}
        modes={['wysiwyg']}
        defaultValue={'a\n\nb'}
        onChange={onChange}
      />
    );
    const body = bodyOf(screen);
    const [one, other] = [...body.children].map((block) => block.getBoundingClientRect());
    const box = body.getBoundingClientRect();

    // The space between two paragraphs is their own margins, and a caret there
    // has both of them to go to. Only a gap with nothing to type into either
    // side of it gets a paragraph of its own.
    await userEvent.click(page.elementLocator(body), {
      position: { x: 40, y: (one.bottom + other.top) / 2 - box.top }
    });
    await userEvent.keyboard('X');

    // Which end of which paragraph the browser picks is the browser's own, and
    // every one of them is somewhere to type: what is checked is that the
    // letter joined one of the two. Taking it back out leaves the document
    // that was already there, so no blank line was written for it.
    await vi.waitFor(() => expect(onChange.mock.lastCall?.[0].replace('X', '')).toBe('a\n\nb'));
    expect(body.querySelectorAll('p')).toHaveLength(2);
  });

  it('opens one paragraph between two dividers however near them it is pressed', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        style={{ height: 400 }}
        modes={['wysiwyg']}
        defaultValue={'a\n\n---\n\n---\n\nb'}
        onChange={onChange}
      />
    );
    const body = bodyOf(screen);
    const [one, other] = [...body.querySelectorAll('hr')].map((rule) =>
      rule.getBoundingClientRect()
    );
    const press = (y: number) =>
      userEvent.click(page.elementLocator(body), {
        position: { x: one.width / 2, y: y - body.getBoundingClientRect().top }
      });

    await press((one.bottom + other.top) / 2);
    await vi.waitFor(() => expect(body.querySelectorAll('p')).toHaveLength(3));

    // Above and below the paragraph that press opened, which is a press on it
    // rather than between it and a divider. See `openedInside`.
    const opened = [...body.querySelectorAll('p')].find((each) => !each.textContent)!;
    const [rule] = [...body.querySelectorAll('hr')].map((each) => each.getBoundingClientRect());

    await press((rule.bottom + opened.getBoundingClientRect().top) / 2);
    await press(opened.getBoundingClientRect().bottom + 2);
    await new Promise((done) => setTimeout(done, 30));

    expect(body.querySelectorAll('p')).toHaveLength(3);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('selects a divider pressed, and takes it away with Delete', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        style={{ height: 400 }}
        modes={['wysiwyg']}
        defaultValue={'a\n\n---\n\nb'}
        onChange={onChange}
      />
    );
    const rule = () => bodyOf(screen).querySelector('hr');

    await userEvent.click(page.elementLocator(rule()!));
    await vi.waitFor(() => expect(rule()).toHaveAttribute('data-mawy-picked'));

    await userEvent.keyboard('{Delete}');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('a\n\nb'));
    expect(rule()).toBeNull();
  });

  it('takes a divider away with Backspace or Delete from the paragraph beside it', async () => {
    for (const key of ['{Backspace}', '{Delete}'] as const) {
      const onChange = vi.fn();
      const screen = await render(
        <MawyEditor
          style={{ height: 344 }}
          modes={['wysiwyg']}
          defaultValue={'a\n\n---\n\n---\n\nb'}
          onChange={onChange}
        />
      );
      const body = bodyOf(screen);
      const [one, other] = [...body.querySelectorAll('hr')].map((rule) =>
        rule.getBoundingClientRect()
      );
      const box = body.getBoundingClientRect();

      await userEvent.click(page.elementLocator(body), {
        position: { x: one.width / 2, y: (one.top + other.top) / 2 - box.top }
      });
      await userEvent.keyboard(key);

      // A divider draws no characters, so the key had nothing to take and
      // looked as though it had done nothing at all.
      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('a\n\n---\n\nb'));
      await screen.unmount();
    }
  });

  it('moves past the end of a code span or a bold run, so what is typed next is outside it', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="A `code` and **bold**" mode="wysiwyg" onChange={onChange} />
    );

    put(bodyOf(screen), 'code', 4);
    await userEvent.keyboard('{ArrowRight}!');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('A `code`! and **bold**'));

    put(bodyOf(screen), 'bold', 4);
    await userEvent.keyboard('{ArrowRight}.');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('A `code`! and **bold**.'));

    // Pressed where there is nothing to move past, the arrow is the browser's.
    put(bodyOf(screen), 'bold', 2);
    await userEvent.keyboard('{ArrowRight}-');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('A `code`! and **bol-d**.'));
  });

  it('holds bold for what is typed next when nothing is selected, and lets it go again', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor style={WIDE} defaultValue="One." mode="wysiwyg" onChange={onChange} />
    );
    const bold = () => page.getByRole('button', { name: 'Bold' }).element();

    put(bodyOf(screen), 'One.', 4);
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('One.\n\n'));

    // Nothing written yet — `****` on a line of its own is a divider — and the
    // button says what the next letter will be.
    await userEvent.click(page.getByRole('button', { name: 'Bold' }));
    expect(onChange).toHaveBeenLastCalledWith('One.\n\n');
    expect(bold()).toHaveAttribute('aria-pressed', 'true');
    expect(bodyOf(screen).querySelector('hr')).toBeNull();

    await userEvent.keyboard('ab');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('One.\n\n**ab**'));
    expect(bodyOf(screen).querySelector('strong')?.textContent).toBe('ab');
    expect(bold()).toHaveAttribute('aria-pressed', 'true');

    await userEvent.keyboard('{ControlOrMeta>}b{/ControlOrMeta}c');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('One.\n\n**ab**c'));
    expect(bold()).toHaveAttribute('aria-pressed', 'false');
  });

  it('takes bold off the word the caret is in the middle of, and holds it at the end', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="**bold** **more**" mode="wysiwyg" onChange={onChange} />
    );

    // In the middle, the run comes off, as the button drawn pressed there says
    // it will; nothing is held for words not typed yet. See `formattedRun`.
    put(bodyOf(screen), 'bold', 2);
    await userEvent.keyboard('{ControlOrMeta>}b{/ControlOrMeta}');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('bold **more**'));
    expect(bodyOf(screen).querySelectorAll('strong')).toHaveLength(1);

    // At the end, where somebody typing bold words stops, it is held off for
    // what comes next and the word stays bold.
    put(bodyOf(screen), 'more', 4);
    await userEvent.keyboard('{ControlOrMeta>}b{/ControlOrMeta}x');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('bold **more**x'));
    expect(bodyOf(screen).querySelector('strong')?.textContent).toBe('more');
  });

  it('composes into the formatting the caret was holding', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="One " mode="wysiwyg" onChange={onChange} />
    );
    const body = bodyOf(screen);

    put(body, 'One', 3);
    await userEvent.keyboard('{ControlOrMeta>}b{/ControlOrMeta}');

    const text = body.querySelector('p')!.firstChild as Text;
    const selection = document.getSelection() as Selection;
    const range = document.createRange();

    range.setStart(text, 3);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    body.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    text.data = 'One한';
    range.setStart(text, 4);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    body.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '한' }));

    expect(onChange).toHaveBeenLastCalledWith('One**한** ');
  });

  it('carries a quotation down, and a code block takes one newline', async () => {
    const quoted = vi.fn();
    const quote = await render(
      <MawyEditor defaultValue={'> one\n> two'} mode="wysiwyg" onChange={quoted} />
    );

    put(bodyOf(quote), 'one\ntwo', 7);
    type(bodyOf(quote), 'insertParagraph');

    // A quotation's lines run on into one paragraph, so ending one takes a
    // blank quoted line rather than a new quoted line.
    expect(quoted).toHaveBeenLastCalledWith('> one\n> two\n> \n> ');

    const coded = vi.fn();
    const code = await render(
      <MawyEditor defaultValue={'```ts\nconst a = 1;\n```'} mode="wysiwyg" onChange={coded} />
    );

    put(bodyOf(code), 'const a = 1;', 5);
    type(bodyOf(code), 'insertParagraph');

    // Everything in a code block is the characters it is, blank lines included.
    expect(coded).toHaveBeenLastCalledWith('```ts\nconst\n a = 1;\n```');
  });

  /**
   * And the caret goes on the line it opened. That line is a `>` with nothing
   * after it, which the parser reads as blank and gives no block for, so the
   * caret stayed at the end of the line above and the key looked as though it
   * had done nothing — while the letter typed next went to the new line all
   * the same. See `withinQuote`.
   */
  it('puts the caret on the line Enter opens in a quotation', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={'> one\n> two'} mode="wysiwyg" onChange={onChange} />
    );
    const body = bodyOf(screen);

    put(body, 'one\ntwo', 7);
    await userEvent.keyboard('{Enter}');

    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('> one\n> two\n> \n> '));

    const room = await vi.waitFor(() => {
      const last = [...body.querySelectorAll('blockquote > p')].at(-1) as HTMLElement;

      expect(last.textContent).toBe('');

      return last;
    });

    expect(room.contains(document.getSelection()?.anchorNode ?? null)).toBe(true);

    // And what is typed lands on it rather than on the line above.
    await userEvent.keyboard('three');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('> one\n> two\n> \n> three'));
  });

  /**
   * A footnote's later paragraphs are written indented under its first line,
   * and `Enter` in one had no rule of its own: the press fell through to the
   * one that ends a block, which wrote the blank lines a paragraph is made of
   * at the end of the document and took the caret out of the note with them.
   * So a note could be opened and never added to. See `continueNote`.
   */
  it('carries a footnote down rather than leaving it', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={'See[^a]\n\n[^a]: note'} mode="wysiwyg" onChange={onChange} />
    );
    const body = bodyOf(screen);

    put(body, 'note', 4);
    await userEvent.keyboard('{Enter}');

    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('See[^a]\n\n[^a]: note\n\n    ')
    );

    // And the caret is drawn inside the note, on the paragraph the next letter
    // will write, rather than under the document.
    const room = await vi.waitFor(() => {
      const last = [...body.querySelectorAll('.mawy-md-footnotes li > p')].at(-1) as HTMLElement;

      expect(last.textContent).toBe('');

      return last;
    });

    expect(room.contains(document.getSelection()?.anchorNode ?? null)).toBe(true);

    await userEvent.keyboard('more');
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('See[^a]\n\n[^a]: note\n\n    more')
    );
  });

  /**
   * And the press after it still leaves the quotation. The paragraph a caret
   * is given on a quoted line is empty, and a press on an empty paragraph is
   * the one that writes nothing — but that rule is about the blank lines the
   * document holds, which are drawn straight under it, and this one is not.
   */
  it('leaves a quotation from the line Enter opened in it', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={'> one\n> two'} mode="wysiwyg" onChange={onChange} />
    );

    put(bodyOf(screen), 'one\ntwo', 7);
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('> one\n> two\n> \n> '));

    await userEvent.keyboard('{Enter}');

    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('> one\n> two\n\n'));
    await userEvent.keyboard('after');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('> one\n> two\n\nafter'));
  });

  it('types into words an underline is drawn around', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue="An <u>underline</u> here."
        mode="wysiwyg"
        html="sanitize"
        onChange={onChange}
      />
    );

    expect(bodyOf(screen).querySelector('u')?.textContent).toBe('underline');

    put(bodyOf(screen), 'underline', 5);
    type(bodyOf(screen), 'insertText', 'X');

    expect(onChange).toHaveBeenLastCalledWith('An <u>underXline</u> here.');
  });

  it('does not join a cell to the one beside it', async () => {
    const source = '| a | b |\n| - | - |\n| 1 | 2 |';
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={source} mode="wysiwyg" onChange={onChange} />
    );

    put(bodyOf(screen), '2', 0);
    type(bodyOf(screen), 'deleteContentBackward');

    // Joining two cells would be eating the pipe between them. `Enter` in a
    // table is a row of its own now; see the tables below.
    expect(onChange).not.toHaveBeenCalled();
  });

  it('takes a list item out of its list, and then joins it to the one above it', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={'- one\n- two'} mode="wysiwyg" onChange={onChange} />
    );

    // The bullet first, as a word processor takes it, and the words with it
    // only on the second press. See `lifted`.
    put(bodyOf(screen), 'two', 0);
    type(bodyOf(screen), 'deleteContentBackward');
    expect(onChange).toHaveBeenLastCalledWith('- one\n\ntwo');

    await vi.waitFor(() => expect(bodyOf(screen).querySelector('p')?.textContent).toBe('two'));
    put(bodyOf(screen), 'two', 0);
    type(bodyOf(screen), 'deleteContentBackward');
    expect(onChange).toHaveBeenLastCalledWith('- onetwo');
  });

  it('takes out an image, and a hard break, as the one thing each of them is', async () => {
    const image = vi.fn();
    const withImage = await render(
      <MawyEditor defaultValue={'Before ![a](/i.png) after.'} mode="wysiwyg" onChange={image} />
    );

    put(bodyOf(withImage), ' after.', 0);
    type(bodyOf(withImage), 'deleteContentBackward');

    // An image is one character to a reader and none at all to a walk over the
    // runs of text; without saying so, this would have taken the `e` of
    // `Before` from the other side of it.
    expect(image).toHaveBeenLastCalledWith('Before  after.');

    const broken = vi.fn();
    const withBreak = await render(
      <MawyEditor defaultValue={'one  \ntwo'} mode="wysiwyg" onChange={broken} />
    );

    put(bodyOf(withBreak), 'two', 0);
    type(bodyOf(withBreak), 'deleteContentBackward');

    expect(broken).toHaveBeenLastCalledWith('onetwo');
  });

  it('refuses an edit in raw HTML it is still drawing', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue={'<div>hi</div>'}
        mode="wysiwyg"
        html="sanitize"
        onChange={onChange}
      />
    );

    // The caret has landed but nothing has been drawn again yet, so what is
    // under it is still markup that reached the page through
    // `dangerouslySetInnerHTML` — which React does not know the inside of and
    // could not put back. One render later it is written out and editable,
    // which is the test above; this is the instant in between.
    put(bodyOf(screen), 'hi', 2);
    type(bodyOf(screen), 'insertText', '!');

    expect(onChange).not.toHaveBeenCalled();

    await vi.waitFor(() => {
      expect(bodyOf(screen).querySelector('.mawy-md-source')?.textContent).toBe('<div>hi</div>');
    });
  });

  /**
   * The surface re-renders for everything the editor around it does — a caret
   * moving, a toolbar button lighting up, a query being typed. The document it
   * is drawing has not changed for any of those, and building it again as
   * elements is the length of the document each time.
   *
   * Counted through a directive, because that is the one place in a drawn
   * document where an application's own code runs and can say it did. Nothing
   * about the DOM would show it: React reuses the elements it made either way.
   */
  it('draws the document again only when the document changed', async () => {
    let drawn = 0;
    const Counted = () => {
      drawn += 1;

      return <span>counted</span>;
    };

    const screen = await render(
      <MawyEditor
        defaultValue={':::counted\n:::\n\nWords and more words.'}
        mode="wysiwyg"
        directives={{ counted: Counted }}
      />
    );

    await vi.waitFor(() => expect(screen.container.textContent).toContain('counted'));

    const before = drawn;
    const body = bodyOf(screen);

    put(body, 'Words and more words.', 4);
    await vi.waitFor(() => expect(document.activeElement).toBe(body));

    expect(drawn).toBe(before);

    type(body, 'insertText', '!');

    await vi.waitFor(() => expect(drawn).toBeGreaterThan(before));
  });

  it('runs a toolbar command on the caret it has', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <div style={WIDE}>
        <MawyEditor defaultValue="One two three." mode="wysiwyg" onChange={onChange} />
      </div>
    );

    put(bodyOf(screen), 'One two three.', 4, 7);

    await screen.getByRole('button', { name: 'Bold' }).click();

    expect(onChange).toHaveBeenLastCalledWith('One **two** three.');
  });

  /**
   * A link is drawn as its words and written as `[words](address)`, so a
   * selection that runs from those words into the words after it starts, in the
   * document, between the brackets. Wrapping there put the opening marker inside
   * them and the closing one past the address. See `wrapRange`.
   */
  it('wraps around a link the selection only half covers, rather than through it', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <div style={WIDE}>
        <MawyEditor
          defaultValue="one [link](https://example.org) two"
          mode="wysiwyg"
          onChange={onChange}
        />
      </div>
    );
    const body = bodyOf(screen);
    const paragraph = body.querySelector('p') as HTMLElement;
    const link = paragraph.querySelector('a') as HTMLElement;

    const across = (from: Node, at: number, to: Node, through: number) => {
      const range = document.createRange();
      const selection = document.getSelection() as Selection;

      body.focus();
      range.setStart(from, at);
      range.setEnd(to, through);
      selection.removeAllRanges();
      selection.addRange(range);
    };

    across(link.firstChild as Text, 0, paragraph.lastChild as Text, 4);

    await screen.getByRole('button', { name: 'Bold' }).click();

    expect(onChange).toHaveBeenLastCalledWith('one **[link](https://example.org) two**');

    // Pressed, so a second press takes it off again rather than looking like it
    // would add something.
    await expect
      .element(screen.getByRole('button', { name: 'Bold' }))
      .toHaveAttribute('aria-pressed', 'true');

    // A selection inside the link's own words is left where it is: a bold word
    // among them is what was asked for.
    await screen.unmount();

    const inside = vi.fn();
    const second = await render(
      <div style={WIDE}>
        <MawyEditor
          defaultValue="one [link](https://example.org) two"
          mode="wysiwyg"
          onChange={inside}
        />
      </div>
    );

    put(bodyOf(second), 'link', 0, 4);

    await second.getByRole('button', { name: 'Bold' }).click();

    expect(inside).toHaveBeenLastCalledWith('one [**link**](https://example.org) two');
  });

  /**
   * A composition, played out the way a browser plays one.
   *
   * There is no way to drive a real input method from a test, and there does not
   * need to be: what an input method does to the page is exactly this — say it
   * has started, change the run of text under the caret as many times as it
   * likes, move the caret, and say it has finished. What is being checked is
   * that the surface keeps its hands off in between and reads the result
   * afterwards.
   */
  function compose(root: HTMLElement, saying: string, at: number, typed: string): Text {
    put(root, saying, at);

    const node = (document.getSelection() as Selection).anchorNode as Text;

    root.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));

    node.data = node.data.slice(0, at) + typed + node.data.slice(at);

    const range = document.createRange();
    const selection = document.getSelection() as Selection;

    range.setStart(node, at + typed.length);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);

    root.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: typed }));

    return node;
  }

  it('takes a composed word into the document once it is finished', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="Hello." mode="wysiwyg" onChange={onChange} />
    );

    compose(bodyOf(screen), 'Hello.', 5, ' 한글');

    expect(onChange).toHaveBeenLastCalledWith('Hello 한글.');
  });

  it('composes inside a bold run without disturbing its markers', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="A **bold** word." mode="wysiwyg" onChange={onChange} />
    );

    compose(bodyOf(screen), 'bold', 4, '한');

    expect(onChange).toHaveBeenLastCalledWith('A **bold한** word.');
  });

  it('composes into words with a backslash escape in them, and keeps the backslash', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={'A \\* b'} mode="wysiwyg" onChange={onChange} />
    );

    // Drawn `A * b`, which is one character short of what it was written with.
    compose(bodyOf(screen), 'A * b', 5, '한');
    expect(onChange).toHaveBeenLastCalledWith('A \\* b한');
  });

  it('composes beside a link rather than into its words', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue="Read [the office](https://example.org)"
        mode="wysiwyg"
        onChange={onChange}
      />
    );
    const body = bodyOf(screen);

    put(body, 'the office', 10);
    body.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));

    // What Chromium does with a composition at the end of a link: the run goes
    // the other side of the `<a>`, as a run of text of its own, and nothing in
    // the link's words changes at all.
    const outside = document.createTextNode('한글');
    const range = document.createRange();
    const selection = document.getSelection() as Selection;

    (body.querySelector('a') as HTMLAnchorElement).after(outside);
    range.setStart(outside, 2);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);

    body.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '한글' }));

    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('Read [the office](https://example.org)한글')
    );
  });

  it('leaves the tree to the browser while a composition is running', async () => {
    const screen = await render(<MawyEditor defaultValue="Hello." mode="wysiwyg" />);
    const body = bodyOf(screen);

    put(body, 'Hello.', 5);
    body.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));

    const event = new InputEvent('beforeinput', {
      inputType: 'insertCompositionText',
      data: 'ㅎ',
      bubbles: true,
      cancelable: true
    });

    body.dispatchEvent(event);

    // Refusing this is refusing the composition, and a Korean keyboard composes
    // a jamo at a time — every one of them would be eaten.
    expect(event.defaultPrevented).toBe(false);

    body.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }));
  });

  it('changes nothing when a composition came to nothing', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="Hello." mode="wysiwyg" onChange={onChange} />
    );
    const body = bodyOf(screen);

    put(body, 'Hello.', 5);
    body.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    body.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }));

    expect(onChange).not.toHaveBeenCalled();
  });

  it('composes into the empty paragraph Enter just made', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="One." mode="wysiwyg" onChange={onChange} />
    );

    put(bodyOf(screen), 'One.', 4);
    type(bodyOf(screen), 'insertParagraph');

    await vi.waitFor(() => expect(bodyOf(screen).children).toHaveLength(2));

    const body = bodyOf(screen);
    const room = body.children[1] as HTMLElement;
    const selection = document.getSelection() as Selection;
    const at = document.createRange();

    at.setStart(room, 0);
    at.collapse(true);
    selection.removeAllRanges();
    selection.addRange(at);

    body.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));

    // A block with nothing in it has no run of text for the composition to be
    // in, so the browser makes one — which is why the block itself is what gets
    // remembered when the caret is on one.
    room.textContent = '한글';

    const after = document.createRange();

    after.setStart(room.firstChild as Text, 2);
    after.collapse(true);
    selection.removeAllRanges();
    selection.addRange(after);
    body.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '한글' }));

    expect(onChange).toHaveBeenLastCalledWith('One.\n\n한글');
  });

  it('leaves the caret after what was composed', async () => {
    const screen = await render(<MawyEditor defaultValue="Hello." mode="wysiwyg" />);

    compose(bodyOf(screen), 'Hello.', 5, ' 한글');

    await vi.waitFor(() => {
      const selection = document.getSelection() as Selection;

      expect((selection.anchorNode as Text).data).toBe('Hello 한글.');
      expect(selection.anchorOffset).toBe(8);
    });
  });

  it('types a space at the end of a block, where the page has nowhere to draw one', async () => {
    // Markdown does not keep the whitespace at the end of a line, so the space
    // is in the file and drawn nowhere: the caret comes back in front of it,
    // and without remembering where it meant to be, every word after it would
    // go in front of it too and `One two` could not be typed a letter at a
    // time at all.
    for (const [before, after] of [
      ['One', 'One two'],
      ['# One', '# One two'],
      ['- One', '- One two'],
      ['> One', '> One two']
    ]) {
      const onChange = vi.fn();
      const screen = await render(
        <MawyEditor defaultValue={before} mode="wysiwyg" onChange={onChange} />
      );

      put(bodyOf(screen), 'One', 3);

      let written = before;

      for (const character of ' two') {
        written += character;
        type(bodyOf(screen), 'insertText', character);

        // The space changes the file and changes nothing on the page, so what
        // there is to wait for is the document coming back, not the drawing.
        await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(written));
      }

      expect(onChange).toHaveBeenLastCalledWith(after);
    }
  });

  it('takes the space back off the end again, rather than the letter in front of it', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="One" mode="wysiwyg" onChange={onChange} />
    );

    put(bodyOf(screen), 'One', 3);
    type(bodyOf(screen), 'insertText', ' ');

    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('One '));

    type(bodyOf(screen), 'deleteContentBackward');

    // There is no drawn character in front of the caret to take — the space is
    // in the file and nowhere else — so the written one goes.
    expect(onChange).toHaveBeenLastCalledWith('One');
  });

  it('edits a footnote where it is drawn, which is not where it was written', async () => {
    const onChange = vi.fn();
    const source = 'A sentence.[^one]\n\n[^one]: The note.';
    const screen = await render(
      <MawyEditor defaultValue={source} mode="wysiwyg" onChange={onChange} />
    );

    // The note is drawn at the bottom and the caret still finds its way back to
    // the line it was written on.
    put(bodyOf(screen), 'The note.', 9);
    type(bodyOf(screen), 'insertText', ' Longer.');

    expect(onChange).toHaveBeenLastCalledWith('A sentence.[^one]\n\n[^one]: The note. Longer.');
  });

  it('edits a term and what it means', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={'Apple\n: A fruit.'} mode="wysiwyg" onChange={onChange} />
    );

    put(bodyOf(screen), 'A fruit.', 8);
    type(bodyOf(screen), 'insertText', ' Red.');

    expect(onChange).toHaveBeenLastCalledWith('Apple\n: A fruit. Red.');
  });

  it('carries a definition marker down the way a bullet is carried down', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={'Apple\n: A fruit.'} mode="wysiwyg" onChange={onChange} />
    );

    put(bodyOf(screen), 'A fruit.', 8);
    type(bodyOf(screen), 'insertParagraph');

    expect(onChange).toHaveBeenLastCalledWith('Apple\n: A fruit.\n: ');
  });

  it('does not change a read-only document', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="One two." mode="wysiwyg" readOnly onChange={onChange} />
    );
    const body = bodyOf(screen);

    expect(body.getAttribute('contenteditable')).not.toBe('true');

    put(body, 'One two.', 4);
    type(body, 'insertText', 'x');

    expect(onChange).not.toHaveBeenCalled();
  });
});

/**
 * Input rules: the shorthand typed at the start of a line becoming what it is
 * shorthand for, on the spot.
 *
 * Most of them are not rules at all, and that is the thing worth pinning down:
 * the document is drawn again from the Markdown after every keystroke, so `# `
 * *is* a heading the moment the space lands. Two need writing down, and they
 * are the two where the marker changes the meaning of text nobody is typing.
 */
/**
 * Tables, which somebody who does not know the pipe syntax still has to be
 * able to make and grow.
 */
describe('the bars over a code block and an alert', () => {
  it('names the language of a code block from a menu, and deletes the block', async () => {
    const onChange = vi.fn();
    const source = 'Intro.\n\n```ts\nconst a = 1;\n```\n\nAfter.';
    const screen = await render(
      <MawyEditor
        defaultValue={source}
        mode="wysiwyg"
        onChange={onChange}
        style={{ height: 500 }}
      />
    );
    const code = bodyOf(screen).querySelector('code') as HTMLElement;

    bodyOf(screen).focus();
    document.getSelection()?.collapse(code.firstChild, 2);

    // Over the block, with the language the fence names.
    await vi.waitFor(() =>
      expect(page.getByRole('button', { name: 'Language: ts' }).element()).toBeInTheDocument()
    );

    const bar = screen.container.querySelector('.mawy-block-tools')!.getBoundingClientRect();

    expect(bar.bottom).toBeLessThanOrEqual(
      bodyOf(screen).querySelector('.mawy-md-pre')!.getBoundingClientRect().top
    );

    // And the language inside its button, which was held to an icon's width
    // with the word running out past its edge.
    const language = page.getByRole('button', { name: 'Language: ts' }).element();
    const words = language.querySelector('.mawy-button-text')!.getBoundingClientRect();

    expect(words.right).toBeLessThanOrEqual(language.getBoundingClientRect().right);

    await userEvent.click(page.getByRole('button', { name: 'Language: ts' }));
    await userEvent.click(page.getByRole('radio', { name: 'python' }));
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith(source.replace('```ts', '```python'))
    );
    // And the focus back on the document, at the caret it had.
    await vi.waitFor(() => expect(document.activeElement).toBe(bodyOf(screen)));

    await userEvent.click(page.getByRole('button', { name: 'Delete the code block' }));
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('Intro.\n\nAfter.'));
    expect(screen.container.querySelector('.mawy-block-tools')).toBe(null);
  });

  it('makes an alert another kind, and deletes it', async () => {
    const onChange = vi.fn();
    const source = 'Intro.\n\n> [!NOTE]\n> Worth knowing.\n\nAfter.';
    const screen = await render(
      <MawyEditor
        defaultValue={source}
        mode="wysiwyg"
        onChange={onChange}
        style={{ height: 500 }}
      />
    );

    put(bodyOf(screen), 'Worth knowing.', 3);
    await vi.waitFor(() =>
      expect(page.getByRole('button', { name: 'Note' }).element()).toHaveAttribute(
        'aria-pressed',
        'true'
      )
    );

    await userEvent.click(page.getByRole('button', { name: 'Warning' }));
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith(source.replace('[!NOTE]', '[!WARNING]'))
    );
    expect(document.activeElement).toBe(bodyOf(screen));

    await userEvent.click(page.getByRole('button', { name: 'Delete the alert' }));
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('Intro.\n\nAfter.'));
  });

  it('hangs no bar over a plain quotation, on the source, or in an editor that is read', async () => {
    const plain = await render(
      <MawyEditor defaultValue={'> Quoted.\n\n```ts\ncode\n```'} mode="wysiwyg" />
    );

    put(bodyOf(plain), 'Quoted.', 2);
    await new Promise((done) => setTimeout(done, 50));
    expect(plain.container.querySelector('.mawy-block-tools')).toBe(null);
    await plain.unmount();

    const source = await render(<MawyEditor defaultValue={'```ts\ncode\n```'} mode="plain" />);

    sourceOf(source).focus();
    sourceOf(source).setSelectionRange(8, 8);
    await new Promise((done) => setTimeout(done, 50));
    expect(source.container.querySelector('.mawy-block-tools')).toBe(null);
  });

  it('draws the name over an alert as no place to type', async () => {
    const onChange = vi.fn();
    const source = 'Intro.\n\n> [!IMPORTANT]\n> Worth knowing.';
    const screen = await render(
      <MawyEditor defaultValue={source} mode="wysiwyg" onChange={onChange} />
    );
    const body = bodyOf(screen);
    const label = body.querySelector('.mawy-md-alert-label') as HTMLElement;

    // `Important` is this library's word for `[!IMPORTANT]`, and a letter
    // typed into it went into the marker it stands for.
    expect(label).toHaveAttribute('contenteditable', 'false');

    body.focus();
    document.getSelection()?.collapse(label.lastChild, 3);
    type(body, 'insertText', 'x');
    expect(onChange).not.toHaveBeenCalled();

    // Nor is it a character for `Backspace` at the start of the alert to take.
    put(body, 'Worth knowing.', 0);
    type(body, 'deleteContentBackward');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('edits the label a directive is written with where it is drawn', async () => {
    const onChange = vi.fn();
    const source = 'Intro.\n\n:::callout[Some title]{kind=note}\nInside.\n:::';
    const screen = await render(
      <MawyEditor
        defaultValue={source}
        mode="wysiwyg"
        onChange={onChange}
        directives={{
          callout: ({ label, children }) => (
            <aside>
              {label ? <strong>{label}</strong> : null}
              {children}
            </aside>
          )
        }}
      />
    );
    const body = bodyOf(screen);

    // Typed, and composed, at the caret in the label.
    put(body, 'Some title', 4);
    type(body, 'insertText', '!');
    expect(onChange).toHaveBeenLastCalledWith(source.replace('Some title', 'Some! title'));

    await vi.waitFor(() => expect(body.querySelector('strong')?.textContent).toBe('Some! title'));

    const words = body.querySelector('strong .mawy-md-directive-label')!.firstChild as Text;
    const selection = document.getSelection() as Selection;

    selection.collapse(words, 11);
    body.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    words.data = 'Some! title 제목';
    selection.collapse(words, 14);
    body.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: ' 제목' }));
    expect(onChange).toHaveBeenLastCalledWith(source.replace('Some title', 'Some! title 제목'));

    // A bracket is escaped, or it would close the label and the line would
    // stop being the directive, and the caret goes on after it.
    await vi.waitFor(() =>
      expect(body.querySelector('strong')?.textContent).toBe('Some! title 제목')
    );
    put(body, 'Some! title 제목', 14);
    type(body, 'insertText', ']');
    expect(onChange).toHaveBeenLastCalledWith(source.replace('Some title', 'Some! title 제목\\]'));
    await vi.waitFor(() =>
      expect(body.querySelector('strong')?.textContent).toBe('Some! title 제목]')
    );
    type(body, 'insertText', '?');
    expect(onChange).toHaveBeenLastCalledWith(source.replace('Some title', 'Some! title 제목\\]?'));

    // `Enter` in it, and `Backspace` at the start of the line under it, leave
    // the line the directive opens with alone.
    const calls = onChange.mock.calls.length;

    type(body, 'insertParagraph');
    put(body, 'Inside.', 0);
    type(body, 'deleteContentBackward');
    expect(onChange).toHaveBeenCalledTimes(calls);
  });
});

describe('tables', () => {
  /** A shortcut with every modifier it asks for, `Mod` included. */
  const press = (
    element: HTMLElement,
    key: string,
    modifiers: { shift?: boolean; alt?: boolean }
  ) =>
    element.dispatchEvent(
      new KeyboardEvent('keydown', {
        key,
        code: key.length === 1 ? `Key${key.toUpperCase()}` : key,
        metaKey: true,
        shiftKey: modifiers.shift ?? false,
        altKey: modifiers.alt ?? false,
        bubbles: true,
        cancelable: true
      })
    );

  it('makes a table from the toolbar on the drawn document, and types into it', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="Intro." mode="wysiwyg" onChange={onChange} style={WIDE} />
    );

    put(bodyOf(screen), 'Intro.', 6);
    await screen.getByRole('button', { name: 'Table' }).click();

    // A grid of sizes and nothing else: there is no table to add a row to yet.
    expect(screen.container.querySelector('.mawy-menu-panel [aria-label="Add a row below"]')).toBe(
      null
    );
    await screen
      .getByRole('button', { name: 'Insert a table 2 columns wide and 2 rows tall' })
      .click();

    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('Intro.\n\n|  |  |\n| --- | --- |\n|  |  |')
    );
    await vi.waitFor(() => expect(bodyOf(screen).querySelector('table')).not.toBe(null));

    type(bodyOf(screen), 'insertText', 'Name');

    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('Intro.\n\n| Name |  |\n| --- | --- |\n|  |  |')
    );
    expect(bodyOf(screen).querySelector('th')?.textContent).toBe('Name');
  });

  it('inserts a table under the one the caret is in', async () => {
    const onChange = vi.fn();
    const table = '| a | b |\n| --- | --- |\n| c | d |';
    const screen = await render(
      <MawyEditor defaultValue={table} mode="plain" onChange={onChange} style={WIDE} />
    );

    sourceOf(screen).focus();
    sourceOf(screen).setSelectionRange(3, 3);
    await screen.getByRole('button', { name: 'Table' }).click();
    // Offered rather than disabled, which read as a button that did nothing.
    await screen
      .getByRole('button', { name: 'Insert a table 2 columns wide and 2 rows tall' })
      .click();

    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith(`${table}\n\n|  |  |\n| --- | --- |\n|  |  |`)
    );
  });

  it('inserts a table of the size the grid is pressed at, by pointer or by the arrows', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="Intro." mode="plain" onChange={onChange} style={WIDE} />
    );

    sourceOf(screen).focus();
    sourceOf(screen).setSelectionRange(6, 6);
    await screen.getByRole('button', { name: 'Table' }).click();
    await screen
      .getByRole('button', { name: 'Insert a table 3 columns wide and 4 rows tall' })
      .click();

    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith(
        'Intro.\n\n|  |  |  |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |\n|  |  |  |'
      )
    );
    await screen.unmount();

    const again = vi.fn();
    const keyboard = await render(
      <MawyEditor defaultValue="" mode="plain" onChange={again} style={WIDE} />
    );

    await keyboard.getByRole('button', { name: 'Table' }).click();
    // The tab stop is the size already lit, and the arrows grow it.
    (
      keyboard.container.querySelector('.mawy-table-grid-cell[tabindex="0"]') as HTMLElement
    ).focus();
    await userEvent.keyboard('{ArrowLeft}{ArrowUp}{Enter}');

    await vi.waitFor(() => expect(again).toHaveBeenLastCalledWith('|  |\n| --- |'));
  });

  it('hangs the row and column controls under the cell the caret is in', async () => {
    const onChange = vi.fn();
    const source = 'Intro.\n\n| a | b |\n| - | - |\n| c | d |\n\nAfter.';
    const screen = await render(
      <MawyEditor defaultValue={source} mode="wysiwyg" onChange={onChange} style={WIDE} />
    );
    const tools = () => screen.container.querySelector('.mawy-table-tools');

    put(bodyOf(screen), 'Intro.', 2);
    await new Promise((done) => setTimeout(done, 30));
    expect(tools()).toBe(null);

    put(bodyOf(screen), 'c', 1);
    await vi.waitFor(() => expect(tools()).not.toBe(null));

    // Under the cell, and across from the caret rather than at the table's far
    // end, which in a long table is nowhere near the row being written in.
    await vi.waitFor(() => {
      const bar = tools()!.getBoundingClientRect();
      const cell = bodyOf(screen).querySelectorAll('td')[0].getBoundingClientRect();

      expect(bar.top).toBeGreaterThanOrEqual(cell.bottom);
      expect(bar.top - cell.bottom).toBeLessThan(16);
      expect(bar.left).toBeLessThan(cell.right);
    });

    // A press on it acts on the cell the caret is in and leaves the caret there.
    await userEvent.click(page.getByRole('button', { name: 'Add a column after' }));
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith(
        'Intro.\n\n| a |  | b |\n| - | --- | - |\n| c |  | d |\n\nAfter.'
      )
    );
    expect(document.activeElement).toBe(bodyOf(screen));

    // What has nothing to act on is offered and cannot be pressed: in the
    // header, a row cannot go above it and it cannot be deleted.
    put(bodyOf(screen), 'a', 1);
    await vi.waitFor(() =>
      expect(page.getByRole('button', { name: 'Add a row above' }).element()).toBeDisabled()
    );
    expect(page.getByRole('button', { name: 'Delete this row' }).element()).toBeDisabled();

    // And on the source, under the line the caret is on.
    await screen.unmount();

    const plain = await render(
      <MawyEditor defaultValue={source} mode="plain" onChange={onChange} style={WIDE} />
    );

    sourceOf(plain).focus();
    sourceOf(plain).setSelectionRange(29, 29);
    await vi.waitFor(() =>
      expect(plain.container.querySelector('.mawy-table-tools')).not.toBe(null)
    );

    const line = [
      ...plain.container.querySelectorAll('.mawy-source-line')
    ][4].getBoundingClientRect();

    await vi.waitFor(() =>
      expect(
        plain.container.querySelector('.mawy-table-tools')!.getBoundingClientRect().top
      ).toBeGreaterThanOrEqual(line.bottom)
    );

    await userEvent.click(page.getByRole('button', { name: 'Delete this row' }));
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('Intro.\n\n| a | b |\n| - | - |\n\nAfter.')
    );
    expect(document.activeElement).toBe(sourceOf(plain));
  });

  it('keeps the bar where it is while the selection changes inside one cell', async () => {
    const screen = await render(
      <MawyEditor
        defaultValue={'| words in one cell | b |\n| - | - |\n| c | d |'}
        mode="wysiwyg"
        style={WIDE}
      />
    );
    const tools = () => screen.container.querySelector('.mawy-table-tools') as HTMLElement | null;

    put(bodyOf(screen), 'words in one cell', 12);
    await vi.waitFor(() => expect(tools()).not.toBe(null));
    await new Promise((done) => setTimeout(done, 30));

    const left = tools()!.getBoundingClientRect().left;
    const words = bodyOf(screen).querySelector('th')!.firstChild as Text;

    // A letter at a time back towards the start of the cell, the way `Shift`
    // and an arrow draw a selection. The bar went after the edge of it.
    for (const at of [10, 7, 4, 1]) {
      document.getSelection()!.setBaseAndExtent(words, 12, words, at);
      await new Promise((done) => setTimeout(done, 30));
      expect(tools()!.getBoundingClientRect().left).toBe(left);
    }

    // Into another cell it goes with the caret.
    put(bodyOf(screen), 'd', 1);
    await vi.waitFor(() => expect(tools()!.getBoundingClientRect().left).toBeGreaterThan(left));
  });

  it('keeps the controls that delete at the end of the bar away from the caret', async () => {
    const screen = await render(
      <MawyEditor
        defaultValue={'| a | b | c | d |\n| - | - | - | - |\n| e | f | g | h |'}
        mode="wysiwyg"
        style={WIDE}
      />
    );
    const middle = (name: string) => {
      const box = page.getByRole('button', { name }).element().getBoundingClientRect();

      return box.left + box.width / 2;
    };

    // In the first column the bar runs on from the caret, and in the last,
    // where there is no room for that, it runs back from it the other way
    // round. Either way a pointer on its way from the caret into the row under
    // it meets something that adds before anything that deletes.
    for (const [cell, index] of [
      ['e', 0],
      ['h', 3]
    ] as const) {
      put(bodyOf(screen), cell, 1);
      await vi.waitFor(() =>
        expect(screen.container.querySelector('.mawy-table-tools')).not.toBe(null)
      );
      await new Promise((done) => setTimeout(done, 30));

      const caret = document.getSelection()!.getRangeAt(0).getClientRects()[0].left;
      const apart = (name: string) => Math.abs(middle(name) - caret);

      expect(apart('Delete the table')).toBeGreaterThan(apart('Delete this column'));
      expect(apart('Delete this row')).toBeGreaterThan(apart('Add a row above'));
      expect(apart('Delete this column')).toBeGreaterThan(apart('Align right'));
      expect(bodyOf(screen).querySelectorAll('td')[index].textContent).toBe(cell);
      expect(
        screen.container.querySelector('.mawy-table-tools')!.hasAttribute('data-mawy-reversed')
      ).toBe(index === 3);
    }
  });

  it('deletes the whole table from the end of the bar', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue={'Intro.\n\n| a | b |\n| - | - |\n| c | d |\n\nAfter.'}
        mode="wysiwyg"
        onChange={onChange}
        style={WIDE}
      />
    );

    put(bodyOf(screen), 'c', 1);
    await userEvent.click(page.getByRole('button', { name: 'Delete the table' }));
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('Intro.\n\nAfter.'));
    expect(bodyOf(screen).querySelector('table')).toBe(null);
  });

  it('draws a different picture on each of the three buttons that delete', async () => {
    const screen = await render(
      <MawyEditor defaultValue={'| a | b |\n| - | - |\n| c | d |'} mode="wysiwyg" style={WIDE} />
    );

    put(bodyOf(screen), 'c', 1);

    // Three bins read as one button three times, and the one that takes the
    // whole table is the one that most wants telling apart.
    const drawn = await vi.waitFor(() =>
      ['Delete this row', 'Delete this column', 'Delete the table'].map(
        (name) => page.getByRole('button', { name }).element().querySelector('svg')!.innerHTML
      )
    );

    expect(new Set(drawn).size).toBe(3);
  });

  /**
   * Cells dragged over and copied are cells, not the table around them. Another
   * program gets a grid it can paste into a spreadsheet, and this editor gets
   * the Markdown of each cell, which a paste into a table writes over the cells
   * from the caret on, the way a spreadsheet does, rather than as the text of
   * a whole table inside one cell.
   *
   * The editor is given a height, as an application gives it. Without one the
   * document is a scroll box with no room in it, and WebKit leaves everything
   * inside such a box out of `innerText`, which the words on the clipboard are
   * read with: the copy came out as empty cells there and nowhere else.
   */
  it('copies the cells a selection covers, and pastes them over the cells from the caret', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue={'| a | b | c |\n| --- | --- | --- |\n| 1 | **2** | 3 |\n| 4 | 5 | 6 |'}
        mode="wysiwyg"
        onChange={onChange}
        style={{ height: 400 }}
      />
    );
    const body = bodyOf(screen);
    const cells = [...body.querySelectorAll('td')];
    const clipboard = new DataTransfer();

    body.focus();
    document.getSelection()?.setBaseAndExtent(cells[0], 0, cells[4], cells[4].childNodes.length);
    await new Promise((done) => setTimeout(done, 30));
    body.dispatchEvent(clipboardEvent(clipboard, 'copy'));

    expect(clipboard.getData('text/plain')).toBe('1\t2\n4\t5');
    expect(clipboard.getData('text/html')).toContain('<strong>2</strong>');

    put(body, 'b', 1);
    body.dispatchEvent(clipboardEvent(clipboard));

    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith(
        '| a | 1 | **2** |\n| --- | --- | --- |\n| 1 | 4 | 5 |\n| 4 | 5 | 6 |'
      )
    );
  });

  it('grows the table to hold cells pasted near its edge, from a spreadsheet too', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue={'| a | b |\n| --- | --- |\n| 1 | 2 |'}
        mode="wysiwyg"
        onChange={onChange}
      />
    );
    const clipboard = new DataTransfer();

    // What a spreadsheet puts there: a table and nothing else, with a pipe in
    // one cell and nothing in another.
    clipboard.setData(
      'text/html',
      '<html><body><table><tr><td>x</td><td>y|z</td></tr><tr><td>p</td><td></td></tr></table></body></html>'
    );
    clipboard.setData('text/plain', 'x\ty|z\np\t');
    put(bodyOf(screen), '2', 1);
    bodyOf(screen).dispatchEvent(clipboardEvent(clipboard));

    // A column on the right and a row underneath, and the pipe kept in its cell.
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith(
        '| a | b |  |\n| --- | --- | --- |\n| 1 | x | y\\|z |\n|  | p |  |'
      )
    );
  });

  it('empties the cells it cuts, and keeps the table its shape', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue={'| a | b | c |\n| --- | --- | --- |\n| 1 | 2 | 3 |'}
        mode="wysiwyg"
        onChange={onChange}
        // See the copy above for why it has a height.
        style={{ height: 400 }}
      />
    );
    const body = bodyOf(screen);
    const cells = [...body.querySelectorAll('th, td')];
    const clipboard = new DataTransfer();

    body.focus();
    document.getSelection()?.setBaseAndExtent(cells[1], 0, cells[5], cells[5].childNodes.length);
    await new Promise((done) => setTimeout(done, 30));
    body.dispatchEvent(clipboardEvent(clipboard, 'cut'));

    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('| a |  |  |\n| --- | --- | --- |\n| 1 |  |  |')
    );
    expect(clipboard.getData('text/plain')).toBe('b\tc\n2\t3');

    put(body, 'a', 1);
    body.dispatchEvent(clipboardEvent(clipboard));

    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('| b | c |  |\n| --- | --- | --- |\n| 2 | 3 |  |')
    );
  });

  it('aligns the column the caret is in from the bar, and shows how it is aligned', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue={'| a | b |\n| --- | --- |\n| c | d |'}
        mode="wysiwyg"
        onChange={onChange}
        style={WIDE}
      />
    );
    const center = () => page.getByRole('button', { name: 'Align center' });

    put(bodyOf(screen), 'd', 1);
    await vi.waitFor(() => expect(center().element()).toHaveAttribute('aria-pressed', 'false'));

    // A colon either side of the dashes: GitHub aligns a column, never a cell.
    await userEvent.click(center());
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('| a | b |\n| --- | :---: |\n| c | d |')
    );
    await vi.waitFor(() => expect(center().element()).toHaveAttribute('aria-pressed', 'true'));
    expect(bodyOf(screen).querySelectorAll('td')[1].style.textAlign).toBe('center');

    // And pressed again, taken back off.
    await userEvent.click(center());
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('| a | b |\n| --- | --- |\n| c | d |')
    );
  });

  it('nests a line of a cell written as a list item with Tab, and moves on from any other', async () => {
    for (const mode of ['wysiwyg', 'plain'] as const) {
      const onChange = vi.fn();
      const source = '| a | b |\n| - | - |\n| - c<br>- d | e |';
      const screen = await render(
        <MawyEditor defaultValue={source} mode={mode} onChange={onChange} />
      );

      if (mode === 'wysiwyg') {
        // The drawn line is the item's words, whether or not its marker is drawn.
        const cell = bodyOf(screen).querySelector('td') as HTMLElement;
        const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
        let last: Text | null = null;

        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          last = node as Text;
        }

        bodyOf(screen).focus();
        document.getSelection()?.collapse(last, last!.data.length);
      } else {
        sourceOf(screen).focus();
        sourceOf(screen).setSelectionRange(source.indexOf('d |') + 1, source.indexOf('d |') + 1);
      }

      await new Promise((done) => setTimeout(done, 30));
      await userEvent.keyboard('{Tab}');
      await vi.waitFor(() =>
        expect(onChange).toHaveBeenLastCalledWith('| a | b |\n| - | - |\n| - c<br>  - d | e |')
      );

      await userEvent.keyboard('{Shift>}{Tab}{/Shift}');
      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(source));

      await screen.unmount();
    }

    // A cell with no item in it is not the drawn document's to keep the key in.
    const plain = await render(<MawyEditor defaultValue={'| a | b |\n| - | - |'} mode="wysiwyg" />);

    put(bodyOf(plain), 'b', 1);
    await new Promise((done) => setTimeout(done, 30));

    const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });

    bodyOf(plain).dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(false);
  });

  it('selects cells rather than text when a drag leaves the cell it started in', async () => {
    const onChange = vi.fn();
    const source = 'Intro.\n\n| a | b | c |\n| - | - | - |\n| d | e | f |\n| g | h | i |';
    // A height, so the document is inside the pane it scrolls in and a point
    // over a cell is over the cell.
    const screen = await render(
      <MawyEditor
        defaultValue={source}
        mode="wysiwyg"
        onChange={onChange}
        style={{ ...WIDE, height: 500 }}
      />
    );
    const cells = () => [...bodyOf(screen).querySelectorAll('th, td')] as HTMLElement[];
    const middle = (cell: HTMLElement) => {
      const box = cell.getBoundingClientRect();

      return { clientX: box.left + 4, clientY: box.top + box.height / 2 };
    };

    // From the padding at the start of `b`, which a browser reads as the end
    // of `a`, to `h`: the cells between, whole.
    cells()[1].dispatchEvent(
      new MouseEvent('mousedown', {
        bubbles: true,
        cancelable: true,
        button: 0,
        detail: 1,
        ...middle(cells()[1])
      })
    );
    document.dispatchEvent(
      new MouseEvent('mousemove', { bubbles: true, buttons: 1, ...middle(cells()[7]) })
    );
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));

    await vi.waitFor(() =>
      expect(screen.container.querySelector('.mawy-table-cells')).not.toBe(null)
    );

    // The controls count what they act on, and one more empties the cells.
    expect(page.getByRole('button', { name: 'Delete these 3 rows' }).element()).toBeDisabled();
    expect(page.getByRole('button', { name: 'Delete this column' }).element()).not.toBeDisabled();

    await userEvent.keyboard('{Delete}');
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith(
        'Intro.\n\n| a |  | c |\n| - | - | - |\n| d |  | f |\n| g |  | i |'
      )
    );
    expect(bodyOf(screen).querySelectorAll('tr')).toHaveLength(3);
  });

  it('acts on as many rows and columns as the selected cells cover', async () => {
    const onChange = vi.fn();
    const source = 'Intro.\n\n| a | b | c |\n| - | - | - |\n| d | e | f |\n| g | h | i |';
    const screen = await render(
      <MawyEditor defaultValue={source} mode="wysiwyg" onChange={onChange} style={WIDE} />
    );
    const cells = [...bodyOf(screen).querySelectorAll('td')];
    const range = document.createRange();

    bodyOf(screen).focus();
    range.setStart(cells[0].firstChild as Text, 0);
    range.setEnd(cells[4].firstChild as Text, 1);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);

    await vi.waitFor(() =>
      expect(page.getByRole('button', { name: 'Add 2 rows below' }).element()).toBeInTheDocument()
    );
    await userEvent.click(page.getByRole('button', { name: 'Delete these 2 rows' }));
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('Intro.\n\n| a | b | c |\n| - | - | - |')
    );

    // Typed over cells, the cells are emptied and the words go in the first.
    await screen.unmount();

    const typed = vi.fn();
    const again = await render(
      <MawyEditor defaultValue={source} mode="wysiwyg" onChange={typed} style={WIDE} />
    );
    const those = [...bodyOf(again).querySelectorAll('td')];
    const over = document.createRange();

    bodyOf(again).focus();
    over.setStart(those[0].firstChild as Text, 0);
    over.setEnd(those[1].firstChild as Text, 1);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(over);
    await new Promise((done) => setTimeout(done, 30));
    await userEvent.keyboard('x');

    await vi.waitFor(() =>
      expect(typed).toHaveBeenLastCalledWith(
        'Intro.\n\n| a | b | c |\n| - | - | - |\n| x |  | f |\n| g | h | i |'
      )
    );
  });

  it('offers no block but a list to make in a cell, and pastes into one on the line a cell is', async () => {
    const onChange = vi.fn();
    const source = 'Intro.\n\n| a | b |\n| - | - |';
    const screen = await render(
      <MawyEditor defaultValue={source} mode="wysiwyg" onChange={onChange} style={WIDE} />
    );

    put(bodyOf(screen), 'b', 1);

    await vi.waitFor(() =>
      expect(page.getByRole('button', { name: 'Quotation' }).element()).toBeDisabled()
    );
    expect(page.getByRole('button', { name: 'Heading' }).element()).toBeDisabled();
    expect(page.getByRole('button', { name: 'Bold' }).element()).not.toBeDisabled();
    expect(page.getByRole('button', { name: 'Bulleted list' }).element()).not.toBeDisabled();

    // The key does nothing either, where it used to put a fence around the row.
    await userEvent.keyboard('{ControlOrMeta>}{Shift>}e{/Shift}{/ControlOrMeta}');
    await new Promise((done) => setTimeout(done, 30));
    expect(onChange).not.toHaveBeenCalled();

    const clipboard = new DataTransfer();

    clipboard.setData('text/plain', 'one\ntwo | three');
    put(bodyOf(screen), 'b', 1);
    bodyOf(screen).dispatchEvent(clipboardEvent(clipboard));

    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith(
        'Intro.\n\n| a | bone<br>two \\| three |\n| - | - |'
      )
    );
    expect(bodyOf(screen).querySelectorAll('td, th')).toHaveLength(2);
  });

  /**
   * A browser given a `text/plain` file draws it inside one `<pre>` and puts
   * that on the clipboard as its HTML, so a Markdown file copied out of one
   * arrived as a fence around the whole document — every heading and every
   * list inside it, and none of them anything any more. See `wrappedPlainText`.
   */
  it('pastes a document a browser was showing as plain text as the text it showed', async () => {
    const onChange = vi.fn();
    const screen = await render(<MawyEditor mode="wysiwyg" onChange={onChange} />);
    const file = '# Title\n\nSome **words**.\n\n- one\n- two';
    const clipboard = new DataTransfer();

    clipboard.setData('text/plain', file);
    clipboard.setData(
      'text/html',
      `<pre style="word-wrap: break-word; white-space: pre-wrap;">${file}</pre>`
    );
    caretIn(bodyOf(screen));
    bodyOf(screen).dispatchEvent(clipboardEvent(clipboard));

    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(file));
    // Which is a heading and a list rather than four lines inside a fence.
    await vi.waitFor(() =>
      expect([...bodyOf(screen).children].map((block) => block.tagName)).toEqual(['H1', 'P', 'UL'])
    );
  });

  it('pastes it as the text it showed on the source surface too', async () => {
    const onChange = vi.fn();
    const screen = await render(<MawyEditor modes={['plain']} onChange={onChange} />);
    const file = '# Title\n\n```js\nconst a = 1;\n```\n\nWords.';
    const input = sourceOf(screen);
    const clipboard = new DataTransfer();

    clipboard.setData('text/plain', file);
    clipboard.setData('text/html', `<meta charset='utf-8'><pre>${file}</pre>`);
    input.focus();
    input.dispatchEvent(clipboardEvent(clipboard));

    // Left to the browser, which pastes the plain flavour — so the handler
    // writes nothing and the fence it would have written is not there.
    await new Promise((done) => setTimeout(done, 40));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('keeps a code block copied off a page as the code block it is', async () => {
    const onChange = vi.fn();
    const screen = await render(<MawyEditor mode="wysiwyg" onChange={onChange} />);
    const clipboard = new DataTransfer();

    clipboard.setData('text/plain', 'const a = 1;');
    clipboard.setData('text/html', '<pre><code class="language-js">const a = 1;</code></pre>');
    caretIn(bodyOf(screen));
    bodyOf(screen).dispatchEvent(clipboardEvent(clipboard));

    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('```js\nconst a = 1;\n```'));
  });

  it('keeps a table the same shape while its cells are typed into', async () => {
    const screen = await render(
      <MawyEditor
        style={{ width: 900, height: 500 }}
        mode="wysiwyg"
        defaultValue={'|  |  |  |\n| --- | --- | --- |\n|  |  |  |'}
      />
    );
    const body = bodyOf(screen);
    const boxes = () =>
      [...body.querySelectorAll('th, td')].map((cell) => {
        const box = cell.getBoundingClientRect();

        return [Math.round(box.width), Math.round(box.height)];
      });
    const empty = boxes();

    // Every column the same width, and an empty cell a line of text tall.
    expect(new Set(empty.map(([width]) => width)).size).toBe(1);
    expect(empty[0][1]).toBeGreaterThan(30);

    const cell = body.querySelectorAll('th')[1];
    const range = document.createRange();

    body.focus();
    range.setStart(cell, 0);
    range.collapse(true);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
    await userEvent.keyboard('Words in one cell');

    await vi.waitFor(() =>
      expect(body.querySelectorAll('th')[1].textContent).toBe('Words in one cell')
    );
    expect(boxes()).toEqual(empty);
  });

  it('grows and shrinks a table from the keyboard, keeping what is in its cells', async () => {
    const onChange = vi.fn();
    const source = '| a | **b** |\n| :-- | --: |\n| c | d |';
    const screen = await render(
      <MawyEditor defaultValue={source} mode="wysiwyg" onChange={onChange} />
    );
    const cell = () => bodyOf(screen);

    put(cell(), 'c', 1);
    // `selectionchange` is how the editor hears about a caret that was put
    // somewhere, and it arrives on a task of its own.
    await new Promise((done) => setTimeout(done, 30));
    press(cell(), 'Enter', {});

    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(`${source}\n|  |  |`));

    press(cell(), 'Enter', { alt: true });

    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith(
        '| a |  | **b** |\n| :-- | --- | --: |\n| c |  | d |\n|  |  |  |'
      )
    );

    press(cell(), 'Backspace', { shift: true, alt: true });

    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('| a | **b** |\n| :-- | --: |\n| c | d |\n|  |  |')
    );

    press(cell(), 'Backspace', { shift: true });

    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(source));
  });

  it('moves up and down a column with the arrows, a line of a cell at a time', async () => {
    const onChange = vi.fn();
    const source = 'Before.\n\n| a | bb | c |\n| --- | --- | --- |\n| d | e<br>f | g |\n\nAfter.';
    const screen = await render(
      <MawyEditor
        defaultValue={source}
        mode="wysiwyg"
        onChange={onChange}
        style={{ ...WIDE, height: 500 }}
      />
    );
    const body = bodyOf(screen);
    const block = () => {
      const node = document.getSelection()?.anchorNode;

      return (node?.nodeType === 1 ? (node as Element) : node?.parentElement)?.closest('p, td, th');
    };
    const pressed = async (keys: string) => {
      await userEvent.keyboard(keys);
      await new Promise((done) => setTimeout(done, 30));
    };

    // Into the header from the line above, under the caret rather than into
    // the last cell of the row.
    put(body, 'Before.', 0);
    await pressed('{ArrowDown}');
    expect(block()?.textContent).toBe('a');

    // Down the column rather than into the next cell of the row, and down the
    // lines of a cell before leaving it.
    put(body, 'bb', 1);
    await pressed('{ArrowDown}');
    expect(block()?.textContent).toBe('ef');
    expect(document.getSelection()?.anchorNode?.textContent).toBe('e');
    await pressed('{ArrowDown}');
    expect(document.getSelection()?.anchorNode?.textContent).toBe('f');
    await pressed('{ArrowDown}');
    expect(block()?.textContent).toBe('After.');

    // And back up, into the cell under the caret: the end of `After.` is over
    // the first column.
    await pressed('{ArrowUp}');
    expect(block()?.textContent).toBe('d');
    await pressed('{ArrowUp}');
    expect(block()?.textContent).toBe('a');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('writes a list in a cell as its lines, and carries it down them with Enter', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue={'| a | b |\n| - | - |\n| c | d |'}
        mode="wysiwyg"
        onChange={onChange}
        style={WIDE}
      />
    );
    const row = (cell: string) => `| a | b |\n| - | - |\n| ${cell} | d |`;

    put(bodyOf(screen), 'c', 1);
    await userEvent.click(page.getByRole('button', { name: 'Numbered list' }));
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(row('1. c')));

    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(row('1. c<br>2. ')));
    await vi.waitFor(() =>
      expect(page.getByRole('button', { name: 'Numbered list' }).element()).toHaveAttribute(
        'aria-pressed',
        'true'
      )
    );

    await userEvent.keyboard('e{Enter}');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(row('1. c<br>2. e<br>3. ')));

    // A line with nothing after its marker gives the marker up.
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(row('1. c<br>2. e<br>')));
    await userEvent.keyboard('f');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith(row('1. c<br>2. e<br>f')));
    expect(bodyOf(screen).querySelectorAll('tr')).toHaveLength(2);
  });

  it('draws a line of a cell written as a list item with its marker, and gives it up with Backspace', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue={'| a | b |\n| - | - |\n| - one<br>  - two | x |'}
        mode="wysiwyg"
        onChange={onChange}
      />
    );
    const cell = () => bodyOf(screen).querySelector('td') as HTMLElement;

    // A bullet in place of each marker, the second a step further in, and the
    // words after them as they are.
    expect(cell().textContent).toBe('\u2022one\u25e6two');

    const two = [...cell().childNodes].find((node) => node.textContent === 'two') as Text;

    bodyOf(screen).focus();
    document.getSelection()?.collapse(two, 0);
    await new Promise((done) => setTimeout(done, 30));
    await userEvent.keyboard('{Backspace}');

    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('| a | b |\n| - | - |\n| - one<br>two | x |')
    );
  });

  it('ticks and unticks a task from its box, in a list and in a cell', async () => {
    const onChange = vi.fn();
    const source = 'Intro.\n\n- [ ] water\n- [x] weed\n\n| a |\n| - |\n| - [ ] dig |';
    const screen = await render(
      <MawyEditor
        defaultValue={source}
        mode="wysiwyg"
        onChange={onChange}
        style={{ ...WIDE, height: 500 }}
      />
    );
    const boxes = () => [...bodyOf(screen).querySelectorAll('input[type="checkbox"]')];

    expect(boxes()).toHaveLength(3);
    expect(boxes().every((box) => !(box as HTMLInputElement).disabled)).toBe(true);

    await userEvent.click(boxes()[0]);
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith(source.replace('- [ ] water', '- [x] water'))
    );

    await userEvent.click(boxes()[1]);
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith(
        source.replace('- [ ] water', '- [x] water').replace('- [x] weed', '- [ ] weed')
      )
    );

    await userEvent.click(boxes()[2]);
    await vi.waitFor(() => expect(onChange.mock.lastCall?.[0]).toContain('| - [x] dig |'));

    // A document being read is not filled in.
    await screen.unmount();

    const still = await render(<MawyEditor defaultValue={source} mode="wysiwyg" readOnly />);

    expect(
      [...bodyOf(still).querySelectorAll('input[type="checkbox"]')].every(
        (box) => (box as HTMLInputElement).disabled
      )
    ).toBe(true);
  });

  it('colours a code block on the drawn document, and types into the colours', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue={'```ts\nconst a = 1;\n```'}
        highlight={mawyHighlighter}
        mode="wysiwyg"
        onChange={onChange}
      />
    );

    await vi.waitFor(() =>
      expect(bodyOf(screen).querySelector('code .mawy-hl-keyword')?.textContent).toBe('const')
    );

    put(bodyOf(screen), ' a ', 2);
    await userEvent.keyboard('bc');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('```ts\nconst abc = 1;\n```'));
    expect(bodyOf(screen).querySelector('code .mawy-hl-keyword')?.textContent).toBe('const');
  });

  it('draws a space typed after the last words of a line, where Markdown keeps none', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue={'Hello\n\n| a | b |\n| - | - |'}
        mode="wysiwyg"
        onChange={onChange}
        style={WIDE}
      />
    );
    const body = bodyOf(screen);
    const across = () => document.getSelection()!.getRangeAt(0).getClientRects()[0]?.left ?? 0;

    put(body, 'Hello', 5);
    await new Promise((done) => setTimeout(done, 30));

    const before = across();

    await userEvent.keyboard(' ');
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('Hello \n\n| a | b |\n| - | - |')
    );

    // On the page, with the caret after it, and gone again once there is a
    // word after it to show it.
    expect(body.querySelector('p')?.textContent).toBe('Hello\u00a0');
    expect(across()).toBeGreaterThan(before);
    await userEvent.keyboard('w');
    await vi.waitFor(() => expect(body.querySelector('p')?.textContent).toBe('Hello w'));

    // And in a cell, where `1.` and a space are the start of a list's line.
    put(body, 'b', 1);
    await userEvent.keyboard(' 1. ');
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('Hello w\n\n| a | b 1.  |\n| - | - |')
    );
    expect(body.querySelectorAll('th')[1].textContent).toBe('b 1.\u00a0');
    await userEvent.keyboard('x');
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('Hello w\n\n| a | b 1. x |\n| - | - |')
    );
  });

  it('writes a line break into a cell on Enter, and what comes next on the line it starts', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={'| a |\n| --- |\n| b |'} mode="wysiwyg" onChange={onChange} />
    );
    const cell = () => bodyOf(screen).querySelector('td') as HTMLElement;

    put(bodyOf(screen), 'b', 1);
    await userEvent.keyboard('{Enter}');

    // `<br>`, which is the one way a cell holds a second line: a line ending
    // would end the row. And drawn as the break it is, with the caret on the
    // line it starts.
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('| a |\n| --- |\n| b<br> |'));
    await vi.waitFor(() => expect(cell().querySelector('br')).not.toBe(null));
    expect(cell().textContent).toBe('b');
    expect(bodyOf(screen).querySelectorAll('tr')).toHaveLength(2);

    await userEvent.keyboard('c');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('| a |\n| --- |\n| b<br>c |'));
    expect(cell().textContent).toBe('bc');

    await userEvent.keyboard('{Shift>}{Enter}{/Shift}d');
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('| a |\n| --- |\n| b<br>c<br>d |')
    );

    // Taken back out in one piece.
    await userEvent.keyboard('{Backspace}{Backspace}');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('| a |\n| --- |\n| b<br>c |'));
  });

  /*
   * The rest of this file dispatches `beforeinput` itself. This one presses the
   * keys, so what is checked is that a browser asked for `Enter` in a cell does
   * ask this surface for a paragraph, and that the keys under `Mod`+`Alt` reach
   * it rather than the browser.
   */
  it('answers the keys themselves, not only the events they turn into', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue={'| a | b |\n| --- | --- |\n| c | d |'}
        mode="wysiwyg"
        onChange={onChange}
      />
    );

    put(bodyOf(screen), 'c', 1);
    await new Promise((done) => setTimeout(done, 30));
    await userEvent.keyboard('{Control>}{Enter}{/Control}');
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('| a | b |\n| --- | --- |\n| c | d |\n|  |  |')
    );

    await userEvent.keyboard('xy');
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('| a | b |\n| --- | --- |\n| c | d |\n| xy |  |')
    );

    await userEvent.keyboard('{Control>}{Alt>}{Enter}{/Alt}{/Control}');
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith(
        '| a |  | b |\n| --- | --- | --- |\n| c |  | d |\n| xy |  |  |'
      )
    );
  });

  it('composes into an empty cell the way it types into one', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={'|  | b |\n| - | - |'} mode="wysiwyg" onChange={onChange} />
    );
    const body = bodyOf(screen);
    const cell = body.querySelector('th') as HTMLElement;
    const selection = document.getSelection() as Selection;
    const range = document.createRange();

    body.focus();
    range.setStart(cell, 0);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);

    body.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    cell.textContent = '이름';
    range.setStart(cell.firstChild as Text, 2);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    body.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '이름' }));

    expect(onChange).toHaveBeenLastCalledWith('| 이름 | b |\n| - | - |');
  });

  it('composes after a line break in a cell, where there is no run of text to compose into', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={'| a |\n| --- |\n| b |'} mode="wysiwyg" onChange={onChange} />
    );
    const body = bodyOf(screen);

    put(body, 'b', 1);
    await userEvent.keyboard('{Enter}');
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('| a |\n| --- |\n| b<br> |'));

    // The caret is on the cell itself, after the break. The browser composes
    // into a run of text it makes there, in place of the line the editor drew
    // for the caret, and that tree is one React did not draw: the next render
    // used to fail on it and take the editor down.
    const cell = body.querySelector('td') as HTMLElement;
    const selection = document.getSelection() as Selection;

    selection.collapse(cell, 2);
    body.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    cell.lastChild?.replaceWith('한');
    selection.collapse(cell.lastChild, 1);
    body.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '한' }));

    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('| a |\n| --- |\n| b<br>한 |')
    );
    await vi.waitFor(() => expect(bodyOf(screen).querySelector('td')?.textContent).toBe('b한'));

    await userEvent.keyboard('c');
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('| a |\n| --- |\n| b<br>한c |')
    );
  });

  it('composes over selected cells into the first of them, and takes no row away', async () => {
    const onChange = vi.fn();
    const source = '| a | b | c |\n| - | - | - |\n| d | e | f |\n| g | h | i |';
    const screen = await render(
      <MawyEditor defaultValue={source} mode="wysiwyg" onChange={onChange} />
    );
    const body = bodyOf(screen);
    const cells = [...body.querySelectorAll('td')];
    const selection = document.getSelection() as Selection;

    body.focus();
    selection.setBaseAndExtent(cells[1], 0, cells[5], cells[5].childNodes.length);
    body.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));

    // Closed onto its start before the browser can take the rows between the
    // two cells out to make room.
    expect(selection.isCollapsed).toBe(true);

    const run = selection.anchorNode as Text;

    run.data = `가${run.data}`;
    selection.collapse(run, 1);
    body.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '가' }));

    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith(
        '| a | b | c |\n| - | - | - |\n| d | 가 |  |\n| g |  |  |'
      )
    );
    expect(bodyOf(screen).querySelectorAll('tr')).toHaveLength(3);
  });

  it('gives the drawn document back its whole selection when something outside asks', async () => {
    const handle: { current: MawyEditorHandle | null } = { current: null };
    const screen = await render(
      <div>
        <MawyEditor defaultValue="one two three" mode="wysiwyg" handle={handle} />
        <input aria-label="Elsewhere" />
      </div>
    );

    put(bodyOf(screen), 'one two three', 4, 7);
    await new Promise((done) => setTimeout(done, 30));
    (screen.container.querySelector('[aria-label="Elsewhere"]') as HTMLElement).focus();
    handle.current?.focus();

    expect(document.getSelection()?.getRangeAt(0).toString()).toBe('two');
    expect(document.activeElement).toBe(bodyOf(screen));
  });

  it('runs the same commands on the source', async () => {
    const screen = await render(<MawyEditor defaultValue="Intro." modes={['plain']} />);
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(6, 6);
    press(input, 't', { alt: true });

    await vi.waitFor(() => expect(input.value).toBe('Intro.\n\n|  |  |\n| --- | --- |\n|  |  |'));

    press(input, 'Enter', {});

    await vi.waitFor(() =>
      expect(input.value).toBe('Intro.\n\n|  |  |\n| --- | --- |\n|  |  |\n|  |  |')
    );
  });
});

describe('input rules', () => {
  /**
   * A run of characters, one keystroke at a time, with the document drawn again
   * in between — which is the whole point. A rule fires on one keystroke, and
   * the keystroke after it lands on whatever that left behind.
   */
  async function typing(body: () => HTMLElement, text: string): Promise<void> {
    for (const character of text) {
      const before = body().innerHTML;

      type(body(), 'insertText', character);

      await vi.waitFor(() => expect(body().innerHTML).not.toBe(before));
    }
  }

  it('makes the formatting the shorthand is shorthand for, as it is typed', async () => {
    const shorthands: [string, string, string][] = [
      ['# ', '# Hello', 'h1'],
      ['- ', '- Hello', 'li'],
      ['1. ', '1. Hello', 'ol li'],
      ['> ', '> Hello', 'blockquote p']
    ];

    for (const [shorthand, written, drawn] of shorthands) {
      const onChange = vi.fn();
      const screen = await render(
        <MawyEditor defaultValue="Hello" mode="wysiwyg" onChange={onChange} />
      );
      const body = () => bodyOf(screen);

      put(body(), 'Hello', 0);
      await typing(body, shorthand);

      expect(onChange).toHaveBeenLastCalledWith(written);
      // The marker is written in the file and drawn nowhere: what is on the
      // page is a heading saying `Hello`, not a paragraph saying `# Hello`.
      expect(body().querySelector(drawn)?.textContent).toBe('Hello');
    }
  });

  it('opens a fence closed, so it does not swallow the document under it', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={'Above.\n\nBelow.'} mode="wysiwyg" onChange={onChange} />
    );
    const body = () => bodyOf(screen);

    put(body(), 'Above.', 6);
    type(body(), 'insertParagraph');
    await vi.waitFor(() => expect(body().children).toHaveLength(3));
    await typing(body, '```');

    expect(onChange).toHaveBeenLastCalledWith('Above.\n\n```\n\n```\n\nBelow.');

    // And the caret is between the fences, in a code block with nothing in it —
    // which is a place only because the `code` element says which offsets it
    // stands for.
    await typing(body, 'ab');

    expect(onChange).toHaveBeenLastCalledWith('Above.\n\n```\nab\n```\n\nBelow.');
  });

  it('carries a list item down onto the lines the fence adds', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={'- one\n- two'} mode="wysiwyg" onChange={onChange} />
    );
    const body = () => bodyOf(screen);

    put(body(), 'two', 0);
    await typing(body, '```');

    // Without the indent the closing fence is outside the item that opened it.
    expect(onChange).toHaveBeenLastCalledWith('- one\n- ```\n  two\n  ```');
  });

  it('gives a thematic break a line under it to carry on typing on', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="Above." mode="wysiwyg" onChange={onChange} />
    );
    const body = () => bodyOf(screen);

    put(body(), 'Above.', 6);
    type(body(), 'insertParagraph');
    await vi.waitFor(() => expect(body().children).toHaveLength(2));
    await typing(body, '---');

    expect(onChange).toHaveBeenLastCalledWith('Above.\n\n---\n\n');
    expect(body().querySelector('hr')).toBeTruthy();

    // A break draws no characters of its own, so a caret left on one would have
    // nowhere on the page to be.
    await typing(body, 'X');

    expect(onChange).toHaveBeenLastCalledWith('Above.\n\n---\n\nX');
  });

  it('leaves a shorthand alone inside a code block, where it is the characters it is', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={'```\nx\n```'} mode="wysiwyg" onChange={onChange} />
    );
    const body = () => bodyOf(screen);

    put(body(), 'x', 0);
    await typing(body, '```');

    expect(onChange).toHaveBeenLastCalledWith('```\n```x\n```');
  });
});

/**
 * Pasting, on both surfaces.
 *
 * What is on a clipboard as HTML is read back as Markdown — a heading copied
 * from a web page arrives as `## `, not as the word it said. What is on it as
 * nothing but text is left to the browser, whose own paste is exactly right and
 * keeps the caret, the scroll and the undo run where they were.
 */
describe('pasting', () => {
  /** A clipboard, and the event that carries it. */
  function paste(element: HTMLElement, kinds: Record<string, string>): ClipboardEvent {
    const clipboard = new DataTransfer();

    for (const [kind, value] of Object.entries(kinds)) {
      clipboard.setData(kind, value);
    }

    const event = clipboardEvent(clipboard);

    element.dispatchEvent(event);

    return event;
  }

  it('reads HTML back as Markdown on the drawn document', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="Before." mode="wysiwyg" onChange={onChange} />
    );

    put(bodyOf(screen), 'Before.', 7);
    paste(bodyOf(screen), {
      'text/html': '<p>A <strong>bold</strong> <a href="/u">link</a>.</p>',
      'text/plain': 'A bold link.'
    });

    expect(onChange).toHaveBeenLastCalledWith('Before.A **bold** [link](/u).');
  });

  it('pastes the plain text into a code block, where markup is not markup', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue={'```\ncode\n```'} mode="wysiwyg" onChange={onChange} />
    );

    put(bodyOf(screen), 'code', 4);
    paste(bodyOf(screen), { 'text/html': '<h1>Title</h1>', 'text/plain': 'Title' });

    expect(onChange).toHaveBeenLastCalledWith('```\ncodeTitle\n```');
  });

  it('reads HTML back as Markdown on the source surface too', async () => {
    const screen = await render(<MawyEditor defaultValue="Before." modes={['plain']} />);
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(7, 7);
    paste(input, { 'text/html': '<h2>Title</h2>', 'text/plain': 'Title' });

    await vi.waitFor(() => expect(input.value).toBe('Before.## Title'));
  });

  it('leaves a clipboard with nothing but text on it to the browser', async () => {
    const screen = await render(<MawyEditor defaultValue="Before." modes={['plain']} />);
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(7, 7);

    const event = paste(input, { 'text/plain': 'plain words' });

    expect(event.defaultPrevented).toBe(false);
  });
});

/**
 * Putting an image in.
 *
 * The toolbar's button writes `![](url)` and needs nothing from anybody. A file
 * dropped or pasted needs somewhere for its bytes to go, and where that is is
 * the application's answer through `onUploadImage` — so with no answer, nothing
 * happens at all, which is half of what these check.
 */
describe('images', () => {
  const png = (name = 'A photo.png') =>
    new File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png' });

  /** A transfer carrying files, and whatever else was asked for. */
  function carrying(files: File[], kinds: Record<string, string> = {}): DataTransfer {
    const data = new DataTransfer();

    for (const file of files) {
      data.items.add(file);
    }

    for (const [kind, value] of Object.entries(kinds)) {
      data.setData(kind, value);
    }

    return data;
  }

  function drop(element: HTMLElement, files: File[]): DragEvent {
    const data = carrying(files);

    element.dispatchEvent(
      new DragEvent('dragenter', { dataTransfer: data, bubbles: true, cancelable: true })
    );

    const event = new DragEvent('drop', {
      dataTransfer: data,
      bubbles: true,
      cancelable: true
    });

    element.dispatchEvent(event);

    return event;
  }

  function pasteFiles(element: HTMLElement, files: File[], kinds: Record<string, string> = {}) {
    const event = clipboardEvent(carrying(files, kinds));

    element.dispatchEvent(event);

    return event;
  }

  it('writes an image the toolbar button was pressed for', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="Look: " modes={['plain']} onChange={onChange} />
    );
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(6, 6);
    (screen.container.querySelector('button[aria-label="Image"]') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(input.value).toBe('Look: ![](url)'));
  });

  /**
   * The image picker, answered with these files.
   *
   * A real picker is a window of the operating system's, so its `click` is
   * stubbed and what it would have handed back is put on the input directly.
   */
  function choose(screen: { container: HTMLElement }, files: File[]) {
    const input = screen.container.querySelector(
      'input[type="file"][accept="image/*"]'
    ) as HTMLInputElement;
    const chosen = new DataTransfer();

    for (const file of files) {
      chosen.items.add(file);
    }

    input.files = chosen.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  it('chooses image files from the toolbar, on every surface that edits', async () => {
    const opened = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});

    try {
      for (const mode of ['wysiwyg', 'plain', 'split'] as const) {
        const onChange = vi.fn();
        const screen = await render(
          <MawyEditor
            defaultValue="Look: here."
            mode={mode}
            onChange={onChange}
            onUploadImage={async (file) => `/${file.name}`}
            style={WIDE}
          />
        );

        if (mode === 'wysiwyg') {
          put(bodyOf(screen), 'Look: here.', 6);
        } else {
          sourceOf(screen).focus();
          sourceOf(screen).setSelectionRange(6, 6);
        }

        opened.mockClear();
        await screen.getByRole('button', { name: 'Image' }).click();
        await screen.getByRole('button', { name: 'Upload an image' }).click();

        expect(opened).toHaveBeenCalledTimes(1);

        const input = screen.container.querySelector(
          'input[type="file"][accept="image/*"]'
        ) as HTMLInputElement;

        expect(input.multiple).toBe(true);

        choose(screen, [png('a.png'), png('b.png')]);

        // Where the caret was before the picker opened, both at once.
        await vi.waitFor(() =>
          expect(onChange).toHaveBeenLastCalledWith('Look: ![a](/a.png)\n\n![b](/b.png)here.')
        );
        expect(onChange).toHaveBeenCalledTimes(1);

        await screen.unmount();
      }
    } finally {
      opened.mockRestore();
    }
  });

  it('opens the picker from the keyboard, and still links an image without one', async () => {
    const opened = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});

    try {
      const screen = await render(
        <MawyEditor
          defaultValue="Look: "
          modes={['plain']}
          onUploadImage={async () => '/a.png'}
          style={WIDE}
        />
      );
      const input = sourceOf(screen);

      input.focus();
      input.setSelectionRange(6, 6);
      keys(input, 'U', true);

      expect(opened).toHaveBeenCalledTimes(1);

      await screen.getByRole('button', { name: 'Image' }).click();
      await screen.getByRole('button', { name: 'Link to an image' }).click();

      await vi.waitFor(() => expect(input.value).toBe('Look: ![](url)'));
    } finally {
      opened.mockRestore();
    }
  });

  it('uploads a dropped file and writes what came back', async () => {
    const onChange = vi.fn();
    const onUploadImage = vi.fn(async () => '/uploads/a.png');
    const screen = await render(
      <MawyEditor
        defaultValue="Before."
        modes={['plain']}
        onChange={onChange}
        onUploadImage={onUploadImage}
      />
    );
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(7, 7);
    const event = drop(screen.container.querySelector('.mawy-editor') as HTMLElement, [png()]);

    expect(event.defaultPrevented).toBe(true);
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('Before.![A photo](/uploads/a.png)')
    );
    expect(onUploadImage).toHaveBeenCalledTimes(1);
  });

  it('puts a file dropped on the drawn document where it was let go', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue={'First.\n\nSecond.'}
        mode="wysiwyg"
        onChange={onChange}
        onUploadImage={async () => '/a.png'}
        // Tall enough that the document is under the toolbar rather than
        // behind it: the browser is being asked what is at a point, and it
        // answers about whatever is drawn on top.
        style={{ height: '22rem' }}
      />
    );

    const second = bodyOf(screen).querySelectorAll('p')[1];
    const box = second.getBoundingClientRect();
    const data = new DataTransfer();

    data.items.add(png('cat.png'));
    bodyOf(screen).dispatchEvent(
      new DragEvent('dragenter', { dataTransfer: data, bubbles: true, cancelable: true })
    );
    second.dispatchEvent(
      new DragEvent('drop', {
        dataTransfer: data,
        clientX: box.left + 1,
        clientY: box.top + box.height / 2,
        bubbles: true,
        cancelable: true
      })
    );

    // In the second paragraph, where the pointer was — not at the caret, which
    // never went anywhere.
    await vi.waitFor(() =>
      expect(onChange).toHaveBeenLastCalledWith('First.\n\n![cat](/a.png)Second.')
    );
  });

  it('refuses a file it cannot use rather than letting the browser open it', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="Before." modes={['plain']} onChange={onChange} />
    );

    const event = drop(screen.container.querySelector('.mawy-editor') as HTMLElement, [png()]);

    // Nowhere to put the bytes, and still the editor's drop: a browser given a
    // file it was not stopped from taking opens it as a page, and the document
    // goes with the tab.
    expect(event.defaultPrevented).toBe(true);
    expect(onChange).not.toHaveBeenCalled();

    await expect
      .element(
        screen.getByText('A dropped file does not replace the document — use Open for that.')
      )
      .toBeInTheDocument();
  });

  it('opens a dropped document when it was told to take one', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="Before." modes={['plain']} onChange={onChange} fileDrop />
    );

    const file = new File(['# Somewhere else'], 'other.md', { type: 'text/markdown' });
    const event = drop(screen.container.querySelector('.mawy-editor') as HTMLElement, [file]);

    expect(event.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('# Somewhere else'));
  });

  it('offers the picker in an empty preview when it takes a document', async () => {
    const screen = await render(<MawyEditor defaultValue="" defaultMode="split" fileDrop />);

    // An editor that starts empty and is a place to bring a file to says so,
    // rather than saying there is nothing here.
    await expect.element(screen.getByRole('button', { name: 'Choose a file' })).toBeInTheDocument();
  });

  it('says there is nothing to show when it does not take one', async () => {
    const screen = await render(<MawyEditor defaultValue="" defaultMode="split" />);

    await expect.element(screen.getByText('Nothing to show yet.')).toBeInTheDocument();
  });

  it('says so when the file dropped on it was a document', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue="Before."
        modes={['plain']}
        onChange={onChange}
        onUploadImage={async () => '/a.png'}
      />
    );

    const file = new File(['# Somewhere else'], 'other.md', { type: 'text/markdown' });
    const event = drop(screen.container.querySelector('.mawy-editor') as HTMLElement, [file]);

    expect(event.defaultPrevented).toBe(true);
    expect(onChange).not.toHaveBeenCalled();

    await expect
      .element(
        screen.getByText('A dropped file does not replace the document — use Open for that.')
      )
      .toBeInTheDocument();
  });

  it('takes a screenshot off the clipboard, on both surfaces', async () => {
    for (const modes of [['plain'], ['wysiwyg']] as const) {
      const onChange = vi.fn();
      const screen = await render(
        <MawyEditor
          defaultValue="Before."
          modes={modes}
          onChange={onChange}
          onUploadImage={async () => ({ url: '/s.png', alt: 'A screenshot' })}
        />
      );

      if (modes[0] === 'plain') {
        const input = sourceOf(screen);

        input.focus();
        input.setSelectionRange(7, 7);
        pasteFiles(input, [png()]);
      } else {
        put(bodyOf(screen), 'Before.', 7);
        pasteFiles(bodyOf(screen), [png()]);
      }

      await vi.waitFor(() =>
        expect(onChange).toHaveBeenLastCalledWith('Before.![A screenshot](/s.png)')
      );
    }
  });

  it('leaves a clipboard that has markup on it to the markup', async () => {
    const onChange = vi.fn();
    const onUploadImage = vi.fn(async () => '/never.png');
    const screen = await render(
      <MawyEditor
        defaultValue="Before."
        modes={['plain']}
        onChange={onChange}
        onUploadImage={onUploadImage}
      />
    );
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(7, 7);
    pasteFiles(input, [png()], {
      'text/html': '<p>A <img src="/already.png" alt="cat"> here</p>'
    });

    // The image is already on the web and the page said what it was called.
    await vi.waitFor(() => expect(input.value).toContain('![cat](/already.png)'));
    expect(onUploadImage).not.toHaveBeenCalled();
  });

  /*
   * What Chromium puts on the clipboard when an image is copied: the file, and
   * an `<img>` pointing at the address the image was drawn from. Measured with
   * Playwright against an image opened at an `https:`, a `data:` and a `blob:`
   * address. The last is an address nobody else can reach.
   */
  const DOT =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';

  it('uploads the file when the markup beside it points nowhere it can be reached', async () => {
    for (const modes of [['plain'], ['wysiwyg']] as const) {
      const onChange = vi.fn();
      const onUploadImage = vi.fn(async () => '/up.png');
      const screen = await render(
        <MawyEditor
          defaultValue="Before."
          modes={modes}
          onChange={onChange}
          onUploadImage={onUploadImage}
        />
      );
      const markup = {
        'text/html': '<img src="blob:https://example.test/f64ef3b8" alt="f64ef3b8 (1×1)"/>'
      };

      if (modes[0] === 'plain') {
        const input = sourceOf(screen);

        input.focus();
        input.setSelectionRange(7, 7);
        pasteFiles(input, [png('image.png')], markup);
      } else {
        put(bodyOf(screen), 'Before.', 7);
        pasteFiles(bodyOf(screen), [png('image.png')], markup);
      }

      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('Before.![image](/up.png)'));
      expect(onUploadImage).toHaveBeenCalledTimes(1);
    }
  });

  it('uploads a picture the markup carried inline, and writes it where it was', async () => {
    for (const modes of [['plain'], ['wysiwyg']] as const) {
      const onChange = vi.fn();
      const onUploadImage = vi.fn(async (file: File) =>
        file.type === 'image/png' ? '/up.png' : null
      );
      const screen = await render(
        <MawyEditor
          defaultValue="Before."
          modes={modes}
          onChange={onChange}
          onUploadImage={onUploadImage}
        />
      );
      const markup = { 'text/html': `<p>A <img src="${DOT}" alt="dot"> here</p>` };

      if (modes[0] === 'plain') {
        const input = sourceOf(screen);

        input.focus();
        input.setSelectionRange(7, 7);
        pasteFiles(input, [], markup);
      } else {
        put(bodyOf(screen), 'Before.', 7);
        pasteFiles(bodyOf(screen), [], markup);
      }

      // The words at once, and the picture once the application has somewhere
      // for it: a `data:` address is bytes, and where bytes go is its answer.
      await vi.waitFor(() =>
        expect(onChange).toHaveBeenLastCalledWith('Before.A ![dot](/up.png) here')
      );
      expect(onChange).not.toHaveBeenCalledWith(expect.stringContaining('data:'));
      expect(onUploadImage).toHaveBeenCalledTimes(1);
    }
  });

  /*
   * A word processor's clipboard: markup whose picture points at a file on the
   * machine that copied it, RTF with the picture's bytes in it, and a PNG of the
   * whole selection. See `test/support/word.ts`.
   */
  it('uploads a picture from a word processor out of its RTF, and not the picture of the selection', async () => {
    for (const modes of [['plain'], ['wysiwyg']] as const) {
      const onChange = vi.fn();
      const onUploadImage = vi.fn(async () => '/up.png');
      const screen = await render(
        <MawyEditor
          defaultValue="Before."
          modes={modes}
          onChange={onChange}
          onUploadImage={onUploadImage}
        />
      );
      const clipboard = {
        'text/html': wordHtml('file:///PATH/clip_image001.png'),
        'text/rtf': wordRtf(PIXEL_HEX)
      };
      const selection = png('image.png');

      if (modes[0] === 'plain') {
        const input = sourceOf(screen);

        input.focus();
        input.setSelectionRange(7, 7);
        pasteFiles(input, [selection], clipboard);
      } else {
        put(bodyOf(screen), 'Before.', 7);
        pasteFiles(bodyOf(screen), [selection], clipboard);
      }

      await vi.waitFor(() =>
        expect(onChange).toHaveBeenLastCalledWith(expect.stringContaining('![image](/up.png)'))
      );
      expect(onChange).toHaveBeenLastCalledWith(expect.stringContaining('Some words.'));
      expect(onUploadImage).toHaveBeenCalledTimes(1);

      const uploaded = (onUploadImage.mock.calls[0] as unknown as [File])[0];

      expect(uploaded.type).toBe('image/png');
      expect([...new Uint8Array(await uploaded.arrayBuffer())]).toEqual(
        PIXEL_HEX.match(/../g)?.map((pair) => Number.parseInt(pair, 16))
      );
    }
  });

  it('uploads the file once when the markup beside it is the same picture inline', async () => {
    const onUploadImage = vi.fn(async () => '/up.png');
    const screen = await render(
      <MawyEditor defaultValue="Before." modes={['plain']} onUploadImage={onUploadImage} />
    );
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(7, 7);
    pasteFiles(input, [png('image.png')], { 'text/html': `<img src="${DOT}" alt="png (1×1)"/>` });

    await vi.waitFor(() => expect(input.value).toBe('Before.![image](/up.png)'));
    expect(onUploadImage).toHaveBeenCalledTimes(1);
  });

  it('writes a picture the markup carried inline as it was, with nowhere to upload it', async () => {
    const screen = await render(<MawyEditor defaultValue="Before." modes={['plain']} />);
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(7, 7);
    pasteFiles(input, [], { 'text/html': `<p><img src="${DOT}" alt="dot"></p>` });

    await vi.waitFor(() => expect(input.value).toBe(`Before.![dot](${DOT})`));
  });

  it('says so while it is uploading, and says so when it could not', async () => {
    let settle: (url: string) => void = () => {};
    const screen = await render(
      <MawyEditor
        defaultValue="Before."
        modes={['plain']}
        onUploadImage={() => new Promise<string>((resolve) => (settle = resolve))}
      />
    );
    const editor = screen.container.querySelector('.mawy-editor') as HTMLElement;

    drop(editor, [png()]);

    await vi.waitFor(() =>
      expect(screen.container.querySelector('.mawy-editor-note')?.textContent).toBe(
        'Adding the image…'
      )
    );

    settle('/a.png');

    await vi.waitFor(() => expect(screen.container.querySelector('.mawy-editor-note')).toBe(null));

    const failing = await render(
      <MawyEditor
        defaultValue="Before."
        modes={['plain']}
        onUploadImage={() => {
          throw new Error('nope');
        }}
      />
    );

    drop(failing.container.querySelector('.mawy-editor') as HTMLElement, [png()]);

    await vi.waitFor(() => {
      const note = failing.container.querySelector('.mawy-editor-note');

      expect(note?.textContent).toBe('That image could not be added.');
      expect(note?.getAttribute('data-mawy-failed')).toBe('true');
    });
  });

  it('says why an upload failed when the application says, and nothing when it has', async () => {
    const note = (screen: { container: HTMLElement }) =>
      screen.container.querySelector('.mawy-editor-note');
    const said = await render(
      <MawyEditor
        defaultValue="Before."
        modes={['plain']}
        onUploadImage={() => ({ reason: 'That file is larger than 5 MB.' })}
      />
    );

    drop(said.container.querySelector('.mawy-editor') as HTMLElement, [png()]);

    await vi.waitFor(() => expect(note(said)?.textContent).toBe('That file is larger than 5 MB.'));
    await said.unmount();

    const onChange = vi.fn();
    const told = await render(
      <MawyEditor
        defaultValue="Before."
        modes={['plain']}
        onChange={onChange}
        onUploadImage={() => ({ reason: null })}
      />
    );

    drop(told.container.querySelector('.mawy-editor') as HTMLElement, [png()]);

    // The application told the reader itself, so the note goes when the upload
    // does, with nothing written and nothing more said.
    await vi.waitFor(() => expect(note(told)).toBe(null));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('says in one note what became of a batch that partly failed', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue="Before."
        modes={['plain']}
        onChange={onChange}
        onUploadImage={(file) =>
          file.name === 'big.png'
            ? { reason: 'That file is larger than 5 MB.' }
            : file.name === 'lost.png'
              ? null
              : `/${file.name}`
        }
      />
    );

    sourceOf(screen).focus();
    sourceOf(screen).setSelectionRange(7, 7);
    drop(screen.container.querySelector('.mawy-editor') as HTMLElement, [
      png('big.png'),
      png('fine.png'),
      png('lost.png')
    ]);

    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('Before.![fine](/fine.png)'));
    await vi.waitFor(() =>
      expect(screen.container.querySelector('.mawy-editor-note')?.textContent).toBe(
        'That file is larger than 5 MB. 1 of 3 images could not be added.'
      )
    );
  });

  it('tells the application how many images are still on their way in', async () => {
    const upload = slowUpload();
    const onUploadingChange = vi.fn();
    const props = {
      defaultValue: 'Saving.',
      modes: ['plain'] as const,
      onUploadImage: upload.hook,
      onUploadingChange
    };
    const screen = await render(<MawyEditor {...props} />);
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(7, 7);
    pasteFiles(input, [png('a.png')]);
    drop(screen.container.querySelector('.mawy-editor') as HTMLElement, [
      png('b.png'),
      png('c.png')
    ]);

    await vi.waitFor(() => expect(onUploadingChange).toHaveBeenLastCalledWith(3));

    await upload.settle('/a.png');
    await vi.waitFor(() => expect(onUploadingChange).toHaveBeenLastCalledWith(2));

    // Answered while read-only, and still not in the document, so still counted.
    await screen.rerender(<MawyEditor {...props} readOnly />);
    await upload.settle('/b.png');
    await upload.settle(null);
    await new Promise((done) => setTimeout(done, 30));

    expect(onUploadingChange).toHaveBeenLastCalledWith(2);

    await screen.rerender(<MawyEditor {...props} />);
    await vi.waitFor(() => expect(onUploadingChange).toHaveBeenLastCalledWith(0));
    expect(input.value).toContain('![b](/b.png)');
  });

  it('says nothing is uploading when it is taken off the page', async () => {
    const onUploadingChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue="Before."
        modes={['plain']}
        onUploadImage={() => new Promise<string>(() => {})}
        onUploadingChange={onUploadingChange}
      />
    );

    drop(screen.container.querySelector('.mawy-editor') as HTMLElement, [png()]);

    await vi.waitFor(() => expect(onUploadingChange).toHaveBeenLastCalledWith(1));
    await screen.unmount();

    expect(onUploadingChange).toHaveBeenLastCalledWith(0);
  });

  it('does not upload into a read-only editor', async () => {
    const onUploadImage = vi.fn(async () => '/a.png');
    const screen = await render(
      <MawyEditor defaultValue="Before." modes={['plain']} readOnly onUploadImage={onUploadImage} />
    );

    drop(screen.container.querySelector('.mawy-editor') as HTMLElement, [png()]);

    expect(onUploadImage).not.toHaveBeenCalled();
  });

  /**
   * An upload that answers when it is told to, one file at a time.
   *
   * What these check is everything that can happen to an editor between a file
   * arriving and its URL coming back, and a promise the test settles is the only
   * way to put something in that gap on purpose.
   */
  function slowUpload() {
    const waiting: ((answer: string | null) => void)[] = [];
    const hook = vi.fn(() => new Promise<string | null>((resolve) => waiting.push(resolve)));

    return {
      hook,
      /** An upload still out, answered: the oldest, unless another is named. */
      settle: async (answer: string | null, which = 0) => {
        await vi.waitFor(() => expect(waiting.length).toBeGreaterThan(which));
        waiting.splice(which, 1)[0]?.(answer);
      }
    };
  }

  it('writes an image whose upload finished after the surface changed', async () => {
    for (const other of ['wysiwyg', 'preview'] as const) {
      const onChange = vi.fn();
      const upload = slowUpload();
      const screen = await render(
        <MawyEditor
          defaultValue="Before."
          modes={['plain', other]}
          onChange={onChange}
          onUploadImage={upload.hook}
          style={WIDE}
        />
      );
      const input = sourceOf(screen);

      input.focus();
      input.setSelectionRange(7, 7);
      pasteFiles(input, [png()]);

      await screen
        .getByRole('radio', { name: other === 'wysiwyg' ? 'WYSIWYG' : 'Preview' })
        .click();
      await upload.settle('/a.png');

      // Whichever surface is showing when the URL comes back, the textarea the
      // paste arrived in is gone by then, and the image is written anyway.
      await vi.waitFor(() =>
        expect(onChange).toHaveBeenLastCalledWith('Before.![A photo](/a.png)')
      );
    }
  });

  it('writes an image where it was pasted, however the document moved meanwhile', async () => {
    for (const modes of [['plain'], ['wysiwyg']] as const) {
      const onChange = vi.fn();
      const upload = slowUpload();
      const screen = await render(
        <MawyEditor
          defaultValue="Hello world"
          modes={modes}
          onChange={onChange}
          onUploadImage={upload.hook}
        />
      );

      if (modes[0] === 'plain') {
        const input = sourceOf(screen);

        input.focus();
        input.setSelectionRange(11, 11);
        pasteFiles(input, [png()]);
        input.setSelectionRange(0, 0);
        document.execCommand('insertText', false, 'ABC ');
      } else {
        put(bodyOf(screen), 'Hello world', 11);
        pasteFiles(bodyOf(screen), [png()]);
        put(bodyOf(screen), 'Hello world', 0);
        type(bodyOf(screen), 'insertText', 'ABC ');
      }

      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('ABC Hello world'));
      await upload.settle('/a.png');

      // After `world`, which is where the caret was, rather than four characters
      // into it, which is where the offset it was pasted at has come to point.
      await vi.waitFor(() =>
        expect(onChange).toHaveBeenLastCalledWith('ABC Hello world![A photo](/a.png)')
      );
    }
  });

  it('writes two images pasted at one spot in the order they were pasted', async () => {
    const upload = slowUpload();
    const screen = await render(
      <MawyEditor defaultValue="Hello" modes={['plain']} onUploadImage={upload.hook} />
    );
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(5, 5);
    pasteFiles(input, [png('first.png')]);
    pasteFiles(input, [png('second.png')]);

    // The second answers first, and still comes out second.
    await upload.settle('/2.png', 1);
    await vi.waitFor(() => expect(input.value).toBe('Hello![second](/2.png)'));
    await upload.settle('/1.png');
    await vi.waitFor(() => expect(input.value).toBe('Hello![first](/1.png)![second](/2.png)'));
  });

  it('keeps a finished upload out of a document made read-only, and writes it after', async () => {
    for (const modes of [['plain'], ['wysiwyg']] as const) {
      const onChange = vi.fn();
      const upload = slowUpload();
      const props = {
        defaultValue: 'Saving.',
        modes,
        onChange,
        onUploadImage: upload.hook
      };
      const screen = await render(<MawyEditor {...props} />);

      if (modes[0] === 'plain') {
        const input = sourceOf(screen);

        input.focus();
        input.setSelectionRange(7, 7);
        pasteFiles(input, [png()]);
      } else {
        put(bodyOf(screen), 'Saving.', 7);
        pasteFiles(bodyOf(screen), [png()]);
      }

      // What an application does while it saves: the document it has read is
      // the one that has to stay on the screen.
      await screen.rerender(<MawyEditor {...props} readOnly />);
      await upload.settle('/a.png');
      await new Promise((done) => setTimeout(done, 50));

      expect(onChange).not.toHaveBeenCalled();
      expect(screen.container.querySelector('.mawy-editor-note')?.textContent).toBe(
        'Adding the image…'
      );

      await screen.rerender(<MawyEditor {...props} />);

      await vi.waitFor(() =>
        expect(onChange).toHaveBeenLastCalledWith('Saving.![A photo](/a.png)')
      );
      await vi.waitFor(() =>
        expect(screen.container.querySelector('.mawy-editor-note')).toBe(null)
      );
    }
  });

  it('puts a pasted image in place of what was selected', async () => {
    for (const modes of [['plain'], ['wysiwyg']] as const) {
      const onChange = vi.fn();
      const screen = await render(
        <MawyEditor
          defaultValue="Hello world"
          modes={modes}
          onChange={onChange}
          onUploadImage={async () => '/a.png'}
        />
      );

      if (modes[0] === 'plain') {
        const input = sourceOf(screen);

        input.focus();
        input.setSelectionRange(6, 11);
        pasteFiles(input, [png()]);
      } else {
        put(bodyOf(screen), 'Hello world', 6);

        const text = bodyOf(screen).querySelector('p')?.firstChild as Text;

        // Made backwards, from the end of `world` to its start, so the anchor
        // is the end of the selection rather than the start of it.
        document.getSelection()?.setBaseAndExtent(text, 11, text, 6);
        pasteFiles(bodyOf(screen), [png()]);
      }

      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('Hello ![A photo](/a.png)'));
    }
  });

  it('keeps saying an upload failed when another one finishes after it', async () => {
    const upload = slowUpload();
    const screen = await render(
      <MawyEditor defaultValue="Two." modes={['plain']} onUploadImage={upload.hook} />
    );
    const input = sourceOf(screen);
    const note = () => screen.container.querySelector('.mawy-editor-note');

    input.focus();
    input.setSelectionRange(4, 4);
    pasteFiles(input, [png('a.png')]);
    pasteFiles(input, [png('b.png')]);

    await upload.settle(null);
    await vi.waitFor(() => expect(note()?.textContent).toBe('That image could not be added.'));
    await upload.settle('/b.png');
    await vi.waitFor(() => expect(input.value).toBe('Two.![b](/b.png)'));
    await new Promise((done) => setTimeout(done, 30));

    expect(note()?.textContent).toBe('That image could not be added.');
  });

  it('writes both of two uploads that answer at the same moment', async () => {
    const upload = slowUpload();
    const screen = await render(
      <MawyEditor defaultValue="Hello" modes={['plain']} onUploadImage={upload.hook} />
    );
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(5, 5);
    pasteFiles(input, [png('first.png')]);
    pasteFiles(input, [png('second.png')]);

    await vi.waitFor(() => expect(upload.hook).toHaveBeenCalledTimes(2));
    // Both answered before the editor has drawn either.
    void upload.settle('/1.png');
    void upload.settle('/2.png', 0);

    await vi.waitFor(() => expect(input.value).toBe('Hello![first](/1.png)![second](/2.png)'));
  });

  it('writes both pictures a paste carried inline when they answer together', async () => {
    let count = 0;
    const screen = await render(
      <MawyEditor
        defaultValue="Before."
        modes={['plain']}
        onUploadImage={async () => `/up${(count += 1)}.png`}
      />
    );
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(7, 7);
    pasteFiles(input, [], {
      'text/html': `<p>A <img src="${DOT}" alt="one"> and <img src="${DOT}" alt="two"> here</p>`
    });

    await vi.waitFor(() =>
      expect(input.value).toBe('Before.A ![one](/up1.png) and ![two](/up2.png) here')
    );
  });

  it('writes nothing and counts nothing once it has been taken off the page', async () => {
    const onChange = vi.fn();
    const onUploadingChange = vi.fn();
    const upload = slowUpload();
    const screen = await render(
      <MawyEditor
        defaultValue="Hello"
        modes={['plain']}
        onChange={onChange}
        onUploadImage={upload.hook}
        onUploadingChange={onUploadingChange}
      />
    );
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(5, 5);
    pasteFiles(input, [png('a.png')]);
    pasteFiles(input, [png('b.png')]);

    await vi.waitFor(() => expect(onUploadingChange).toHaveBeenLastCalledWith(2));
    await screen.unmount();

    const said = onUploadingChange.mock.calls.length;

    await upload.settle('/a.png');
    await upload.settle('/b.png');
    await new Promise((done) => setTimeout(done, 50));

    expect(onUploadingChange).toHaveBeenLastCalledWith(0);
    expect(onUploadingChange).toHaveBeenCalledTimes(said);
    expect(onChange).not.toHaveBeenCalled();
  });

  it('keeps the caret of a source surface the reader left while the image uploaded', async () => {
    const upload = slowUpload();
    const screen = await render(
      <div>
        <MawyEditor defaultValue="Hello world" modes={['plain']} onUploadImage={upload.hook} />
        <input aria-label="Elsewhere" />
      </div>
    );
    const input = sourceOf(screen);
    const elsewhere = screen.container.querySelector('[aria-label="Elsewhere"]') as HTMLElement;

    input.focus();
    input.setSelectionRange(5, 5);
    pasteFiles(input, [png()]);
    input.setSelectionRange(8, 8);
    elsewhere.focus();

    await upload.settle('/a.png');
    await vi.waitFor(() => expect(input.value).toBe('Hello![A photo](/a.png) world'));

    // Where it was, moved along by the image, rather than at the end of the
    // document — which is where the next command or insert would have gone.
    expect(input.selectionStart).toBe(8 + '![A photo](/a.png)'.length);
    expect(document.activeElement).toBe(elsewhere);
  });

  it('leaves the focus where the reader took it while the image uploaded', async () => {
    const upload = slowUpload();
    const screen = await render(
      <div>
        <MawyEditor defaultValue="Hello" modes={['plain']} onUploadImage={upload.hook} />
        <input aria-label="Elsewhere" />
      </div>
    );
    const input = sourceOf(screen);
    const elsewhere = screen.container.querySelector(
      '[aria-label="Elsewhere"]'
    ) as HTMLInputElement;

    input.focus();
    input.setSelectionRange(5, 5);
    pasteFiles(input, [png()]);
    elsewhere.focus();

    await upload.settle('/a.png');
    await vi.waitFor(() => expect(input.value).toBe('Hello![A photo](/a.png)'));

    expect(document.activeElement).toBe(elsewhere);
  });
});

/**
 * Undo, over the document rather than over a surface.
 *
 * The source surface has the browser's own stack and the drawn one has nothing
 * — a `contenteditable` that refuses every input never gets an entry on it — so
 * both put their changes on one history of Mawy's own. What that buys, and what
 * these check, is that a step made on one surface can be taken back on the
 * other.
 */
describe('undo', () => {
  it('takes a command back on the source surface, and puts it back again', async () => {
    const screen = await render(<MawyEditor defaultValue="one two three" modes={['plain']} />);
    const input = sourceOf(screen);

    input.focus();
    input.setSelectionRange(4, 7);
    keys(input, 'b');

    await vi.waitFor(() => expect(input.value).toBe('one **two** three'));

    keys(input, 'z');

    await vi.waitFor(() => expect(input.value).toBe('one two three'));

    keys(input, 'z', true);

    await vi.waitFor(() => expect(input.value).toBe('one **two** three'));
  });

  it('takes an edit back on the drawn document', async () => {
    const screen = await render(<MawyEditor defaultValue="One two." mode="wysiwyg" />);

    put(bodyOf(screen), 'One two.', 3);
    type(bodyOf(screen), 'insertText', ' and');

    await vi.waitFor(() => expect(bodyOf(screen).textContent).toBe('One and two.'));

    keys(bodyOf(screen), 'z');

    await vi.waitFor(() => expect(bodyOf(screen).textContent).toBe('One two.'));
  });

  it('takes a rule back in one step, because the line it added closed the run', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor defaultValue="Hello" mode="wysiwyg" onChange={onChange} />
    );

    put(bodyOf(screen), 'Hello', 5);
    type(bodyOf(screen), 'insertParagraph');

    await vi.waitFor(() => expect(bodyOf(screen).children).toHaveLength(2));

    for (const character of '---') {
      const before = bodyOf(screen).innerHTML;

      type(bodyOf(screen), 'insertText', character);

      await vi.waitFor(() => expect(bodyOf(screen).innerHTML).not.toBe(before));
    }

    expect(onChange).toHaveBeenLastCalledWith('Hello\n\n---\n\n');

    keys(bodyOf(screen), 'z');

    // Back to the two dashes rather than back to before the whole run: a rule
    // writes a line ending, and a line ending closes the run behind it.
    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('Hello\n\n--'));
  });

  it('takes back on one surface what was done on the other', async () => {
    const onChange = vi.fn();
    const screen = await render(
      <MawyEditor
        defaultValue="One two."
        defaultMode="wysiwyg"
        modes={['wysiwyg', 'plain']}
        onChange={onChange}
      />
    );

    put(bodyOf(screen), 'One two.', 3);
    type(bodyOf(screen), 'insertText', ' and');

    await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('One and two.'));

    await screen.getByRole('radio', { name: 'Source' }).click();

    const input = sourceOf(screen);

    expect(input.value).toBe('One and two.');

    input.focus();
    keys(input, 'z');

    // The edit was made where there is no source to look at, and taken back
    // where there is nothing else. One history, or switching surface would step
    // back through half of what happened and then stop.
    await vi.waitFor(() => expect(input.value).toBe('One two.'));
  });

  it('has buttons for a reader with no keyboard, which say when there is nothing to do', async () => {
    for (const mode of ['plain', 'wysiwyg'] as const) {
      const onChange = vi.fn();
      const screen = await render(
        <MawyEditor defaultValue="one two" mode={mode} onChange={onChange} style={WIDE} />
      );
      const back = screen.getByRole('button', { name: 'Undo' });
      const forward = screen.getByRole('button', { name: 'Redo' });

      await expect.element(back).toBeDisabled();
      await expect.element(forward).toBeDisabled();

      if (mode === 'plain') {
        sourceOf(screen).focus();
        sourceOf(screen).setSelectionRange(4, 7);
      } else {
        put(bodyOf(screen), 'one two', 4, 7);
        await new Promise((done) => setTimeout(done, 30));
      }

      await screen.getByRole('button', { name: 'Bold' }).click();
      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('one **two**'));
      await expect.element(back).toBeEnabled();

      await back.click();
      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('one two'));
      await expect.element(back).toBeDisabled();
      await expect.element(forward).toBeEnabled();

      await forward.click();
      await vi.waitFor(() => expect(onChange).toHaveBeenLastCalledWith('one **two**'));
      await expect.element(forward).toBeDisabled();

      await screen.unmount();
    }
  });

  it('leaves a read-only document alone', async () => {
    const screen = await render(<MawyEditor defaultValue="one" modes={['plain']} readOnly />);
    const input = sourceOf(screen);

    input.focus();
    keys(input, 'z');

    await new Promise((done) => setTimeout(done, 30));

    expect(input.value).toBe('one');
  });
});
