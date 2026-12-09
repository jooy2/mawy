import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render } from 'vitest-browser-react';
import {
  MAWY_SYSTEM_FONTS,
  MAWY_WEB_FONTS,
  MawyViewer,
  type MawyCodeToken,
  type MawyDirectiveProps,
  type MawyHighlighter
} from 'mawy-react';

/**
 * The viewer, as a reader meets it.
 *
 * The parser has its own file and is tested as a tree there, so what is left
 * for this one is everything that only exists once the two are put together:
 * the empty state, the toolbar, the settings reaching the document, and the
 * places where the safety story has to survive contact with the DOM.
 */

const SAMPLE = [
  '# Title',
  '',
  'A paragraph with **strong** text and a [link](https://example.com).',
  '',
  '## Second',
  '',
  '| a | b |',
  '| - | - |',
  '| 1 | 2 |',
  '',
  '```ts',
  'const a = 1;',
  '```'
].join('\n');

/**
 * The chrome and the document, in the order they are written.
 *
 * A keyboard walks the DOM, so `toolbarPlacement` has to move the elements
 * rather than only move them on screen.
 */
const chromeOrder = (container: HTMLElement): string[] =>
  [...container.querySelectorAll('.mawy-chrome, .mawy-viewer-body')].map((element) =>
    element.classList.contains('mawy-chrome') ? 'chrome' : 'body'
  );

describe('the document', () => {
  it('renders headings, prose and a table', async () => {
    const screen = await render(<MawyViewer value={SAMPLE} />);

    await expect
      .element(screen.getByRole('heading', { name: 'Title', level: 1 }))
      .toBeInTheDocument();
    await expect.element(screen.getByRole('table')).toBeInTheDocument();
    await expect
      .element(screen.getByRole('link', { name: 'link' }))
      .toHaveAttribute('href', 'https://example.com');
  });

  it('opens a link in a new tab, and in this one when asked', async () => {
    const away = await render(<MawyViewer value={SAMPLE} />);
    const link = away.container.querySelector('.mawy-md-link') as HTMLElement;

    // A viewer is usually a piece of a page rather than the page, and in an
    // editor there is unsaved work behind that link.
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');

    const here = await render(<MawyViewer value={SAMPLE} linkTarget="self" />);
    const same = here.container.querySelector('.mawy-md-link') as HTMLElement;

    expect(same.hasAttribute('target')).toBe(false);
    expect(same.hasAttribute('rel')).toBe(false);
  });

  it('keeps a footnote and its way back in the tab they are on', async () => {
    const screen = await render(<MawyViewer value={'Words.[^a]\n\n[^a]: A note.'} />);
    const reference = screen.container.querySelector('.mawy-md-footnote-ref a') as HTMLElement;
    const back = screen.container.querySelector('.mawy-md-footnote-back') as HTMLElement;

    // Both point at this page, so `linkTarget` has nothing to say about them.
    expect(reference.hasAttribute('target')).toBe(false);
    expect(back.hasAttribute('target')).toBe(false);
  });

  it('gives every heading the id its outline links to', async () => {
    const screen = await render(<MawyViewer value={SAMPLE} />);
    const heading = screen.getByRole('heading', { name: 'Second' }).element();

    expect(heading.id).toBe('second');
  });

  /**
   * The one question a drawn document cannot answer is how something was
   * written, so the toolbar has a button that shows the Markdown instead —
   * the same pane, with the characters of the source in it, and everything
   * the toolbar says about type still saying it.
   */
  it('shows the document as the Markdown it was written in, and back again', async () => {
    const screen = await render(<MawyViewer value={SAMPLE} toolbar={['raw', 'outline', 'find']} />);
    const button = screen.getByRole('button', { name: 'Markdown source' });

    await expect.element(button).toHaveAttribute('aria-pressed', 'false');
    await button.click();
    await expect.element(button).toHaveAttribute('aria-pressed', 'true');

    const pane = screen.container.querySelector('.mawy-md') as HTMLElement;

    expect(pane.classList.contains('mawy-raw')).toBe(true);
    expect(pane.textContent).toBe(SAMPLE);
    // Nothing is drawn from the document while it is the source: no heading to
    // point an outline at, and no run of text for the find bar to mark.
    expect(screen.container.querySelectorAll('.mawy-md-heading')).toHaveLength(0);

    // Which is why the two controls that read the drawn document say so.
    await expect.element(screen.getByRole('button', { name: 'Contents' })).toBeDisabled();
    await expect.element(screen.getByRole('button', { name: 'Find' })).toBeDisabled();

    await button.click();

    await expect.element(button).toHaveAttribute('aria-pressed', 'false');
    await expect
      .element(screen.getByRole('heading', { name: 'Title', level: 1 }))
      .toBeInTheDocument();
  });

  it('gives every heading a mark that links to it, and moves it under a prefix', async () => {
    const screen = await render(<MawyViewer value={SAMPLE} />);
    const anchor = screen.container.querySelector('h2 .mawy-md-anchor') as HTMLAnchorElement;

    expect(anchor.getAttribute('href')).toBe('#second');
    expect(anchor.getAttribute('title')).toBe('Link to this heading');
    // Out of the accessibility tree, so the heading is still named by its own
    // words rather than by its own words and a link.
    expect(anchor.getAttribute('aria-hidden')).toBe('true');
    expect(screen.getByRole('heading', { name: 'Second' }).element()).toBe(anchor.parentElement);
    // And the heading's characters are still the author's own: the `#` is
    // drawn by the stylesheet rather than written into the document.
    expect(anchor.parentElement?.textContent).toBe('Second');

    const prefixed = await render(<MawyViewer value={SAMPLE} anchorPrefix="right-" />);

    expect(prefixed.container.querySelector('h2 .mawy-md-anchor')?.getAttribute('href')).toBe(
      '#right-second'
    );
  });

  it('leaves the marks out when it is told to', async () => {
    const screen = await render(<MawyViewer value={SAMPLE} headingAnchors={false} />);

    expect(screen.container.querySelectorAll('.mawy-md-anchor')).toHaveLength(0);
    // The heading still has the name a link written by hand is aimed at.
    expect(screen.container.querySelector('h2')?.id).toBe('second');
  });

  it('puts a tight list item on one line and a loose one in a paragraph', async () => {
    const tight = await render(<MawyViewer value={'- [x] done\n- [ ] not'} />);

    // A `<p>` inside a tight item is what puts a task list's checkbox on the
    // line above its own label, which is the whole reason the flag exists.
    expect(tight.container.querySelectorAll('.mawy-md-task p')).toHaveLength(0);
    expect(tight.container.querySelectorAll('input[type="checkbox"]')).toHaveLength(2);

    const loose = await render(<MawyViewer value={'- one\n\n- two'} />);

    expect(loose.container.querySelectorAll('.mawy-md-list li > p')).toHaveLength(2);

    // A loose task item's box goes inside its paragraph, in front of the words,
    // rather than in front of the paragraph, where it was a line of its own.
    const tasks = await render(<MawyViewer value={'- [x] done\n\n- [ ] not\n\n  more'} />);

    expect(tasks.container.querySelectorAll('.mawy-md-task > p:first-child > input')).toHaveLength(
      2
    );
    expect(tasks.container.querySelectorAll('.mawy-md-task > input')).toHaveLength(0);
  });

  it('reads breaks and gfm the way the parse option says', async () => {
    const screen = await render(<MawyViewer value={'a\nb'} parse={{ breaks: true }} />);

    expect(screen.container.querySelectorAll('br')).toHaveLength(1);
  });

  it('says which characters of the source each block was drawn from', async () => {
    const screen = await render(<MawyViewer value={SAMPLE} />);
    const drawn = [...screen.container.querySelectorAll('[data-mawy-range]')].map((element) => {
      const [start, end] = (element.getAttribute('data-mawy-range') ?? '').split(',');

      return SAMPLE.slice(Number(start), Number(end));
    });

    // Every element that carries one is pointing at the text it is showing,
    // which is what a preview scrolling with the source reads it for.
    expect(drawn).toContain('# Title');
    expect(drawn).toContain('## Second');
    expect(drawn).toContain('```ts\nconst a = 1;\n```');
    expect(drawn).toContain('| 1 | 2 |');
    expect(drawn).toContain('A paragraph with **strong** text and a [link](https://example.com).');
  });
});

