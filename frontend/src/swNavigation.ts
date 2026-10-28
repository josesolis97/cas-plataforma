// Paths served by the backend or a sidecar, never by the SPA. A navigation to one of them
// (e.g. opening a document file in a new tab) must reach the network instead of index.html.
export const NAV_DENYLIST = [/^\/api/, /^\/audit/, /^\/share-api/, /^\/odometer-api/, /^\/docs-api/, /^\/wait-api/, /^\/swagger/]

export function isAppNavigation(pathname: string): boolean {
  return !NAV_DENYLIST.some((re) => re.test(pathname))
}
