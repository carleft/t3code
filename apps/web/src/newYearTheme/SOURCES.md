# New Year theme source

This directory is a local port of the `newYearTheme` feature from
[krl-gr/upcomputer](https://github.com/krl-gr/upcomputer), pinned at commit
[`654b614ba576930413c4f5c1fb67689e1e9fce93`](https://github.com/krl-gr/upcomputer/tree/654b614ba576930413c4f5c1fb67689e1e9fce93/apps/web/src/newYearTheme).

Copied from that commit: `NewYearStage.tsx`, `NewYearThemeSettingsRow.tsx`, `newYearTheme.ts`, and
the complete `scene/` directory (TypeScript, CSS and WebP artwork). Not copied: the Up.computer
sidebar onboarding card and its artwork (`NewYearThemeCard.tsx`, `newYearThemeCards.ts`), and any
unrelated Up.computer feature or branding.

Local adaptations for T3 Code:

- Client setting `newYearTheme` added to `packages/contracts/src/settings.ts`.
- Seasonal palette override added to `themePalette.ts`, `useHtmlRenderTheme.ts`, and
  `BrowserDocumentFrame.tsx`.
- Stage, composer snow, send reaction and settings row wired into T3's chat, composer and settings.
- Selecting or editing a regular theme calls `leaveNewYearTheme()` so the scene gets out of the way.
- `scene/palettes.ts` fills omitted color roles from T3's `T3_CHAT_THEME` instead of Up.computer's
  built-in theme; the Night Train/Dusk palettes themselves are unchanged.
- i18n catalogs regenerated for the new settings copy.

## License and attribution

The upstream repository is MIT licensed. The `LICENSE` at the pinned commit reads:

```
MIT License

Copyright (c) 2026 T3 Tools Inc.
Copyright (c) 2026 Kirill Gurianov

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

Upstream's README notes that the MIT license does not grant rights to the Up.computer name, logo or
visual identity. This port keeps the upstream attribution above and does not add Up.computer
branding, logo or its sidebar onboarding card; it is a personal local preview.