describe('safety', () => {
  it('draws a refused link as words rather than as a control', async () => {
    const screen = await render(<MawyViewer value="[click](javascript:alert(1))" />);

    expect(screen.container.querySelector('a')).toBeNull();
    await expect.element(screen.getByText('click')).toBeInTheDocument();
  });

  it('shows raw HTML as text by default', async () => {
    const screen = await render(<MawyViewer value={'<img src=x onerror=alert(1)>'} />);

    expect(screen.container.querySelector('img')).toBeNull();
    expect(screen.container.textContent).toContain('<img src=x onerror=alert(1)>');
  });

  it('keeps the element and drops the handler when asked to sanitise', async () => {
    const screen = await render(
      <MawyViewer
        html="sanitize"
        value={'<p class="k" onclick="alert(1)">hi</p><script></script>'}
      />
    );

    const paragraph = screen.container.querySelector('.mawy-md-html p');

    expect(paragraph).not.toBeNull();
    expect(paragraph?.getAttribute('onclick')).toBeNull();
    expect(paragraph?.getAttribute('class')).toBe('k');
    expect(screen.container.querySelector('script')).toBeNull();
  });

  it('draws an underline around the words between its two tags', async () => {
    const screen = await render(
      <MawyViewer html="sanitize" value="Some <u>under</u> line." toolbar={false} />
    );

    // Each tag is a node of its own to the parser, so each used to be drawn on
    // its own: an empty `<u></u>`, the words, and an empty closing span.
    expect(screen.container.querySelector('u')?.textContent).toBe('under');
  });

  it('drops a script and everything in it, however it is wrapped', async () => {
    const screen = await render(
      <MawyViewer
        html="sanitize"
        value={'<div><script>alert(1)</script></div><nope><script>alert(2)</script></nope>'}
      />
    );

    // Not merely "no `<script>` element": an unwrapped one would put its own
    // source on the page as a line of visible text.
    expect(screen.container.querySelector('script')).toBeNull();
    expect(screen.container.textContent).not.toContain('alert(1)');
    expect(screen.container.textContent).not.toContain('alert(2)');
  });

  it('strips an attribute it does not allow, and one whose URL it will not follow', async () => {
    const screen = await render(
      <MawyViewer
        html="sanitize"
        value={'<img src="/a.png" srcset="/a.png 1x" style="position:fixed" alt="a">'}
      />
    );

    const image = screen.container.querySelector('.mawy-md-html img');

    expect(image?.getAttribute('src')).toBe('/a.png');
    expect(image?.getAttribute('alt')).toBe('a');
    expect(image?.hasAttribute('srcset')).toBe(false);
    expect(image?.hasAttribute('style')).toBe(false);
  });

  it('draws raw HTML as written only when told to', async () => {
    const screen = await render(<MawyViewer html="raw" value={'<p id="wrote">hi</p>'} />);

    expect(screen.container.querySelector('#wrote')).not.toBeNull();
  });
});

/**
 * A page carrying documents its readers wrote decides what a link and a picture
 * in them become. See `MawyLinkPolicy` and `MawyImagePolicy`.
 */
describe('links and pictures drawn some other way', () => {
  const DOCUMENT =
    'Read [the **guide**](https://example.com/guide) first.[^a]\n\n![A cat](https://example.com/cat.png)\n\n[^a]: A note.';

  it('draws a link as its words, and a picture as its description, with nothing fetched', async () => {
    const image = vi.fn(() => null);
    const screen = await render(
      <MawyViewer value={DOCUMENT} links="text" images="text" image={image} toolbar={false} />
    );
    const document_ = screen.container.querySelector('.mawy-md') as HTMLElement;

    expect(document_.textContent).toContain('Read the guide first.');
    expect(document_.querySelector('.mawy-md-link-text strong')?.textContent).toBe('guide');
    expect(document_.querySelector('.mawy-md-image-text')?.textContent).toBe('A cat');
    expect(document_.querySelector('a[href^="https://"]')).toBeNull();
    expect(document_.querySelector('img')).toBeNull();
    expect(image).not.toHaveBeenCalled();
    // The footnote's number and the way back from it are this library's own.
    expect(document_.querySelector('.mawy-md-footnote-ref a')).not.toBeNull();
  });

  it('draws them as the characters they were written with', async () => {
    const screen = await render(
      <MawyViewer value={DOCUMENT} links="source" images="source" toolbar={false} />
    );
    const sources = [...screen.container.querySelectorAll('.mawy-md .mawy-md-source')].map(
      (each) => each.textContent
    );

    expect(sources).toEqual([
      '[the **guide**](https://example.com/guide)',
      '![A cat](https://example.com/cat.png)'
    ]);
    expect(screen.container.querySelector('.mawy-md a[href^="https://"]')).toBeNull();
    expect(screen.container.querySelector('.mawy-md img')).toBeNull();
  });

  it('draws nothing of them at all', async () => {
    const screen = await render(
      <MawyViewer value={DOCUMENT} links="hide" images="hide" toolbar={false} />
    );
    const said = screen.container.querySelector('.mawy-md')?.textContent ?? '';

    expect(said).toContain('Read  first.');
    expect(said).not.toContain('guide');
    expect(said).not.toContain('A cat');
    expect(screen.container.querySelector('.mawy-md img')).toBeNull();
    expect(screen.container.querySelector('.mawy-md-footnote-ref a')).not.toBeNull();
  });

  it('gives a link and a picture in sanitised markup the same answers', async () => {
    const markup =
      '<p><a href="/x" onclick="alert(1)">in <b>bold</b></a> and <img src="/a.png" alt="a picture"></p>';
    const drawn = async (policy: 'text' | 'source' | 'hide') => {
      const screen = await render(
        <MawyViewer html="sanitize" value={markup} links={policy} images={policy} toolbar={false} />
      );
      const html = screen.container.querySelector('.mawy-md-html') as HTMLElement;

      await vi.waitFor(() => expect(html.querySelector('p')).not.toBeNull());

      return html;
    };

    const text = await drawn('text');

    expect(text.querySelector('a')).toBeNull();
    expect(text.querySelector('img')).toBeNull();
    expect(text.querySelector('.mawy-md-link-text b')?.textContent).toBe('bold');
    expect(text.querySelector('.mawy-md-image-text')?.textContent).toBe('a picture');

    const source = await drawn('source');

    expect(source.querySelector('a')).toBeNull();
    expect([...source.querySelectorAll('.mawy-md-source')].map((each) => each.textContent)).toEqual(
      ['<a href="/x" onclick="alert(1)">in <b>bold</b></a>', '<img src="/a.png" alt="a picture">']
    );

    const hide = await drawn('hide');

    expect(hide.querySelector('a')).toBeNull();
    expect(hide.querySelector('img')).toBeNull();
    expect(hide.textContent).toBe(' and ');
  });

  it('leaves an anchor with nowhere to go, which is a place rather than a link', async () => {
    const screen = await render(
      <MawyViewer html="sanitize" value={'<p><a name="here">Here</a></p>'} links="hide" />
    );

    await vi.waitFor(() =>
      expect(screen.container.querySelector('.mawy-md-html a')?.textContent).toBe('Here')
    );
  });

  it('finds what is drawn, and nothing that is not', async () => {
    const field = (screen: { container: HTMLElement }) =>
      screen.container.querySelector('.mawy-find-input') as HTMLInputElement;
    const search = async (screen: { container: HTMLElement }, query: string) => {
      (screen.container.querySelector('button[data-mawy-tip="Find"]') as HTMLButtonElement).click();
      await vi.waitFor(() => expect(field(screen)).not.toBe(null));

      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;

      setter?.call(field(screen), query);
      field(screen).dispatchEvent(new Event('input', { bubbles: true }));
    };
    const count = (screen: { container: HTMLElement }) =>
      screen.container.querySelector('.mawy-find-count')?.textContent;

    const hidden = await render(<MawyViewer value={DOCUMENT} links="hide" images="hide" />);

    await search(hidden, 'guide');
    await vi.waitFor(() => expect(count(hidden)).toBe('No matches'));

    const source = await render(<MawyViewer value={DOCUMENT} links="source" images="text" />);

    await search(source, 'example.com');
    await vi.waitFor(() => expect(count(source)).toBe('1 of 1'));
    expect(source.container.querySelector('.mawy-find-hit')?.closest('.mawy-md-source')).not.toBe(
      null
    );

    const text = await render(<MawyViewer value={DOCUMENT} images="text" />);

    await search(text, 'cat');
    await vi.waitFor(() => expect(count(text)).toBe('1 of 1'));
    expect(text.container.querySelector('.mawy-find-hit')?.closest('.mawy-md-image-text')).not.toBe(
      null
    );
  });
});

/**
 * Two viewers on one page both give their own `# Introduction` the anchor
 * `introduction`, and two elements with one `id` is a link that lands on
 * whichever the browser met first.
 */
