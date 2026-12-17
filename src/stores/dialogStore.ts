import { create } from 'zustand';

/**
 * One dialog at a time, requested from anywhere.
 *
 * Context-menu items are plain action callbacks with no component around
 * them, so a menu entry cannot render its own dialog. Threading handlers down
 * through both trees would mean two copies of the same plumbing; a request
 * store lets the menu ask for a dialog and a single mounted component answer.
 *
 * onConfirm may throw. The dialog stays open and shows the message, which is
 * what makes the backend's refusals usable — "There is already something
 * called notes.md here" belongs next to the field you typed it in, not in a
 * console.
 */
export interface DialogRequest {
  kind: 'input' | 'confirm';
  title: string;
  /** Explanatory line under the title. Required in practice for `confirm`. */
  message?: string;
  /** Pre-filled and pre-selected for `input`. */
  initialValue?: string;
  confirmLabel: string;
  /** Styles the confirm button as destructive. */
  danger?: boolean;
  onConfirm: (value: string) => Promise<void> | void;
  /** A second way forward, beside Cancel — "Don't save" next to "Save". */
  alternative?: { label: string; onChoose: () => void };
  /** Called when the question is put away without an answer: Cancel, Esc or
   *  a click outside it. */
  onCancel?: () => void;
  /** Optional consequence of the action, loaded AFTER the dialog is on screen.
   *  Scanning a large workspace takes long enough to be felt, and a dialog
   *  that hesitates before appearing is worse than one whose warning arrives a
   *  beat later. Resolve to null when there is nothing to warn about. */
  detail?: () => Promise<string | null>;
}

interface DialogState {
  request: DialogRequest | null;
  ask: (request: DialogRequest) => void;
  close: () => void;
}

export const useDialogStore = create<DialogState>((set) => ({
  request: null,
  ask: (request) => set({ request }),
  close: () => set({ request: null }),
}));
