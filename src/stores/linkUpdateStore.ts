import { create } from 'zustand';
import type { LinkUpdatePlan } from '../lib/link-update';

/**
 * The pending "these links point at the old name" review.
 *
 * A request store for the same reason dialogStore is one: the rename that
 * raises this runs from a context-menu callback with no component around it,
 * so it has nowhere to render a review of its own.
 */
interface LinkUpdateState {
  plan: LinkUpdatePlan | null;
  /** The name the links should now point at — the renamed file's new stem. */
  newStem: string;
  open: (plan: LinkUpdatePlan, newStem: string) => void;
  close: () => void;
}

export const useLinkUpdateStore = create<LinkUpdateState>((set) => ({
  plan: null,
  newStem: '',
  open: (plan, newStem) => set({ plan, newStem }),
  close: () => set({ plan: null, newStem: '' }),
}));