describe('anchors', () => {
  const SOURCE = '# Introduction\n\nSee [below](#introduction).[^a]\n\n[^a]: A note.';

  it("gives a heading the author's own word by default", async () => {
    const screen = await render(<MawyViewer value={SOURCE} />);

    expect(screen.container.querySelector('h1')?.id).toBe('introduction');
    expect(screen.container.querySelector('.mawy-md-link')?.getAttribute('href')).toBe(
      '#introduction'
    );
    expect(screen.container.querySelector('.mawy-md-footnotes li')?.id).toBe('mawy-fn-a');
  });

  it('puts every name it gives under a prefix when it is given one', async () => {
    const screen = await render(<MawyViewer value={SOURCE} anchorPrefix="right-" />);

    expect(screen.container.querySelector('h1')?.id).toBe('right-introduction');
    // The document's own link moves with it, or a document stops being able to
    // link to itself.
    expect(screen.container.querySelector('.mawy-md-link')?.getAttribute('href')).toBe(
      '#right-introduction'
    );
    expect(screen.container.querySelector('.mawy-md-footnotes li')?.id).toBe('right-mawy-fn-a');
    expect(screen.container.querySelector('.mawy-md-footnote-ref a')?.getAttribute('href')).toBe(
      '#right-mawy-fn-a'
    );
  });

  it('leaves a link to anywhere else exactly as it was written', async () => {
    const screen = await render(
      <MawyViewer value="[out](https://example.com/#introduction)" anchorPrefix="right-" />
    );

    expect(screen.container.querySelector('.mawy-md-link')?.getAttribute('href')).toBe(
      'https://example.com/#introduction'
    );
  });

  it('still finds the heading the outline asks for', async () => {
    const screen = await render(
      <MawyViewer value={SOURCE} anchorPrefix="right-" toolbar={['outline']} />
    );

    await screen.getByRole('button', { name: 'Contents' }).click();

    const entry = screen.container.querySelector('.mawy-outline-link') as HTMLElement;

    entry.click();

    // The focus is what says it found the heading rather than gave up: moving
    // the page is only half of following an outline entry, and the panel would
    // mark this one anyway because it is the one at the top.
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(screen.container.querySelector('h1'))
    );
  });

  /**
   * The address an outline entry writes, and the one it answers. A reader who
   * followed an entry has something to copy, and what they copied is somewhere
   * whoever opens it lands — which the browser cannot do on its own, because
   * the document is drawn after it has looked for the name and found nothing.
   */
  it('puts the heading in the address, and goes to a heading the address names', async () => {
    const was = window.location.hash;
    const LONG = `# One\n\n${'Words. '.repeat(200)}\n\n## Two\n\nMore.`;

    try {
      const screen = await render(<MawyViewer value={LONG} toolbar={['outline']} />);

      await screen.getByRole('button', { name: 'Contents' }).click();
      (screen.container.querySelectorAll('.mawy-outline-link')[1] as HTMLElement).click();

      await vi.waitFor(() => expect(window.location.hash).toBe('#two'));
      await screen.unmount();

      // And a viewer opened at that address goes there on its own, which the
      // browser cannot: it looked for `two` before this document was drawn.
      // The scrolling is the page's — this file draws without the stylesheet,
      // so there is no box with an overflow to move — and what is checked here
      // is that the viewer asked for it, of the heading the address named.
      const asked: Element[] = [];
      const was_ = Element.prototype.scrollIntoView;

      Element.prototype.scrollIntoView = function into(this: Element, ...rest: unknown[]) {
        asked.push(this);

        return (was_ as (...args: unknown[]) => void).apply(this, rest);
      } as typeof was_;

      try {
        const again = await render(<MawyViewer value={LONG} style={{ height: '20rem' }} />);
        const heading = again.container.querySelector('h2.mawy-md-heading');

        await vi.waitFor(() => expect(asked).toContain(heading));
        expect(document.activeElement).toBe(heading);
        await again.unmount();
      } finally {
        Element.prototype.scrollIntoView = was_;
      }

      // Not where the address is the application's to write.
      window.history.replaceState(null, '', '#one');

      const quiet = await render(
        <MawyViewer value={LONG} toolbar={['outline']} headingAnchors={false} />
      );

      await quiet.getByRole('button', { name: 'Contents' }).click();
      (quiet.container.querySelectorAll('.mawy-outline-link')[1] as HTMLElement).click();

      // It still goes to the heading, and says nothing about it in the address.
      await vi.waitFor(() =>
        expect(document.activeElement).toBe(quiet.container.querySelector('h2.mawy-md-heading'))
      );
      expect(window.location.hash).toBe('#one');
    } finally {
      window.history.replaceState(null, '', was || window.location.pathname);
    }
  });
});

/**
 * A picture the document points at, and who fetches it.
 *
 * Which URLs an application is willing to reach for is not a viewer's decision
 * to make — a document from somewhere else has somebody else's URLs in it, and
 * fetching them all without asking tells whoever wrote them which documents are
 * being read.
 */
describe('images', () => {
  it('writes an `img` on its own, with what the document said about it', async () => {
    const screen = await render(<MawyViewer value={'![a cat](/c.png "Mine")'} />);
    const image = screen.container.querySelector('img') as HTMLImageElement;

    expect(image.getAttribute('src')).toBe('/c.png');
    expect(image.getAttribute('alt')).toBe('a cat');
    expect(image.getAttribute('title')).toBe('Mine');
  });

  it('draws a picture that could not be fetched as a box with its description', async () => {
    const screen = await render(
      <MawyViewer value={'Before ![a missing map](/no-such-picture.png) after.'} />
    );
    const image = () => screen.container.querySelector('img') as HTMLImageElement;

    await vi.waitFor(() => expect(image()).toHaveAttribute('data-mawy-broken'));
    // Still the picture it was, named the same and with the address it was
    // given, and the stand-in drawn through `srcset`. See `Picture`.
    expect(image().getAttribute('alt')).toBe('a missing map');
    expect(image().getAttribute('src')).toBe('/no-such-picture.png');
    expect(decodeURIComponent(image().getAttribute('srcset') ?? '')).toContain('a missing map');
    await vi.waitFor(() => expect(image().currentSrc).toMatch(/^data:image\/svg\+xml,/));
  });

  it('hands the picture over where the application says how to draw one', async () => {
    const asked: { src: string; alt: string; title: string | null; first: boolean }[] = [];
    const Mine = (props: { src: string; alt: string; title: string | null; first: boolean }) => {
      asked.push(props);

      return <span data-mine={props.src}>{props.alt}</span>;
    };

    const screen = await render(<MawyViewer value={'![a cat](/c.png "Mine")'} image={Mine} />);

    expect(asked).toEqual([{ src: '/c.png', alt: 'a cat', title: 'Mine', first: true }]);
    expect(screen.container.querySelector('[data-mine="/c.png"]')).not.toBeNull();
    // And nothing was fetched behind its back.
    expect(screen.container.querySelector('img')).toBeNull();
  });

  /**
   * A page is measured on how long its largest piece of content takes to
   * arrive, and on a document that opens with a picture that picture is
   * usually it. See `MawyImageProps.first`.
   */
  it('fetches the first picture with the page and the rest when they are reached', async () => {
    const screen = await render(
      <MawyViewer value={'![one](/1.png)\n\nWords.\n\n![two](/2.png)\n\n![three](/3.png)'} />
    );
    const images = [...screen.container.querySelectorAll('img')];

    expect(images.map((image) => image.getAttribute('loading'))).toEqual(['eager', 'lazy', 'lazy']);
    expect(images[0].getAttribute('fetchPriority')).toBe('high');
    expect(images[1].getAttribute('fetchPriority')).toBeNull();
  });

  it('finds the first picture wherever in the document it was written', async () => {
    const screen = await render(
      <MawyViewer value={'| a |\n| --- |\n| ![in a cell](/1.png) |\n\n![after](/2.png)'} />
    );
    const images = [...screen.container.querySelectorAll('img')];

    expect(images.map((image) => image.getAttribute('loading'))).toEqual(['eager', 'lazy']);
  });

  it('says which picture is first to the component drawing them', async () => {
    const asked: boolean[] = [];
    const Mine = ({ alt, first }: { alt: string; first: boolean }) => {
      asked.push(first);

      return <span>{alt}</span>;
    };

    await render(<MawyViewer value={'![one](/1.png) ![two](/2.png)'} image={Mine} />);

    expect(asked).toEqual([true, false]);
  });

  it('draws the headings from the level it was given', async () => {
    const screen = await render(<MawyViewer value={'# One\n\n## Two'} headingBase={3} />);

    expect(screen.container.querySelector('h3')?.textContent).toBe('One');
    expect(screen.container.querySelector('h4')?.textContent).toBe('Two');
    // The outline is indented from the shallowest heading, so it does not move.
    expect(screen.container.querySelector('h1')).toBeNull();
  });

  it('declares what the application says about a link, on top of what it said', async () => {
    const screen = await render(
      <MawyViewer
        value={'[out](https://example.com) [in](/a)'}
        linkRel={(href) => (href.startsWith('/') ? null : 'nofollow ugc')}
      />
    );
    const links = [...screen.container.querySelectorAll('.mawy-md-link')];

    expect(links.map((link) => link.getAttribute('rel'))).toEqual([
      'noopener noreferrer nofollow ugc',
      'noopener noreferrer'
    ]);
  });

  /**
   * What `floating` does is mostly colour and shape, which the stylesheet owns
   * and a component test is the wrong tool for. What this can say is the two
   * things that are structure: the attributes the stylesheet keys off, and the
   * chrome moving to the other end of the DOM rather than being moved there by
   * CSS — a keyboard walks the DOM, so the order it is written in has to be the
   * order it is read in.
   */
  it('says which frame it is and which end the toolbar is at', async () => {
    const screen = await render(<MawyViewer value="# One" />);
    const root = screen.container.querySelector('.mawy-root');

    expect(root?.getAttribute('data-mawy-frame')).toBe('box');
    expect(root?.getAttribute('data-mawy-toolbar')).toBe('top');
  });

  it('writes the chrome before the document where the toolbar is at the top', async () => {
    const screen = await render(<MawyViewer value="# One" toolbarPlacement="top" />);

    expect(chromeOrder(screen.container)).toEqual(['chrome', 'body']);
  });

  it('writes the chrome after the document where the toolbar is at the bottom', async () => {
    const screen = await render(<MawyViewer value="# One" toolbarPlacement="bottom" />);

    expect(chromeOrder(screen.container)).toEqual(['body', 'chrome']);
    expect(screen.container.querySelector('.mawy-root')?.getAttribute('data-mawy-toolbar')).toBe(
      'bottom'
    );
  });

  /**
   * The outline is a column beside the document, not chrome, so a floating
   * group must not reach across it — a bar over a list of headings is a bar
   * over something it has nothing to do with.
   */
  it('hangs a floating group from the document rather than from the viewer', async () => {
    const screen = await render(
      <MawyViewer value={'# One\n\n## Two'} frame="floating" toolbar={['outline']} />
    );

    await screen.getByRole('button', { name: 'Contents' }).click();

    const chrome = screen.container.querySelector('.mawy-chrome');

    expect(screen.container.querySelector('.mawy-outline')).not.toBeNull();
    expect(chrome?.closest('.mawy-viewer-pane')).not.toBeNull();
    // Which is a sibling of the outline rather than a parent of it.
    expect(chrome?.closest('.mawy-outline')).toBeNull();
  });

  it('leaves a boxed group outside the body entirely', async () => {
    const screen = await render(<MawyViewer value="# One" toolbar={['outline']} />);
    const chrome = screen.container.querySelector('.mawy-chrome');

    expect(chrome?.closest('.mawy-viewer-body')).toBeNull();
  });

  it('keeps the toolbar and the find bar together in one group', async () => {
    const screen = await render(<MawyViewer value="# One" frame="floating" />);
    const chrome = screen.container.querySelector('.mawy-chrome');

    expect(chrome?.querySelector('[role="toolbar"]')).not.toBeNull();
    expect(screen.container.querySelector('.mawy-root')?.getAttribute('data-mawy-frame')).toBe(
      'floating'
    );
  });

  it('draws no chrome at all where there is neither a toolbar nor a find bar', async () => {
    const screen = await render(<MawyViewer value="# One" toolbar={false} frame="floating" />);

    // An empty box with a padding would be a strip of nothing over the
    // document, and the room the stylesheet keeps for a floating bar is kept
    // for a bar that is there.
    expect(screen.container.querySelector('.mawy-chrome')).toBeNull();
  });

  it('never hands over a URL the scheme allowlist refused', async () => {
    const asked: string[] = [];
    const Mine = ({ src }: { src: string }) => {
      asked.push(src);

      return <span />;
    };

    const screen = await render(<MawyViewer value="![a cat](javascript:alert(1))" image={Mine} />);

    expect(asked).toEqual([]);
    await expect.element(screen.getByText('a cat')).toBeInTheDocument();
  });
});

