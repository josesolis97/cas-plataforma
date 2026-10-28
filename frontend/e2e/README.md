# Viewport checks (Playwright)

Opens the key pages at four viewports and fails on horizontal page overflow. It also compares a
screenshot of each page against a committed baseline. There is no CI: run it locally before and
after touching layout code.

| Project | Viewport  |
| ------- | --------- |
| phone   | 360x640   |
| tablet  | 768x1024  |
| laptop  | 1366x768  |
| desktop | 1920x1080 |

## Run

```sh
npx playwright install chromium   # once
npm run e2e                       # builds the app, serves it with `vite preview` on :4173 and runs the specs
npx playwright test --project=phone -g live   # a single viewport / page
```

## Update baselines

After an intended visual change, regenerate and commit the PNGs under `e2e/__screenshots__/`:

```sh
npm run e2e:update
```

Review the diff of the images before committing. Baselines are rendered by Chromium on Linux, so
regenerate them on the same platform (fonts differ elsewhere).

## Mocking rules

**The suite must never reach the real Traccar server or the internet.** Every request is
intercepted in `e2e/mock.ts`:

- `/api/**`, `/odometer-api/**`, `/share-api/**`, `/docs-api/**` (quiet by default: no alerts, so the shell expiry indicator stays hidden; `expiries.spec.ts` and `documents.spec.ts` route their own), `/audit/**` and `/nominatim/**` are answered from
  `e2e/fixtures/*.json`.
- `/api/socket` is a silent mocked WebSocket (the app shows "En vivo").
- Map styles and tiles are replaced by a blank style and 1x1 PNGs; Google Fonts is answered empty.
- Anything else is **aborted and logged** as `[e2e] unmocked requests`. If you see that warning,
  add a mock instead of letting the request through.
- The clock is fixed (`NOW` in `mock.ts`), the timezone is Buenos Aires and animations are off.

Specs use the `test` from `e2e/test.ts` (not `@playwright/test`) so the mocks are always installed.

## Known failures

Cases marked with `test.fail()` fail today on purpose and link to the responsive audit finding
(P1.1: the app shell header is wider than the viewport at 360px and 768px and pushes the user menu off-screen). When the
bug is fixed Playwright reports them as unexpectedly passing: remove the marker.

## Add a page

1. Add an entry to `PAGES` in `viewports.spec.ts` with the URL, an optional `role`
   (`admin` by default, `user`, `anonymous`) and a `ready` locator for the rendered page.
2. If the page calls an endpoint that is not mocked yet, add it to `apiHandler` in `mock.ts`
   (plus a fixture in `e2e/fixtures/` if it needs data).
3. Run `npm run e2e:update` and commit the new baselines.
