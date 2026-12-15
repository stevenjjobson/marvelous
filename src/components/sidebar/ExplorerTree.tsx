import { useEffect, useState } from 'react';
import {
  ChevronDown, ChevronRight, FileText, Folder, FolderOpen,
  HardDrive, Home, Monitor, Star,
} from 'lucide-react';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { useFileOperations } from '../../hooks/useFileOperations';
import { UniversalContextMenu } from '../shared/UniversalContextMenu';
import { explorerRootMenuItems, treeMenuItems } from './treeMenus';
import type { DirEntry } from '../../lib/types';

type OnContext = (x: number, y: number, path: string, isDir: boolean, hasChildren?: boolean) => void;

/**
 * Explorer sidebar — Windows-Explorer facsimile in three sections:
 *
 *   Favorites  — pinned folders (config.json `favorites`)
 *   Home       — lazy tree rooted at the user folder
 *   This PC    — one lazy tree root per drive
 *
 * Every directory level loads on first expand (list_dir; dot-folders
 * included). Files open in the editor from anywhere. Right-click a folder:
 * Open as Workspace / pin / unpin.
 */
export function ExplorerTree() {
  const homeDir = useWorkspaceStore((s) => s.homeDir);
  const ensureHomeLoaded = useWorkspaceStore((s) => s.ensureHomeLoaded);
  const homeEntries = useWorkspaceStore((s) => (s.homeDir ? s.explorerChildren[s.homeDir] : undefined));
  const drives = useWorkspaceStore((s) => s.drives);
  const favorites = useWorkspaceStore((s) => s.favorites);
  const [ctx, setCtx] = useState<{ x: number; y: number; path: string; isDir: boolean; hasChildren?: boolean; isRoot?: boolean } | null>(null);

  useEffect(() => {
    void ensureHomeLoaded();
  }, [ensureHomeLoaded]);

  if (!homeDir) {
    return <div className="p-3 text-[10px] text-[var(--color-text-muted)] italic">Loading home folder…</div>;
  }

  const rootEntries = homeEntries ?? [];
  const homeName = homeDir.split(/[\\/]/).filter(Boolean).pop() || homeDir;
  const onContext: OnContext = (x, y, path, isDir, hasChildren) => setCtx({ x, y, path, isDir, hasChildren });

  return (
    <div
      className="overflow-y-auto flex-1 py-1"
      onContextMenu={(e) => {
        // Rows stopPropagation, so reaching here is genuinely empty space.
        e.preventDefault();
        setCtx({ x: e.clientX, y: e.clientY, path: homeDir, isDir: true, isRoot: true });
      }}
    >
      {favorites.length > 0 && (
        <Section icon={<Star size={11} className="text-[var(--color-warning)]" />} label="Favorites">
          {favorites.map((path) => (
            <ExplorerNode
              key={`fav:${path}`}
              entry={{ name: basename(path), path, is_dir: true }}
              depth={1}
              onContext={onContext}
            />
          ))}
        </Section>
      )}

      <Section icon={<Home size={11} className="text-[var(--color-accent)]" />} label={homeName} title={homeDir}>
        {rootEntries.map((e) => (
          <ExplorerNode key={e.path} entry={e} depth={1} onContext={onContext} />
        ))}
      </Section>

      <Section icon={<Monitor size={11} className="text-[var(--color-info)]" />} label="This PC">
        {drives.map((d) => (
          <ExplorerNode key={d.path} entry={d} depth={1} onContext={onContext} icon="drive" />
        ))}
      </Section>

      {ctx && (
        <UniversalContextMenu x={ctx.x} y={ctx.y} onClose={() => setCtx(null)} items={ctx.isRoot ? explorerRootMenuItems(homeDir) : treeMenuItems('explorer', ctx.path, ctx.isDir, ctx.hasChildren)} />
      )}
    </div>
  );
}

function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() || path;
}