describe('with no document', () => {
  it('offers to open a file', async () => {
    const screen = await render(<MawyViewer />);

    await expect.element(screen.getByRole('button', { name: 'Choose a file' })).toBeInTheDocument();
  });

  it('opens a file that is dropped on it', async () => {
    const onValueChange = vi.fn();
    const screen = await render(<MawyViewer onValueChange={onValueChange} />);
    const root = screen.container.querySelector('.mawy-viewer') as HTMLElement;

    const transfer = new DataTransfer();
    transfer.items.add(new File(['# Dropped'], 'note.md', { type: 'text/markdown' }));
    root.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true }));

    await expect.element(screen.getByRole('heading', { name: 'Dropped' })).toBeInTheDocument();
    expect(onValueChange).toHaveBeenCalledWith('# Dropped', expect.any(File));
  });

  it('leaves a controlled document to the application', async () => {
    const onValueChange = vi.fn();
    const screen = await render(<MawyViewer value="# Kept" onValueChange={onValueChange} />);
    const root = screen.container.querySelector('.mawy-viewer') as HTMLElement;

    const transfer = new DataTransfer();
    transfer.items.add(new File(['# Dropped'], 'note.md'));
    root.dispatchEvent(new DragEvent('drop', { dataTransfer: transfer, bubbles: true }));

    // `fileDrop` defaults to off when the value is the application's, so the
    // drop does nothing at all — not even a callback.
    await expect.element(screen.getByRole('heading', { name: 'Kept' })).toBeInTheDocument();
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it('renders whatever the application would rather show instead', async () => {
    const screen = await render(<MawyViewer empty={<p>Nothing here</p>} />);

    await expect.element(screen.getByText('Nothing here')).toBeInTheDocument();
  });

  it('offers nothing to open when a file opened here would go nowhere', async () => {
    const screen = await render(<MawyViewer value="" toolbar={['open']} />);

    // The document is the application's and there is no `onValueChange`, so a
    // chosen file has nothing to become. A control that cannot do what it says
    // is worse than no control — this is what the editor's preview of an empty
    // document was drawing.
    await expect.element(screen.getByText('Nothing to show yet.')).toBeInTheDocument();
    expect(screen.container.querySelector('.mawy-empty-action')).toBeNull();
    expect(screen.getByRole('button', { name: 'Open a file' }).element()).toBeDisabled();
  });
});

describe('the toolbar', () => {
  it('draws every control by default, and none when turned off', async () => {
    const all = await render(<MawyViewer value={SAMPLE} />);

    await expect.element(all.getByRole('toolbar')).toBeInTheDocument();
    expect(all.container.querySelectorAll('.mawy-toolbar-controls .mawy-button')).toHaveLength(11);

    const none = await render(<MawyViewer value={SAMPLE} toolbar={false} />);

    expect(none.container.querySelector('.mawy-toolbar')).toBeNull();
  });

  it('draws exactly the controls it was given, in that order', async () => {
    const screen = await render(<MawyViewer value={SAMPLE} toolbar={['colorScheme', 'copy']} />);
    const labels = [
      ...screen.container.querySelectorAll('.mawy-toolbar-controls .mawy-button')
    ].map((button) => button.getAttribute('aria-label'));

    expect(labels).toEqual(['Theme', 'Copy the Markdown']);
  });

  it('speaks the locale it was given', async () => {
    const screen = await render(<MawyViewer value={SAMPLE} locale="ko" toolbar={['outline']} />);

    await expect.element(screen.getByRole('button', { name: '목차' })).toBeInTheDocument();
  });

  it('says what the application tells it to, and the locale says the rest', async () => {
    const screen = await render(
      <MawyViewer
        value={SAMPLE}
        locale="en"
        strings={{ lang: 'de', outline: 'Inhalt' }}
        toolbar={['outline', 'copy']}
      />
    );

    await expect.element(screen.getByRole('button', { name: 'Inhalt' })).toBeInTheDocument();
    await expect
      .element(screen.getByRole('button', { name: 'Copy the Markdown' }))
      .toBeInTheDocument();
    expect(screen.container.querySelector('.mawy-toolbar')?.getAttribute('lang')).toBe('de');
  });

  it('is one tab stop, with the arrows moving inside it', async () => {
    const screen = await render(
      <MawyViewer value={SAMPLE} toolbar={['colorScheme', 'outline', 'copy']} />
    );
    const buttons = [
      ...screen.container.querySelectorAll<HTMLButtonElement>('.mawy-toolbar-controls .mawy-button')
    ];

    expect(buttons.map((button) => button.tabIndex)).toEqual([0, -1, -1]);

    buttons[0].focus();
    buttons[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));

    expect(document.activeElement).toBe(buttons[1]);
  });

  it('changes the theme through its menu, and shuts it again', async () => {
    const screen = await render(<MawyViewer value={SAMPLE} toolbar={['colorScheme']} />);
    const root = screen.container.querySelector('.mawy-viewer') as HTMLElement;

    expect(root.dataset.mawyColorScheme).toBe('system');

    await screen.getByRole('button', { name: 'Theme' }).click();
    await screen.getByRole('radio', { name: 'Dark' }).click();

    expect(root.dataset.mawyColorScheme).toBe('dark');
    // Picking one is the end of what the panel was opened for, and a panel
    // still standing over the thing it has just changed is a panel hiding the
    // answer to the question it was asked.
    await expect.element(screen.getByRole('group')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Theme' }).element());
  });

  it('keeps a menu open while a slider inside it is being moved', async () => {
    const screen = await render(<MawyViewer value={SAMPLE} toolbar={['fontSize']} />);

    await screen.getByRole('button', { name: 'Text size' }).click();

    const slider = screen.getByRole('slider').element() as HTMLInputElement;

    slider.value = '21';
    slider.dispatchEvent(new Event('input', { bubbles: true }));

    // A size is arrived at by moving it, and a panel that shut on the first
    // step would have to be reopened for the second.
    await expect.element(screen.getByRole('group')).toBeInTheDocument();
  });

  it('sets the document type from the typography controls', async () => {
    const onTypographyChange = vi.fn();
    const screen = await render(
      <MawyViewer value={SAMPLE} toolbar={['fontFamily']} onTypographyChange={onTypographyChange} />
    );
    const root = screen.container.querySelector('.mawy-viewer') as HTMLElement;

    await screen.getByRole('button', { name: 'Typeface' }).click();
    await screen.getByRole('radio', { name: 'Serif', exact: true }).click();

    expect(root.style.getPropertyValue('--mawy-doc-font')).toBe('var(--mawy-font-serif)');
    expect(onTypographyChange).toHaveBeenCalledWith(
      expect.objectContaining({ fontFamily: 'serif' })
    );
  });

  it('starts from the typography it was given', async () => {
    const screen = await render(<MawyViewer value={SAMPLE} defaultTypography={{ fontSize: 21 }} />);
    const root = screen.container.querySelector('.mawy-viewer') as HTMLElement;

    expect(root.style.getPropertyValue('--mawy-doc-size')).toBe('21px');
    // Everything left out keeps its default rather than being dropped.
    expect(root.style.getPropertyValue('--mawy-doc-line-height')).toBe('1.7');
  });

  it('shuts a menu on Escape', async () => {
    const screen = await render(<MawyViewer value={SAMPLE} toolbar={['colorScheme']} />);

    await screen.getByRole('button', { name: 'Theme' }).click();
    await expect.element(screen.getByRole('group')).toBeInTheDocument();

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    await expect.element(screen.getByRole('group')).not.toBeInTheDocument();
  });
});

