/**
 * Gate that resolves once main.tsx finishes hydrating config.json (theme,
 * fonts, last_workspace, ...). System-open handling awaits this so a
 * launch-file open is never clobbered by the last_workspace restore.
 * Lives in its own module so consumers don't import the app entry point.
 */
let resolveHydrated!: () => void;

export const configHydrated = new Promise<void>((r) => {
  resolveHydrated = r;
});

export const markConfigHydrated = () => resolveHydrated();
