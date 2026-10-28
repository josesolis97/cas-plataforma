/** Runtime guard behind the static no-writes test: the wrapped fetch rejects anything but GET. */
export function getOnly(inner: typeof fetch): typeof fetch {
  return ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method !== "GET") throw new Error(`cas-docs only issues GET requests to Traccar, refused ${method}`);
    return inner(input, init);
  }) as typeof fetch;
}