/** Collapsible section header + body. */
function Section({
  icon,
  label,
  title,
  children,
}: {
  icon: React.ReactNode;
  label: string;
  title?: string;
  children: React.ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(false);
  return (
    <div className="mb-1">
      <button
        onClick={() => setCollapsed((c) => !c)}
        title={title ?? label}
        className="w-full flex items-center gap-1.5 px-2 py-1 text-[10px] uppercase tracking-wider font-semibold text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)] cursor-pointer select-none"
      >
        {collapsed ? <ChevronRight size={10} className="shrink-0" /> : <ChevronDown size={10} className="shrink-0" />}
        {icon}
        <span className="truncate normal-case font-medium text-[11px]">{label}</span>
      </button>
      {!collapsed && children}
    </div>
  );
}

function ExplorerNode({
  entry,
  depth,
  onContext,
  icon,
}: {
  entry: DirEntry;
  depth: number;
  onContext: OnContext;
  icon?: 'drive';
}) {
  // Each row subscribes to its own facts only. Subscribing to the whole cache
  // re-rendered every row for one new file, and this tree can be showing a
  // folder with thousands of them.
  const open = useWorkspaceStore((s) => s.expandedExplorerDirs.has(entry.path));
  const kids = useWorkspaceStore((s) => s.explorerChildren[entry.path]);
  const selected = useWorkspaceStore((s) => s.selectedFilePath === entry.path);
  const toggleExplorerDir = useWorkspaceStore((s) => s.toggleExplorerDir);
  const { openFileInEditor } = useFileOperations();

  const pad = { paddingLeft: `${8 + depth * 12}px` };

  if (entry.is_dir) {
    const FolderIcon = icon === 'drive' ? HardDrive : open ? FolderOpen : Folder;
    return (
      <div>
        <button
          onClick={() => { void toggleExplorerDir(entry.path); }}
          onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); onContext(e.clientX, e.clientY, entry.path, true, kids !== undefined ? kids.length > 0 : undefined); }}
          style={pad}
          className="w-full flex items-center gap-1.5 py-1 pr-2 text-[11px] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] cursor-pointer select-none"
          title={`${entry.path} — right-click for options`}
        >
          {open ? <ChevronDown size={11} className="shrink-0" /> : <ChevronRight size={11} className="shrink-0" />}
          <FolderIcon
            size={12}
            className={`shrink-0 ${open ? 'text-[var(--color-accent)]' : 'text-[var(--color-text-muted)]'}`}
          />
          <span className="truncate">{entry.name}</span>
        </button>
        {open && (
          kids === undefined ? (
            <div style={{ paddingLeft: `${8 + (depth + 1) * 12}px` }} className="py-0.5 text-[10px] text-[var(--color-text-muted)] italic">
              Loading…
            </div>
          ) : kids.length === 0 ? (
            <div style={{ paddingLeft: `${8 + (depth + 1) * 12}px` }} className="py-0.5 text-[10px] text-[var(--color-text-muted)] italic">
              empty
            </div>
          ) : (
            kids.map((c) => <ExplorerNode key={c.path} entry={c} depth={depth + 1} onContext={onContext} />)
          )
        )}
      </div>
    );
  }

  return (
    <button
      ref={(el) => {
        // Reveal-from-OS support: when this node becomes the selection
        // (e.g. a file opened via Windows file association), bring it into view.
        if (selected && el) el.scrollIntoView({ block: 'nearest' });
      }}
      onClick={() => { void openFileInEditor(entry.path); }}
      onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); onContext(e.clientX, e.clientY, entry.path, false); }}
      style={pad}
      className={`w-full flex items-center gap-1.5 py-1 pr-2 text-[11px] cursor-pointer select-none
        ${selected
          ? 'bg-[var(--color-bg-active)] text-[var(--color-text-primary)]'
          : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]'
        }`}
      title={entry.path}
    >
      <span className="w-[11px] shrink-0" />
      <FileText size={12} className="shrink-0 text-[var(--color-text-muted)]" />
      <span className="truncate">{entry.name}</span>
    </button>
  );
}
