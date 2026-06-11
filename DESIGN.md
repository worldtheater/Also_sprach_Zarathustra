# Design

## Direction

This site is a minimal sound-text artwork for one book. It should not feel like an audiobook product, a project showcase, a blog, or a gallery page. The primary event is generated voice causing the text to appear.

## Theme

Light and dark are equal states of the work.

- Dark: near-black ground, low white text, thin gray control marks.
- Light: cold white ground, ink-gray text, faint gray control marks.
- Accent is restrained and low-chroma. It should feel like a timing signal, not branding.

## Typography

Use a Chinese-readable serif stack for literary text and a quiet sans stack for controls. Avoid large areas of monospace. The cursor may borrow terminal behavior, but the page should not look like a terminal.

## Layout

The page has three layers:

1. Background imprint: book title, author, and chapter traces repeated or angled with very low contrast.
2. Text field: streamed chapter text, centered in a narrow reading measure.
3. Control field: sparse playback line, play/pause, chapter position, next chapter, and theme control.

No cards, feature sections, hero copy, listening guide, or about block in the primary experience.

## Motion

Motion is temporal rather than decorative. Text appears as sound progresses. The cursor blinks lightly. Respect reduced-motion preferences by disabling transitions and cursor blinking.

## Components

- Playback control: a thin time line with minimal play/pause glyph.
- Chapter index: quiet textual index, hidden until requested.
- Theme control: one small symbol, switching between light and dark.
- Text stream: mature lines fade slightly, active line is clearest, unreached lines are absent or nearly absent.

## Media

Generated cover images are secondary. They may be used as faint background matter or omitted from the main listening surface. Audio is chapter-level MP3.
