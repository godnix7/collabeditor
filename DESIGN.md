# CodeRoom design rules

CodeRoom is a working tool. The interface stays quiet so the code and the people in it stand out.

## Principles

1. **Content first.** Chrome is neutral grey. Colour is spent on meaning: the accent for the primary action and focus, status colours for status, user colours for people.
2. **Hierarchy through type and spacing**, not decoration.
3. **Borders, not shadows.** Surfaces are separated by 1px borders and background steps. A shadow appears only on floating layers (menus, dialogs, toasts).
4. **Aligned.** Everything sits on the grid. Labels, inputs and buttons in a form share one left edge and one height.
5. **Every state is designed**: loading, empty, error, disabled, focus.

## Rules

| Topic | Rule |
|---|---|
| Spacing | 8px grid: 4, 8, 16, 24, 32, 48, 64. 4px only inside compact controls. Exception: 6px and 12px inside dense rows (tabs, tree items, panel padding) where 8 or 16 would waste space. |
| Type | Inter for UI, JetBrains Mono for code. Scale: 12, 13, 14, 16, 20, 24, 32, 48. Weights 400, 500, 600. Exception: 9 to 11px only for labels drawn on top of code (cursor and pointer names, avatar initials, side tab captions). |
| Radius | 4px controls, 6px panels and dialogs. Circles only for avatars and status dots. |
| Borders | 1px `--border`. `--border-strong` for inputs. |
| Controls | Height 32px (compact 24px, touch 40px). One primary button per view. Activity bar 48px wide with 40px targets. |
| Colour | Graphite/slate neutrals, one blue accent, success/warning/error. No other hues in chrome. People colours (cursors, avatars) are a fixed list, each tested for 4.5:1 with white text. |
| Contrast | WCAG AA: 4.5:1 for text, 3:1 for large text and control outlines. |
| Focus | 2px accent outline, 1px offset, on every interactive element. |
| Icons | Lucide only, 16px (20px in empty states and the activity bar), 1.75 stroke. Icon-only buttons have an `aria-label`. |
| Motion | 120ms ease for hover and panels. Respect `prefers-reduced-motion`. |
| Copy | Short, concrete, sentence case. Buttons say what they do. No filler. |

## Banned

Gradients, glows, glassmorphism, emoji, sparkle icons, beige/orange palettes, cards with radius above 6px, marketing filler.

## Tokens

All colours are CSS variables in [src/styles.css](src/styles.css). Components use tokens only, never literal colours.
The dark theme is the default; `data-theme="light"` on `<html>` switches.

| Token | Dark | Light | Use |
|---|---|---|---|
| `--bg` | `#0f1115` | `#ffffff` | page |
| `--surface` | `#15181e` | `#f6f7f9` | panels, header |
| `--raised` | `#1c2028` | `#eceef2` | hover, selected |
| `--border` | `#262b35` | `#dde0e6` | dividers |
| `--border-strong` | `#5b6475` | `#838b9b` | inputs |
| `--text` | `#e6e8ec` | `#15181e` | body |
| `--muted` | `#9aa3b2` | `#545c6b` | secondary |
| `--accent` | `#2f66d0` | `#2457b8` | primary fill |
| `--link` | `#7ba7f7` | `#2457b8` | links, focus |
| `--ok` | `#4cc38a` | `#14734a` | success |
| `--warn` | `#e0b341` | `#855d00` | warning |
| `--err` | `#f2777a` | `#b42329` | errors |
