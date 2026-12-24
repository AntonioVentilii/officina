import { store, stored } from '#lib/storage.ts';

const key = (memberId: string) => `officina.guide.${memberId}`;

/** The welcome guide: shown once per member in each browser, and on demand from the sidebar. */
class GuideState {
  open = $state(false);

  /** Opens the guide the first time this member signs in on this browser. */
  showIfNew(memberId: string) {
    // Where storage is refused (a private window), showing it at every visit is the lesser evil.
    if (!stored(key(memberId))) this.open = true;
  }

  close(memberId: string | undefined) {
    this.open = false;
    if (memberId) store(key(memberId), new Date().toISOString());
  }
}

export const guide = new GuideState();
