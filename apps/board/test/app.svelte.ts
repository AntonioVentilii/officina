/** Props a test can change after the component is mounted, as its parent would. */
export const reactive = <Props extends Record<string, unknown>>(props: Props): Props => {
  const live = $state(props);
  return live;
};

/** SvelteKit's `page`, for the components that read the address. */
export const page = $state({
  url: new URL('http://localhost/'),
  params: {} as Record<string, string>,
  status: 200
});

/** Every address a component went to, oldest first. */
export const visited: string[] = [];

/** SvelteKit's `goto`: the page's address changes, and nothing else is loaded. */
export const goto = async (address: string) => {
  visited.push(address);
  page.url = new URL(address, page.url);
};
