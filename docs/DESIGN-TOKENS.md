# Design tokens

The source of truth is [`app/globals.css`](../app/globals.css). Nothing here
restates a value — read the file for the numbers. This explains the rules the
file follows and why.

## Three values decide the theme

A company sets `--brand`, `--brand-ink` and `--brand-soft`. Every other colour
is derived from those with `color-mix`, so changing the brand changes the whole
product and nothing drifts out of step. The three values are written onto
`<html>` at request time from the company's branding row, so there is no flash
of the wrong colour and no client-side theme script.

```html
<html style="--brand:#076633; --brand-ink:#FFED00; --brand-deep:#005C2C">
```

Those are Al Amoudi's own, read off the logo: the green field and the yellow
lettering. `--brand-ink` is yellow because yellow-on-green is how the logo
itself pairs them, and it clears 5.9:1 — so an active nav item, a chip or a
button reads as the mark does.

## The layers

| Layer | Tokens | What it is for |
|---|---|---|
| Brand | `--brand`, `--brand-ink`, `--brand-soft`, `--brand-deep` | The company's colour and what is legible on it |
| Surface | `--paper`, `--surface`, `--cream`, `--sidebar`, `--hero` | Backgrounds, back to front |
| Text | `--text`, `--muted`, `--on-brand` | Body, secondary, and text on a brand fill |
| Line | `--line`, `--line-strong` | Hairlines and emphasised dividers |
| State | `--good`, `--warn`, `--bad`, `--info` + `-soft` and `-ink` pairs | Status. Each has a fill, a tint and a legible ink |
| Chart | `--chart-1` … `--chart-8` | Series colour, in order |
| Shape | `--radius-card`, `--shadow-card`, `--shadow-pop` | Corner and elevation |

Tailwind sees all of them through the `@theme inline` block, so `bg-surface`,
`text-muted` and `border-line` are ordinary utilities.

## The rule that is enforced

`npm run build` runs [`scripts/check-contrast.mjs`](../scripts/check-contrast.mjs)
before Next.js, and the build fails if it fails. It:

1. Parses the tokens out of `globals.css` and resolves every `color-mix`.
2. Asserts **33 foreground/background pairs** against WCAG — 4.5:1 for body
   text, 3:1 for large text and for the boundary of a control.
3. Simulates protanopia and deuteranopia (Brettel) over the 8 chart slots and
   requires a CIE76 ΔE floor between neighbours, so a colour-blind reader can
   still tell two adjacent series apart.
4. Greps `app/`, `components/` and `lib/` for hard-coded hex. A literal is only
   allowed with an `allow-hex:` comment that gives the reason. There are four,
   all of them places CSS variables cannot reach: the `theme-color` meta tag,
   the three brand defaults, and the fallback for `<input type="color">`.

This is why the product has no "dark mode toggle that half works" and no panel
where grey text sits on a grey card: a pair that fails cannot be committed.

## Status is never colour alone

Every status carries a word or an icon as well as a colour. `--good` is paired
with "In range", `--bad` with "Below minimum". A reader who cannot see the
difference between the two fills still reads the row correctly.

## Component classes

`@layer components` in `globals.css` holds the few surfaces that are not worth
repeating as utility strings: `.sx-card`, `.sx-hero`, `.sx-sidebar`,
`.sx-panel-head`, `.sx-chip`, `.sx-tabular` (lining figures for columns of
numbers), `.sx-focus` (one focus ring everywhere), `.sx-skeleton` and
`.sx-loading-bar`, `.sx-scroll-x` (the horizontal scroller that keeps wide
tables from pushing the page sideways), `.sx-drawer`, `.sx-toasts`, `.sx-sr`
(screen-reader only), `.sx-skip` (the skip link) and `.sx-tap`.

`.sx-tap` is worth a note. Touch targets must be 44px, but a 44px icon button
looks clumsy with a mouse. The class puts a 44px hit area on a pseudo-element
and shrinks it back to the element's own box under `@media (pointer: fine)`, so
a phone gets the target and a desktop gets the design.

## Seeing them

`/dashboard/_ui-kit` renders every token, state, chart slot and component on one
page. It is `notFound()` in production.