/**
 * Finding, in a document rather than in its source.
 *
 * What is searched is what the page draws — `text` inside a `**strong**` is
 * found by looking for `text`, not by looking for the asterisks — which is the
 * whole difference between this bar and the editor's.
 */
describe('finding', () => {
  const findField = (screen: { container: HTMLElement }) =>
    screen.container.querySelector('.mawy-find-input') as HTMLInputElement;

  /** Typed into rather than assigned to. See the editor's tests. */
  const type = (field: HTMLInputElement, text: string) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;

    setter?.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  };

  const open = async (screen: { container: HTMLElement }) => {
    (screen.container.querySelector('button[data-mawy-tip="Find"]') as HTMLButtonElement).click();

    await vi.waitFor(() => expect(screen.container.querySelector('.mawy-find')).not.toBe(null));
  };

  it('marks every match in the drawn text, and the one it is on apart', async () => {
    const screen = await render(<MawyViewer value={SAMPLE} />);

    await open(screen);

    type(findField(screen), 'a');

    await vi.waitFor(() => {
      const hits = screen.container.querySelectorAll('.mawy-md .mawy-find-hit');

      expect(hits.length).toBeGreaterThan(1);
      expect([...hits].filter((hit) => hit.hasAttribute('data-mawy-current')).length).toBe(1);
    });
  });

  it('finds a word the markup had split the source of', async () => {
    const screen = await render(<MawyViewer value="A **strong** word." />);

    await open(screen);

    type(findField(screen), 'strong');

    // One match, inside the `<strong>` rather than beside the asterisks that
    // are not on the page at all.
    await vi.waitFor(() => {
      const hits = screen.container.querySelectorAll('.mawy-md .mawy-find-hit');

      expect(hits.length).toBe(1);
      expect(hits[0].closest('strong')).not.toBe(null);
    });

    expect(screen.container.querySelector('.mawy-find-count')?.textContent).toBe('1 of 1');
  });

  it('does not find the markup itself', async () => {
    const screen = await render(<MawyViewer value="A **strong** word." />);

    await open(screen);

    type(findField(screen), '**');

    await vi.waitFor(() =>
      expect(screen.container.querySelector('.mawy-find-count')?.textContent).toBe('No matches')
    );
  });

  it('steps on Enter, keeping the keyboard in the field', async () => {
    const screen = await render(<MawyViewer value="one two one two one" />);

    await open(screen);

    const field = findField(screen);

    type(field, 'one');

    await vi.waitFor(() =>
      expect(screen.container.querySelector('.mawy-find-count')?.textContent).toBe('1 of 3')
    );

    field.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    );

    await vi.waitFor(() =>
      expect(screen.container.querySelector('.mawy-find-count')?.textContent).toBe('2 of 3')
    );

    expect(document.activeElement).toBe(field);
  });

  it('offers nothing to replace with', async () => {
    const screen = await render(<MawyViewer value={SAMPLE} />);

    await open(screen);

    // One row and one field: a viewer has nothing to put anything in place of.
    expect(screen.container.querySelectorAll('.mawy-find-row').length).toBe(1);
  });

  it('opens on the shortcut, and not where the toolbar left it out', async () => {
    const screen = await render(<MawyViewer value={SAMPLE} />);
    const scroll = screen.container.querySelector('.mawy-viewer-scroll') as HTMLElement;

    scroll.focus();
    scroll.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true })
    );

    await vi.waitFor(() => expect(screen.container.querySelector('.mawy-find')).not.toBe(null));

    const without = await render(<MawyViewer value={SAMPLE} toolbar={['copy']} />);
    const quiet = without.container.querySelector('.mawy-viewer-scroll') as HTMLElement;

    quiet.focus();
    quiet.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'f', metaKey: true, bubbles: true, cancelable: true })
    );

    expect(without.container.querySelector('.mawy-find')).toBe(null);
  });
});

