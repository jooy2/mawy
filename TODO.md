# What is not done yet

The repository has no issue tracker in use, and notes from a finished session
are otherwise lost. This file holds the work that outlived a session, so that
what is left is written down rather than remembered.

Three rules keep it accurate:

- **Nothing goes here that a check already enforces.** The twelve CommonMark
  examples the parser does not answer are in `DEVIATIONS` in
  `packages/react/test/internal/markdown/commonmark.test.ts`, with the reason
  for each, and the suite fails if that list goes stale. This file points at it
  rather than copying it.
- **Confirmed and unconfirmed are marked apart.** A line that says where the
  code is has been read. A line that says "reported" has not been reproduced
  yet, and it is marked as such.
- **What was decided against is not work.** The gaps this library keeps on
  purpose are under "Decided, and not to be quietly fixed" in
  [CLAUDE.md](CLAUDE.md), where whoever is about to close one reads them before
  they start rather than after.

## The audit

A read of both packages end to end, worked through to the end, and with it the
one project that outlived it: drawing only the part of a long document that is
on screen. Everything either of them found is a commit with the test that fails
without it and a line in the changelog of the package it landed in, so what was
a list here is history now and is not repeated.

Working the list, and then writing one document for the playground to open in
both packages and reading what the two of them drew, turned up more than the
read itself had. Three of those are why `test/editor/search_test.dart` and
`test/editor/commands_test.dart` exist. One came out of widening
`tool/parity.dart` to the status line, the scroll arithmetic and the viewer's
find: the word count adds a spaced half and an unspaced one, and nothing in the
corpus had ever been unspaced, so half of that function had never been compared
at all. The corpus ends with a document of Han and kana for that reason, and the
parity check now reaches everything this library ships twice.

Some lines came off the list without a change, because the read was wrong about
them, because measuring showed the change would not pay, or because a decision
closed them. Those are in `CLAUDE.md` rather than here, because a decision is
something to read before starting rather than a job waiting for somebody.

## Confirmed

One thing is waiting, and it waits on another package:

- **The link icons written out in the React package.** `LinkIcon` and
  `UnlinkIcon` in `packages/react/src/internal/icons.tsx` are Lucide 1.81's
  drawings, because `lucide_icons_flutter` 4.0.5 carries 1.81 and
  `lucide-react` 1.89 draws a new chain. Once the Flutter icon set carries
  the new one, both go back to being imported from `lucide-react` and the
  copies go.

Nothing else confirmed is waiting. The last finding here was that nothing could be
typed after a divider that ends a document on `wysiwyg`, and a press below a
divider, a code block or drawn HTML that ends a document opens a paragraph
under it now.

Before that, the last of it was what the React editor gained for an application
moving from MDXEditor and the Flutter editor did not, and the seven toolbar
commands that had no key, and both packages have all of it now. What the
Flutter editor still does not do on purpose, uploading a picture, is under
"Decided" in [CLAUDE.md](CLAUDE.md). The next finding goes under this heading
with where the code is.

## Reported

A run dragged on `wysiwyg`, a picture among them, has only ever been tested with
dispatched events. A pointer driven through the browser's debugging protocol does
not start a native drag and drop, so the drop itself has not been seen working in
a real browser.

- **A paste from Word on Windows, or from Outlook.** A picture whose `<img>`
  points at a file on the copying machine is read out of the RTF on the same
  clipboard now, matched to the markup by counting — `picturesInRtf` in
  `packages/react/src/internal/rtf.ts`. What was captured is Word 16 for Mac: its
  markup carries each picture's bytes, its RTF holds each picture as a PNG inside
  `\shppict` with a metafile copy inside `\nonshppict`, and the PNG file beside
  them is a picture of the whole selection. That Word on Windows writes `file:`
  addresses beside the same RTF is reported and not captured, and so is whether
  Outlook's `cid:` pictures come with RTF at all. A clipboard that breaks the
  counting loses its pictures the way every such paste did before.

- **`Enter` from an iPhone's keyboard.** `_EnterCarried` in
  `lib/src/editor/source_field.dart` has been seen working with a real keyboard
  on Android. An iPhone cannot be driven from a script, so on iOS it has only
  been tested with the updates a keyboard would send.
- **One toolbar test on macOS WebKit.** `puts what does not fit into a menu, and
  gives it all back` failed once on CI at `6d96921`, with `Find` not yet in the
  row, and passed when the job was run again. It has not been reproduced.
- **One full WebKit run that stopped short.** It finished 26 of 40 files with no
  test failed, the log was not kept, and every full run since has finished.

## Release

Each package carries a number of its own, dated in its own changelog. The number
is a promise as well as a version: the exported API is under semantic
versioning, so a name that goes away or changes shape waits for a major.

The steps are bumping the version in `packages/react/package.json` and
`packages/flutter/pubspec.yaml`, putting the number and the date on a heading
under `## vNext`, `npm run size -- --update` if a change moved the bundle — the
figures on the site's getting-started page are those numbers and move with them
— and pushing a tag for each package, `react-v1.9.0` and `flutter-v1.9.0`.

The tag is the release. `publish-react.yml` and `publish-flutter.yml` publish
through OIDC and make the release page from that version's section of the
changelog, and there is no token in the repository. npm trusts the first by its
filename and pub.dev trusts the second by the tag pattern
`flutter-v{{version}}`, so renaming either means changing that as well.
