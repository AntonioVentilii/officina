/** Props a test can change after the component is mounted, as its parent would. */
export const reactive = <Props extends Record<string, unknown>>(props: Props): Props => {
  const live = $state(props);
  return live;
};

/** SvelteKit's `page`, for the components that read the address. */
export const page = $state({
  url: new URL('http://localhost/'),
  params: {} as Record<string, string>
});

/** Every address a component went to, oldest first. */
export const visited: string[] = [];

/** SvelteKit's `goto`: the page's address changes, and nothing else is loaded. */
export const goto = async (address: string) => {
  visited.push(address);
  page.url = new URL(address, page.url);
};

type Navigation = {
  readonly from: { readonly url: URL; readonly params: Record<string, string> } | null;
};
let arrived = (_: Navigation) => {};

/** SvelteKit's `afterNavigate`: `leftTask` runs what the page on screen asked for. */
export const afterNavigate = (run: (navigation: Navigation) => void) => void (arrived = run);

/** Tells the page on screen that the person came to it from a task, by a link that may name its project. */
export const leftTask = (number: number, project?: string) =>
  arrived({
    from: {
      url: new URL(`/tasks/${number}${project ? `?project=${project}` : ''}`, page.url),
      params: { number: String(number) }
    }
  });