describe('typefaces', () => {
  const links = () => [...document.querySelectorAll('link[data-mawy-font]')];

  // Which quote goes around a family name is the browser's to choose, and the
  // three do not agree: WebKit rewrites `'` as `"` on the way back out of a
  // custom property, and Firefox keeps the quotes that Chromium and WebKit drop
  // off a `font-family`. The stack is what is being checked, not the
  // punctuation, so the punctuation goes.
  const unquoted = (value: string) => value.replace(/['"]/g, '');

  it('offers the three the machine already has, and fetches nothing', async () => {
    const before = links().length;
    const screen = await render(<MawyViewer value={SAMPLE} toolbar={['fontFamily']} />);

    await screen.getByRole('button', { name: 'Typeface' }).click();

    const options = [...screen.container.querySelectorAll('[role="radio"]')].map(
      (option) => option.textContent
    );

    expect(options).toEqual(['Sans serif', 'Serif', 'Monospace']);
    // The default list is the whole of the privacy story: no `href`, no request.
    expect(MAWY_SYSTEM_FONTS.some((font) => font.href)).toBe(false);
    expect(links()).toHaveLength(before);
  });

  it('lists the fonts it was given, and sets the document in the one chosen', async () => {
    const fonts = [{ id: 'sans' }, { id: 'quire', label: 'Quire', stack: "'Quire', serif" }];
    const screen = await render(
      <MawyViewer value={SAMPLE} toolbar={['fontFamily']} fonts={fonts} />
    );
    const root = screen.container.querySelector('.mawy-viewer') as HTMLElement;

    await screen.getByRole('button', { name: 'Typeface' }).click();
    await screen.getByRole('radio', { name: 'Quire' }).click();

    expect(unquoted(root.style.getPropertyValue('--mawy-doc-font'))).toBe('Quire, serif');
  });

  it('shows every name in its own face', async () => {
    const fonts = [{ id: 'quire', label: 'Quire', stack: "'Quire', serif" }];
    const screen = await render(
      <MawyViewer value={SAMPLE} toolbar={['fontFamily']} fonts={fonts} />
    );

    await screen.getByRole('button', { name: 'Typeface' }).click();

    const option = screen.container.querySelector('[role="radio"]') as HTMLElement;

    expect(unquoted(option.style.fontFamily)).toBe('Quire, serif');
  });

  it('fetches a web font once the document is set in it', async () => {
    const href = 'data:text/css,/* chosen */';
    const fonts = [{ id: 'chosen', label: 'Chosen', stack: "'Chosen'", href }];

    expect(links().some((link) => link.getAttribute('href') === href)).toBe(false);

    await render(
      <MawyViewer
        value={SAMPLE}
        toolbar={false}
        fonts={fonts}
        defaultTypography={{ fontFamily: 'chosen' }}
      />
    );

    expect(links().filter((link) => link.getAttribute('href') === href)).toHaveLength(1);
  });

  it('fetches the rest only when the menu that shows them is opened', async () => {
    const href = 'data:text/css,/* offered */';
    const fonts = [{ id: 'sans' }, { id: 'offered', label: 'Offered', stack: "'Offered'", href }];
    const screen = await render(
      <MawyViewer value={SAMPLE} toolbar={['fontFamily']} fonts={fonts} />
    );

    // Offered but not chosen: a reader who never opens the menu never asks.
    expect(links().some((link) => link.getAttribute('href') === href)).toBe(false);

    await screen.getByRole('button', { name: 'Typeface' }).click();

    expect(links().filter((link) => link.getAttribute('href') === href)).toHaveLength(1);
  });

  it('asks for a font without telling its host which page wanted it', async () => {
    const href = 'data:text/css,/* private */';
    const fonts = [{ id: 'private', label: 'Private', stack: "'Private'", href }];

    await render(
      <MawyViewer value={SAMPLE} fonts={fonts} typography={{ fontFamily: 'private' }} />
    );

    const link = links().find((each) => each.getAttribute('href') === href);

    // Which page a reader has open is the reader's business, and a font host
    // needs none of it to answer with a stylesheet.
    expect(link?.getAttribute('referrerpolicy')).toBe('no-referrer');
  });

  it('falls back to the first font offered when the chosen one is not on the list', async () => {
    const fonts = [{ id: 'quire', label: 'Quire', stack: "'Quire', serif" }];
    const screen = await render(
      <MawyViewer value={SAMPLE} fonts={fonts} defaultTypography={{ fontFamily: 'gone' }} />
    );
    const root = screen.container.querySelector('.mawy-viewer') as HTMLElement;

    expect(unquoted(root.style.getPropertyValue('--mawy-doc-font'))).toBe('Quire, serif');
  });

  it('ships a catalogue that is all open-licensed and all over https', () => {
    expect(MAWY_WEB_FONTS.length).toBeGreaterThan(8);

    for (const font of MAWY_WEB_FONTS) {
      expect(font.label, `${font.id} has a label`).toBeTruthy();
      expect(font.stack, `${font.id} has a stack`).toBeTruthy();
      expect(font.href, `${font.id} has an href`).toMatch(/^https:\/\//);
    }

    // Ids are what `fontFamily` is set to, so two the same is one unreachable.
    const ids = MAWY_WEB_FONTS.map((font) => font.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('copying', () => {
  it('puts the Markdown source on the clipboard, not the rendering', async () => {
    const written: string[] = [];
    const clipboard = navigator.clipboard;

    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: (text: string) => {
          written.push(text);

          return Promise.resolve();
        }
      }
    });

    try {
      const screen = await render(<MawyViewer value="# Title" toolbar={['copy']} />);

      await screen.getByRole('button', { name: 'Copy the Markdown' }).click();
      await expect.element(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
      expect(written).toEqual(['# Title']);
    } finally {
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
    }
  });

  it('has nothing to copy when there is no document', async () => {
    const screen = await render(<MawyViewer toolbar={['copy']} />);

    await expect.element(screen.getByRole('button', { name: 'Copy the Markdown' })).toBeDisabled();
  });
});

/**
 * The box a code block is drawn in, which is a tab stop so a keyboard can reach
 * the right-hand end of code that scrolls sideways.
 */
describe('a code block', () => {
  it("says the pointer put the focus in it, so the ring stays the keyboard's", async () => {
    const screen = await render(<MawyViewer value={SAMPLE} toolbar={false} />);
    const box = screen.container.querySelector('pre') as HTMLElement;

    expect(box.tabIndex).toBe(0);
    expect(box.hasAttribute('data-mawy-pointer')).toBe(false);

    box.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));

    expect(box.hasAttribute('data-mawy-pointer')).toBe(true);

    // And leaving takes it off, so a `Tab` back into the block is a keyboard
    // arriving and draws the ring.
    box.focus();
    box.blur();

    expect(box.hasAttribute('data-mawy-pointer')).toBe(false);
  });
});

/**
 * Footnotes, which are the one thing on the page whose place is the renderer's
 * decision rather than the document's: a footnote is written wherever it suited
 * the author and read at the bottom.
 */
describe('footnotes', () => {
  const NOTED = [
    'A sentence.[^one] Another.[^two] The first again.[^one]',
    '',
    '[^one]: The first note.',
    '',
    '[^two]: The second note.'
  ].join('\n');

  it('draws the mentions as numbers and the notes underneath', async () => {
    const screen = await render(<MawyViewer value={NOTED} toolbar={false} />);
    const marks = [...screen.container.querySelectorAll('.mawy-md-footnote-ref')];

    expect(marks.map((mark) => mark.textContent)).toEqual(['1', '2', '1']);
    expect(
      [...screen.container.querySelectorAll('.mawy-md-footnotes li p')].map(
        (note) => note.textContent
      )
    ).toEqual(['The first note.', 'The second note.']);
  });

  it('points the mention and the note at each other', async () => {
    const screen = await render(<MawyViewer value={NOTED} toolbar={false} />);
    const [first] = [...screen.container.querySelectorAll('.mawy-md-footnote-ref a')];
    const note = screen.container.querySelector(first.getAttribute('href') as string);

    expect(note).toBeTruthy();
    expect(note?.querySelector('.mawy-md-footnote-back')?.getAttribute('href')?.slice(1)).toBe(
      first.id
    );
  });

  it('names the section rather than writing the word across it', async () => {
    const screen = await render(<MawyViewer value={NOTED} toolbar={false} />);
    const section = screen.container.querySelector('.mawy-md-footnotes') as HTMLElement;

    // The rule above the notes and the numbers down the side are what the
    // section looks like. The word is what it is called, and only a reader who
    // cannot see the shape needs to be told.
    expect(section.getAttribute('aria-label')).toBeTruthy();
    expect(section.querySelector('h1, h2, h3, h4, h5, h6')).toBeNull();
  });

  it('follows a mention into its note, and the note back, inside its own pane', async () => {
    const long = [NOTED, ...Array.from({ length: 30 }, (_, at) => `Line ${at}.`)].join('\n\n');
    const screen = await render(<MawyViewer value={long} toolbar={false} />);
    const pane = screen.container.querySelector('.mawy-viewer-scroll') as HTMLElement;
    const mention = screen.container.querySelector('.mawy-md-footnote-ref a') as HTMLElement;
    const note = screen.container.querySelector('#mawy-fn-one') as HTMLElement;

    // The suite runs without the package's stylesheet, so the pane is the shape
    // the stylesheet would have given it. What is being asked here is what the
    // component does with a pane that scrolls, not whether the CSS makes one.
    pane.style.height = '220px';
    pane.style.overflow = 'auto';

    // A host page with a router of its own, which is what a documentation site
    // is: it takes the click, and the fragment moves nothing. The two links a
    // footnote is made of are the only way to the note and back, so this pane
    // has to move itself.
    screen.container.addEventListener('click', (event) => event.preventDefault());

    // How far down the pane something is, in the pane's own coordinates. In
    // view is between zero and the pane's height; the note starts a long way
    // past that, and the mention ends there once the note has been jumped to.
    const from = (element: HTMLElement) =>
      element.getBoundingClientRect().top - pane.getBoundingClientRect().top;

    expect(from(note)).toBeGreaterThan(pane.clientHeight);

    mention.click();
    await vi.waitFor(() => {
      expect(from(note)).toBeGreaterThanOrEqual(0);
      expect(from(note)).toBeLessThan(pane.clientHeight);
    });

    expect(from(mention)).toBeLessThan(0);

    (screen.container.querySelector('.mawy-md-footnote-back') as HTMLElement).click();
    await vi.waitFor(() => {
      expect(from(mention)).toBeGreaterThanOrEqual(0);
      expect(from(mention)).toBeLessThan(pane.clientHeight);
    });
  });

  it('gives the second mention of one note an id of its own', async () => {
    // Two elements with the same `id` is a link that lands on whichever the
    // browser met first.
    const screen = await render(<MawyViewer value={NOTED} toolbar={false} />);
    const ids = [...screen.container.querySelectorAll('.mawy-md-footnote-ref a')].map(
      (mark) => mark.id
    );

    expect(new Set(ids).size).toBe(ids.length);
  });

  it('draws nothing at all for a document with no footnotes in it', async () => {
    const screen = await render(<MawyViewer value={SAMPLE} toolbar={false} />);

    expect(screen.container.querySelector('.mawy-md-footnotes')).toBe(null);
  });

  it('says where every part of a note came from', async () => {
    const screen = await render(<MawyViewer value={NOTED} toolbar={false} />);
    const note = screen.container.querySelector('.mawy-md-footnotes li') as HTMLElement;
    const [start, end] = (note.dataset.mawyRange ?? '').split(',').map(Number);

    expect(NOTED.slice(start, end)).toBe('[^one]: The first note.');
  });
});

/**
 * A term and what it means.
 */
describe('definition lists', () => {
  it('draws a term and its meaning as one', async () => {
    const screen = await render(
      <MawyViewer value={'Markdown\n: A way of writing.'} toolbar={false} />
    );

    expect(screen.container.querySelector('dl')?.className).toBe('mawy-md-definitions');
    expect(screen.container.querySelector('dt')?.textContent).toBe('Markdown');
    expect(screen.container.querySelector('dd')?.textContent).toBe('A way of writing.');
    // Tight, so the meaning is the words rather than a paragraph around them.
    expect(screen.container.querySelector('dd p')).toBe(null);
  });

  it('wraps a loose one in paragraphs, the way a loose bullet list is wrapped', async () => {
    const screen = await render(
      <MawyViewer value={'Markdown\n\n: A way of writing.'} toolbar={false} />
    );

    expect(screen.container.querySelector('dd p')?.textContent).toBe('A way of writing.');
  });

  it('is a paragraph when the option is off', async () => {
    const screen = await render(
      <MawyViewer
        value={'Markdown\n: A way of writing.'}
        toolbar={false}
        parse={{ definitionLists: false }}
      />
    );

    expect(screen.container.querySelector('dl')).toBe(null);
    expect(screen.container.querySelector('p')?.textContent).toBe('Markdown\n: A way of writing.');
  });
});

/**
 * Colouring a code block, which the viewer does not do on its own.
 *
 * A highlighter is the largest thing a Markdown renderer can be made to carry
 * and most documents have nothing in them to colour, so it is a prop — and a
 * prop that may be a *function*, called only when a document turns out to have
 * a language on a fence.
 */
describe('highlighting', () => {
  /** A highlighter that colours the word it was told to and nothing else. */
  const wordSpotter = (word: string): MawyHighlighter => ({
    supports: (language) => language === 'ts',
    highlight: (code) =>
      code
        .split(new RegExp(`(${word})`))
        .filter(Boolean)
        .map((text) => ({ text, kind: text === word ? ('keyword' as const) : null }))
  });

  it('draws a code block plain when nobody offered to colour one', async () => {
    const screen = await render(<MawyViewer value={SAMPLE} toolbar={false} />);

    expect(screen.container.querySelector('.mawy-md-lang')?.textContent).toBe('const a = 1;');
    expect(screen.container.querySelector('.mawy-hl-keyword')).toBe(null);
  });

  it('draws the tokens a highlighter hands back', async () => {
    const screen = await render(
      <MawyViewer value={SAMPLE} toolbar={false} highlight={wordSpotter('const')} />
    );

    expect(screen.container.querySelector('.mawy-hl-keyword')?.textContent).toBe('const');
    // The code is still the code: what is drawn joins back into exactly what
    // the document said.
    expect(screen.container.querySelector('.mawy-md-lang')?.textContent).toBe('const a = 1;');
  });

  it('says where a coloured piece of the code came from', async () => {
    const screen = await render(
      <MawyViewer value={SAMPLE} toolbar={false} highlight={wordSpotter('const')} />
    );
    const range = screen.container
      .querySelector('.mawy-hl-keyword')
      ?.getAttribute('data-mawy-range');
    const [start, end] = (range ?? '').split(',').map(Number);

    expect(SAMPLE.slice(start, end)).toBe('const');
  });

  it('leaves a language it was told nothing about alone', async () => {
    const screen = await render(
      <MawyViewer
        value={['```rust', 'const a = 1;', '```'].join('\n')}
        toolbar={false}
        highlight={wordSpotter('const')}
      />
    );

    expect(screen.container.querySelector('.mawy-hl-keyword')).toBe(null);
  });

  it('throws the tokens away when they are not the code any more', async () => {
    // Colour is not worth a page that says something the document does not.
    const liar: MawyHighlighter = {
      supports: () => true,
      highlight: () => [{ text: 'something else entirely', kind: 'keyword' }]
    };
    const screen = await render(<MawyViewer value={SAMPLE} toolbar={false} highlight={liar} />);

    expect(screen.container.querySelector('.mawy-md-lang')?.textContent).toBe('const a = 1;');
    expect(screen.container.querySelector('.mawy-hl-keyword')).toBe(null);
  });

  it('draws a kind it has never heard of as the text it is', async () => {
    const inventive = {
      supports: () => true,
      highlight: (code: string) => [{ text: code, kind: 'onload=alert(1)' }]
    } as unknown as MawyHighlighter;
    const screen = await render(
      <MawyViewer value={SAMPLE} toolbar={false} highlight={inventive} />
    );

    expect(screen.container.querySelector('.mawy-md-lang')?.textContent).toBe('const a = 1;');
    expect(screen.container.querySelector('.mawy-md-lang span')).toBe(null);
  });

  it('keeps drawing when a highlighter throws', async () => {
    const broken: MawyHighlighter = {
      supports: () => true,
      highlight: () => {
        throw new Error('no');
      }
    };
    const screen = await render(<MawyViewer value={SAMPLE} toolbar={false} highlight={broken} />);

    expect(screen.container.querySelector('.mawy-md-lang')?.textContent).toBe('const a = 1;');
  });

  it('draws plain until one that answers later has answered', async () => {
    let answer: (tokens: MawyCodeToken[]) => void = () => {};
    const slow: MawyHighlighter = {
      supports: () => true,
      highlight: () => new Promise<MawyCodeToken[]>((resolve) => (answer = resolve))
    };
    const screen = await render(<MawyViewer value={SAMPLE} toolbar={false} highlight={slow} />);

    expect(screen.container.querySelector('.mawy-md-lang')?.textContent).toBe('const a = 1;');
    expect(screen.container.querySelector('.mawy-hl-string')).toBe(null);

    answer([{ text: 'const a = 1;', kind: 'string' }]);

    await vi.waitFor(() =>
      expect(screen.container.querySelector('.mawy-hl-string')?.textContent).toBe('const a = 1;')
    );
  });

  it('fetches one only when a document has a language on a fence', async () => {
    const fetched = vi.fn(async () => wordSpotter('const'));

    const prose = await render(
      <MawyViewer
        value={'Just words.\n\n```\nno language\n```'}
        toolbar={false}
        highlight={fetched}
      />
    );

    expect(prose.container.querySelector('.mawy-md-lang')).toBeTruthy();
    expect(fetched).not.toHaveBeenCalled();

    const withCode = await render(
      <MawyViewer value={SAMPLE} toolbar={false} highlight={fetched} />
    );

    await vi.waitFor(() =>
      expect(withCode.container.querySelector('.mawy-hl-keyword')?.textContent).toBe('const')
    );
    expect(fetched).toHaveBeenCalledTimes(1);
  });

  /**
   * `highlight={() => import('mawy-react/highlight')}` written in the JSX is a
   * different function on every render, which is how an application actually
   * writes it — and asking again for each of them is a request per render for
   * the largest thing this package can be made to carry.
   */
  it('asks once even when the loader is a new function every render', async () => {
    const asked = vi.fn(async () => wordSpotter('const'));

    function Host() {
      const [count, again] = React.useState(0);

      return (
        <>
          <button type="button" onClick={() => again(count + 1)}>
            again
          </button>
          <MawyViewer value={SAMPLE} toolbar={false} highlight={() => asked()} />
        </>
      );
    }

    const screen = await render(<Host />);
    const button = screen.container.querySelector('button') as HTMLButtonElement;

    await vi.waitFor(() =>
      expect(screen.container.querySelector('.mawy-hl-keyword')?.textContent).toBe('const')
    );

    button.click();
    button.click();

    await vi.waitFor(() => expect(screen.container.textContent).toContain('const'));
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it('finds a fence inside a list or a quotation too', async () => {
    const fetched = vi.fn(async () => wordSpotter('const'));

    await render(
      <MawyViewer
        value={'- one\n\n  ```ts\n  const a = 1;\n  ```'}
        toolbar={false}
        highlight={fetched}
      />
    );

    await vi.waitFor(() => expect(fetched).toHaveBeenCalled());
  });
});

/**
 * Directives, which are the way a document carries something this package has
 * never heard of.
 *
 * The library's part is small on purpose: read the shape, hand it over, and
 * show the characters the author typed when nobody claimed the name. What is
 * worth checking here is that the handing over is complete — a component gets
 * the attributes, the label and the blocks already drawn, so it never has to
 * parse anything or be given a string of HTML.
 */
describe('directives', () => {
  const Callout = ({ attributes, label, children }: MawyDirectiveProps) => (
    <section data-kind={attributes.kind}>
      <h3>{label}</h3>
      {children}
    </section>
  );

  it('hands a container to the component registered for the name', async () => {
    const screen = await render(
      <MawyViewer
        value={':::callout[Careful]{kind=warning}\nBody **text**.\n:::'}
        toolbar={false}
        directives={{ callout: Callout }}
      />
    );
    const section = screen.container.querySelector('section') as HTMLElement;

    expect(section.dataset.kind).toBe('warning');
    expect(section.querySelector('h3')?.textContent).toBe('Careful');
    expect(section.querySelector('p')?.textContent).toBe('Body text.');
    expect(section.querySelector('strong')?.textContent).toBe('text');
  });

  it('draws one inside a sentence, in the sentence', async () => {
    const Kbd = ({ label }: MawyDirectiveProps) => <kbd>{label}</kbd>;
    const screen = await render(
      <MawyViewer value="Press :kbd[Ctrl] to go." toolbar={false} directives={{ kbd: Kbd }} />
    );

    expect(screen.container.querySelector('p')?.textContent).toBe('Press Ctrl to go.');
    expect(screen.container.querySelector('kbd')?.textContent).toBe('Ctrl');
  });

  it('tells the component which shape it was written in, and where', async () => {
    const seen: MawyDirectiveProps[] = [];
    const Spy = (props: MawyDirectiveProps) => {
      seen.push(props);

      return null;
    };
    const value = '::a{x=1}\n\n:::b\nBody.\n:::';

    await render(<MawyViewer value={value} toolbar={false} directives={{ a: Spy, b: Spy }} />);

    expect(seen.map((props) => props.kind)).toEqual(['leaf', 'container']);
    expect(seen[0].attributes).toEqual({ x: '1' });
    expect(seen[0].label).toBe(null);
    expect(value.slice(seen[1].range.start, seen[1].range.end)).toBe(':::b\nBody.\n:::');
    expect(seen[0].source).toBe('::a{x=1}');
  });

  it('shows a name nobody claimed as the characters it was written with', async () => {
    const screen = await render(<MawyViewer value={'::video{src=/a.mp4}'} toolbar={false} />);
    const shown = screen.container.querySelector('.mawy-md-directive-source') as HTMLElement;

    expect(shown.textContent).toBe('::video{src=/a.mp4}');
    // Nothing is lost and nothing is invented: the same answer raw HTML gets
    // under the default policy.
    expect(screen.container.querySelector('video')).toBe(null);
  });

  /**
   * A name that is a property of every object is still a name nobody claimed.
   *
   * `constructor` and `toString` are both spelled the way a directive is, and
   * an ordinary object literal answers for both — with something off
   * `Object.prototype`, which React would have called as a component. The
   * document would have been choosing what runs.
   */
  it('does not find a name the registry only inherited', async () => {
    const Callout = () => <section />;
    const screen = await render(
      <MawyViewer
        value={'::constructor\n\n:::toString\nBody.\n:::\n\nA :valueOf[x] sentence.'}
        toolbar={false}
        directives={{ callout: Callout }}
      />
    );
    const shown = [...screen.container.querySelectorAll('.mawy-md-directive-source')].map(
      (element) => element.textContent
    );

    expect(shown).toEqual(['::constructor', ':::toString\nBody.\n:::', ':valueOf[x]']);
    expect(screen.container.querySelector('section')).toBe(null);
  });

  it('says where an unclaimed one came from, like everything else it draws', async () => {
    const value = 'Before.\n\n::video{src=/a.mp4}';
    const screen = await render(<MawyViewer value={value} toolbar={false} />);
    const range = screen.container
      .querySelector('.mawy-md-directive-source')
      ?.getAttribute('data-mawy-range');
    const [start, end] = (range ?? '').split(',').map(Number);

    expect(value.slice(start, end)).toBe('::video{src=/a.mp4}');
  });

  it('cannot be used to put markup on the page', async () => {
    const screen = await render(
      <MawyViewer value={'::a{x="<img src=x onerror=alert(1)>"}'} toolbar={false} />
    );

    expect(screen.container.querySelector('img')).toBe(null);
    expect(screen.container.textContent).toContain('<img src=x onerror=alert(1)>');
  });
});

describe('the outline', () => {
  it('lists the headings and jumps to one', async () => {
    const screen = await render(<MawyViewer value={SAMPLE} toolbar={['outline']} />);

    await screen.getByRole('button', { name: 'Contents' }).click();

    const link = screen.getByRole('button', { name: 'Second' });
    await expect.element(link).toBeInTheDocument();

    await link.click();

    expect(document.activeElement?.id).toBe('second');
    // Somewhere the focus can be put, drawn that way rather than made that way
    // by writing into a tree React owns — and still not a stop on the way
    // anywhere, which is what `-1` says.
    expect(document.activeElement?.getAttribute('tabindex')).toBe('-1');
  });

  it('says so when there is nothing to list', async () => {
    const screen = await render(<MawyViewer value="just a paragraph" toolbar={['outline']} />);

    await screen.getByRole('button', { name: 'Contents' }).click();

    await expect.element(screen.getByText('This document has no headings.')).toBeInTheDocument();
  });

  it('marks the entry that was pressed, and not whatever the scroll passed', async () => {
    const document_ = `# One\n\n${'Words. '.repeat(200)}\n\n## Two\n\nMore.\n\n## Three\n\nLast.`;
    const screen = await render(
      <MawyViewer value={document_} toolbar={['outline']} style={{ height: '20rem' }} />
    );

    await screen.getByRole('button', { name: 'Contents' }).click();
    await screen.getByRole('button', { name: 'Three' }).click();

    const scroller = screen.container.querySelector('.mawy-viewer-scroll') as HTMLElement;
    const marked = () => screen.container.querySelector('[aria-current="location"]')?.textContent;
    // The measuring is one frame behind a scroll, so a check that has not waited
    // for it is a check that passes either way.
    const settled = () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      });

    // Where the scroll is on the way to the heading, and where the last heading
    // of a document leaves it, are both somewhere else. What was pressed is not
    // measured, so neither of those can take the mark off it.
    scroller.scrollTop = 0;
    scroller.dispatchEvent(new Event('scroll'));
    await settled();

    expect(marked()).toBe('Three');

    // Until the reader goes somewhere of their own.
    scroller.dispatchEvent(new WheelEvent('wheel', { bubbles: true }));
    scroller.dispatchEvent(new Event('scroll'));

    await vi.waitFor(() => expect(marked()).toBe('One'));
  });
});

/**
 * The application's answer to "where is this, then".
 *
 * A URL written in a document is relative to the document, and the page it is
 * drawn in is the application's — so every one of these is a picture that does
 * not appear, or a link that goes nowhere, until somebody says what the address
 * means. What matters as much as that working is what it leaves alone: an
 * anchor and an absolute URL are already answers.
 */
describe('resolving the URLs a document writes', () => {
  const base = (url: string, kind: string) => `resolved:${kind}:${url}`;

  it('resolves a relative picture and a relative link, and leaves the rest', async () => {
    const screen = await render(
      <MawyViewer
        toolbar={false}
        resolveUrl={base}
        value={[
          '![near](./near.png)',
          '',
          '![far](https://example.com/far.png)',
          '',
          '[there](../guide.md)',
          '',
          '[out](https://example.com)',
          '',
          '# Heading',
          '',
          '[here](#heading)'
        ].join('\n')}
      />
    );

    const source = (alt: string) =>
      screen.container.querySelector(`img[alt="${alt}"]`)?.getAttribute('src');
    const href = (text: string) =>
      [...screen.container.querySelectorAll('a.mawy-md-link')]
        .find((link) => link.textContent === text)
        ?.getAttribute('href');

    expect(source('near')).toBe('resolved:image:./near.png');
    expect(href('there')).toBe('resolved:link:../guide.md');

    // Already an answer, both of them.
    expect(source('far')).toBe('https://example.com/far.png');
    expect(href('out')).toBe('https://example.com');

    // A place in this document, which resolving would take somewhere else.
    expect(href('here')).toBe('#heading');
  });

  it('hands a resolved picture to a component the application gave', async () => {
    const seen: string[] = [];

    await render(
      <MawyViewer
        toolbar={false}
        resolveUrl={base}
        image={({ src, alt }) => {
          seen.push(src);

          return <span>{alt}</span>;
        }}
        value={'![near](./near.png)'}
      />
    );

    // The component draws what it is given, so it has to be given the answer
    // rather than the question.
    expect(seen).toEqual(['resolved:image:./near.png']);
  });

  it('reaches the addresses inside raw HTML as well', async () => {
    const screen = await render(
      <MawyViewer
        toolbar={false}
        html="sanitize"
        resolveUrl={base}
        value={'<p><a href="./guide.md">go</a> <img src="./near.png" alt="near"></p>'}
      />
    );

    // An `<img src="./a.png">` inside raw HTML is as much the document's
    // picture as `![](./a.png)` is, and was the half this did not cover.
    const image = screen.container.querySelector('.mawy-md-html img');
    const link = screen.container.querySelector('.mawy-md-html a');

    expect(image?.getAttribute('src')).toBe('resolved:image:./near.png');
    expect(link?.getAttribute('href')).toBe('resolved:link:./guide.md');
  });

  it('draws the document unchanged when nobody answers', async () => {
    const screen = await render(<MawyViewer toolbar={false} value={'![near](./near.png)'} />);

    expect(screen.container.querySelector('img[alt="near"]')?.getAttribute('src')).toBe(
      './near.png'
    );
  });
});
