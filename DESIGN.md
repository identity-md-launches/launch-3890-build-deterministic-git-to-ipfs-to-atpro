# Design

Describes the verifier page as built. Tokens and styles: `src/site/styles.css`. Components: `src/site/App.tsx`, `src/site/Tile.tsx`.

## Overview

The page is a tool for people about to clone code from a source they cannot trust yet. The form comes first, the verdict and the clone command next, and the evidence below them. Surfaces are flat and quiet.

One visual idea carries the page: **a hash is a tile**. `Tile` draws a SHA-256 as 64 half-squares, one per hex digit. Equal hashes draw equal tiles, so a mismatch is visible before the digits are read. Do not use the tile as decoration. It always stands for a real digest.

## Colors

All values are `oklch()`, in two tiers on `:root`. Primitives (`--slate-*`, `--violet-*`, `--green-*`, `--amber-*`, `--red-*`) are only used by role tokens. Components use roles.

| Role | Tokens |
| --- | --- |
| Page, fields and buttons, hover and neutral panel | `--color-bg-page`, `--color-bg-surface`, `--color-bg-hover` |
| Row dividers, control borders | `--color-line`, `--color-line-control` |
| Text, secondary text | `--color-text`, `--color-text-quiet` |
| Links and the one filled button | `--color-accent`, `--color-accent-hover`, `--color-on-accent` |
| Focus ring | `--color-focus` |
| Passed, not settled, failed | `--color-pass`, `--color-open`, `--color-fail`, each with a `-bg` |
| Tile tones, light to dark | `--tile-0` to `--tile-3` |

Violet means interactive and nothing else. Status always has an icon and a word as well as a color. Command blocks swap `--color-text` and `--color-bg-page`. There is a light theme only.

Contrast measured in Chromium: text on page 15.07, quiet text on page 6.76, accent on page 6.59, button label 7.13, pass / open / fail on their panels 7.10 / 6.97 / 6.33, control border on page 3.62.

## Typography

Both fonts are variable, bundled from `@fontsource-variable`, Latin subset.

- `--font-text`: Schibsted Grotesk. Weights 400, 600 for labels and buttons, 700 for headings.
- `--font-code`: JetBrains Mono, for hashes, CIDs, commands and the address field. Ligatures are off, so `://` and `--` stay literal.

| Token | Size | Use |
| --- | --- | --- |
| `--text-display` | 2.125rem, 3.25rem from 44rem wide | `h1`, line height 1.1, tracking -0.025em |
| `--text-title` | 1.5rem | `h2`, 1.2 |
| `--text-section` | 1.25rem | `h3`, 1.3 |
| `--text-body` | 1rem | body, fields, buttons, 1.5 |
| `--text-small` | 0.875rem | code, details |

Prose stops at 65ch. Headings use `text-wrap: balance`. Hashes and CIDs wrap anywhere and are never shortened, except the 12-character commits in repository lists.

## Layout

One column, 56rem at most, 1rem side margins plus safe areas. Spacing is `--space-1` to `--space-12`: 3rem between page sections, 2rem between result sections, 0.75 to 1rem inside them.

- Up to 26rem wide: the field and Verify button stack, and rows and facts become one column.
- From 44rem: larger headline and list tiles.
- The two hash tiles stay side by side at every width, because they are there to be compared.

## Elevation & Depth

None. No shadows and no overlays. The verdict panel is the only tinted surface, dividers separate rows, and borders mark controls.

## Shapes

`--radius-control` (0.5rem) for buttons, fields and commands. `--radius-panel` (0.75rem) for the verdict. Tiles have square corners. Icons are 16-unit outlines with a 2-unit stroke in `currentColor`.

## Components

- **Result heading** `#verdict`: an `h2` with `tabIndex=-1`. A sample or record started from the keyboard moves focus to it; it shows the `:focus-visible` ring and keeps focus while "Checking" changes to the verdict. The sample list stays on the page during a check.
- **Button** `.button`, with `.button-primary` for Verify only. At least 2.75rem high. States: hover, active, `:focus-visible` ring. A label can wrap a file input that uses `.hidden-file`.
- **Field**: visible label, 1rem text, `aria-invalid` and an `.error` below it. A failed submit moves focus to the field.
- **Verdict** `.verdict` with `is-working`, `is-verified`, `is-partial`, `is-unavailable` or `is-failed`: icon, `h2`, one sentence. A separate `role="status"` line announces it.
- **Rows** `.rows` > `.row`: a `.status` word with icon, then a line and a quiet detail. Used by `Checks` and `Sources`. A source that was redirected to another origin reads "through" instead of "from", with a quiet line naming the server that answered.
- **Command** `Command`: wrapping `pre` and a copy button that reports success or failure. Only show commands rebuilt from checked fields, and only after the bundle shows that `refs/heads/<defaultBranch>` points at the published commit.
- **Tile** `Tile`: takes `hex`, or `null` for an empty placeholder. Hidden from screen readers unless `label` is given, since the hash is always printed beside it.
- **Repository list** `.repos`: tile, name, one button.
- **Facts** `.facts` > `.fact`: a definition list.

The only motion is a 120ms button background change, and only when reduced motion is not requested.

## Do's and Don'ts

- Start a new section as a direct child of `main` with an `h2`. The grid sets the spacing.
- Keep one filled button per page.
- Name the action on a button, and the next step in an error.
- Do not call something verified unless the page computed it. `judge` in `src/site/verify.ts` is the only place that decides.
- Do not add a color for a new state before checking whether pass, open or fail covers it.
