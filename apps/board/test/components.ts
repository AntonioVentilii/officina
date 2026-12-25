import { onTestFinished } from 'bun:test';
import { plugin } from 'bun';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Component } from 'svelte';
import { compile, compileModule } from 'svelte/compiler';
import type * as App from './app.svelte.ts';
import { installWindow } from './dom';

const strip = new Bun.Transpiler({ loader: 'ts' });

/** Bun loads the board's components as Vite does: compiled by Svelte for the browser. */
plugin({
  name: 'board-components',
  setup(build) {
    // Bun resolves Svelte to its server half, which cannot mount anything.
    build.module('svelte', async () => ({
      exports: await import(
        new URL('../node_modules/svelte/src/index-client.js', import.meta.url).href
      ),
      loader: 'object'
    }));
    const app = (): Promise<typeof App> => import('./app.svelte.ts');
    build.module('$app/state', async () => ({
      exports: { page: (await app()).page },
      loader: 'object'
    }));
    build.module('$app/navigation', async () => ({
      exports: { goto: (await app()).goto, afterNavigate: (await app()).afterNavigate },
      loader: 'object'
    }));
    build.onResolve({ filter: /\?raw$/ }, ({ path, importer }) => ({
      path: fileURLToPath(new URL(path.replace('?raw', ''), `file://${importer}`)),
      namespace: 'raw'
    }));
    build.onLoad({ filter: /.*/, namespace: 'raw' }, ({ path }) => ({
      contents: `export default ${JSON.stringify(readFileSync(path, 'utf8'))}`,
      loader: 'js'
    }));
    build.onLoad({ filter: /\.svelte$/ }, ({ path }) => ({
      contents: compile(readFileSync(path, 'utf8'), {
        filename: path,
        generate: 'client',
        css: 'external'
      }).js.code,
      loader: 'js'
    }));
    build.onLoad({ filter: /\.svelte\.ts$/ }, ({ path }) => ({
      contents: compileModule(strip.transformSync(readFileSync(path, 'utf8')), {
        filename: path,
        generate: 'client'
      }).js.code,
      loader: 'js'
    }));
    build.onLoad({ filter: /apps\/board\/src\/.*\.css$/ }, () => ({ contents: '', loader: 'js' }));
  }
});

/** The browser the components run in. A test of plain DOM code may put another `window` in its place later. */
export const browser = installWindow();
// What a component reads as a global in the browser and Bun does not have. Bun has a CustomEvent, but
// jsdom's elements take only its own.
for (const name of Object.getOwnPropertyNames(browser))
  if (name === 'CustomEvent' || !(name in globalThis))
    Object.defineProperty(globalThis, name, {
      value: Reflect.get(browser, name),
      configurable: true,
      writable: true
    });

// jsdom matches no media query; a test that needs one to match replaces this.
Object.assign(globalThis, {
  matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })
});

// jsdom has no modal dialogs: this one opens and closes, gives the focus back to what had it before,
// and says so, as a browser's does.
const openers = new WeakMap<HTMLDialogElement, Element | null>();
Object.assign(browser.HTMLDialogElement.prototype, {
  showModal(this: HTMLDialogElement) {
    openers.set(this, document.activeElement);
    this.open = true;
  },
  close(this: HTMLDialogElement) {
    this.open = false;
    const opener = openers.get(this);
    if (opener instanceof browser.HTMLElement) opener.focus();
    this.dispatchEvent(new browser.Event('close'));
  }
});

const shown = (element: Element | null): boolean =>
  !element ||
  (browser.getComputedStyle(element).display !== 'none' && shown(element.parentElement));
// jsdom lays nothing out: an element is seen unless a style on it, or round it, hides it.
browser.Element.prototype.checkVisibility = function () {
  return shown(this);
};

// jsdom draws nothing, so no animation is under way and one is over as soon as it starts.
browser.Element.prototype.getAnimations = () => [];

browser.Element.prototype.animate = () => {
  const animation = new browser.EventTarget() as Animation;
  animation.cancel = () => {};
  queueMicrotask(() =>
    animation.onfinish?.call(animation, new browser.Event('finish') as AnimationPlaybackEvent)
  );
  return animation;
};

const { flushSync, mount, unmount } = await import('svelte');
const { reactive } = await import('./app.svelte.ts');

/** Lets what a click or an answer started finish, then draws it. */
export const drawn = async () => {
  await new Promise((resolve) => setTimeout(resolve, 5));
  flushSync();
};

/**
 * Mounts a component on a page of its own and drives it as a person does. Import the component, and
 * the state it reads, only after this module: they compile through the loader it installs.
 */
export const mountComponent = async <Props extends Record<string, unknown>>(
  component: Component<Props>,
  props: Props
) => {
  Object.assign(globalThis, { window: browser });
  const page = document.body.appendChild(document.createElement('div'));
  const live = reactive(props);
  const mounted = mount(component, { target: page, props: live });
  let open = true;
  const close = async () => {
    if (!open) return;
    open = false;
    await unmount(mounted);
    page.remove();
  };
  // A test that fails never reaches its own `close`, and what it left would answer in the next ones.
  onTestFinished(close);
  await drawn();
  const find = <Element extends keyof HTMLElementTagNameMap>(tag: Element, words: string) => {
    const found = [...page.querySelectorAll(tag)].find((element) =>
      [
        element.textContent,
        element.getAttribute('placeholder'),
        element.getAttribute('aria-label')
      ].some((text) => text?.includes(words))
    );
    if (!found) throw new Error(`no ${tag} says "${words}"`);
    return found;
  };
  return {
    page,
    find,
    /** Changes some props, as the parent does when it loads again. */
    update: async (next: Partial<Props>) => {
      Object.assign(live, next);
      await drawn();
    },
    click: async (words: string) => {
      find('button', words).click();
      await drawn();
    },
    write: async (field: HTMLInputElement | HTMLTextAreaElement, text: string) => {
      field.value = text;
      field.dispatchEvent(new browser.Event('input', { bubbles: true }));
      await drawn();
    },
    close
  };
};
