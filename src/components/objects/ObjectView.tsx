import { useEffect, useRef } from 'react';
import { mountObject, type MountedObject } from '../../lib/object-view';
import type { ObjectState } from '../../lib/object-types';

/** An object, for what draws with React. Only `path` makes it a different one;
 *  the rest is read when it is first shown. */
export function ObjectView({ path, state, height, remember, onMount }: {
  path: string;
  state?: ObjectState;
  height?: number;
  remember?: (patch: ObjectState) => void;
  onMount?: (mounted: MountedObject | null) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef({ state, height, remember, onMount });
  useEffect(() => { latest.current = { state, height, remember, onMount }; });

  useEffect(() => {
    const { state, height } = latest.current;
    const object = mountObject(host.current!, { path, state, height, remember: (patch) => latest.current.remember?.(patch) });
    latest.current.onMount?.(object);
    return () => {
      latest.current.onMount?.(null);
      object.destroy();
    };
  }, [path]);

  return <div ref={host} />;
}
