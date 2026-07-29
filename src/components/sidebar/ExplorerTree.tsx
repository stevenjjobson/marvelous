import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  ChevronDown, ChevronRight, FileText, Folder, FolderOpen, FolderInput,
  HardDrive, Home, Monitor, Star, StarOff,
} from 'lucide-react';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { useFileOperations } from '../../hooks/useFileOperations';
import { UniversalContextMenu, type ContextMenuItem } from '../shared/UniversalContextMenu';
import type { DirEntry } from '../../lib/types';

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
  const children = useWorkspaceStore((s) => s.explorerChildren);
  const drives = useWorkspaceStore((s) => s.drives);
  const favorites = useWorkspaceStore((s) => s.favorites);
  const [ctx, setCtx] = useState<{ x: number; y: number; path: string } | null>(null);

  useEffect(() => {
    void ensureHomeLoaded();
  }, [ensureHomeLoaded]);

  if (!homeDir) {
    return <div className="p-3 text-[10px] text-[var(--color-text-muted)] italic">Loading home folder…</div>;
  }

  const rootEntries = children[homeDir] ?? [];
  const homeName = homeDir.split(/[\\/]/).filter(Boolean).pop() || homeDir;
  const onContext = (x: number, y: number, path: string) => setCtx({ x, y, path });

  const menuItems = (path: string): ContextMenuItem[] => {
    const isFav = favorites.includes(path);
    return [
      {
        label: 'Open as Workspace',
        icon: FolderInput,
        action: () => {
          const ws = useWorkspaceStore.getState();
          void ws.openWorkspace(path).then(() => {
            ws.setSidebarMode('workspace');
            void persistLastWorkspace(path);
          });
        },
      },
      isFav
        ? {
            label: 'Remove from Favorites',
            icon: StarOff,
            action: () => useWorkspaceStore.getState().removeFavorite(path),
          }
        : {
            label: 'Add to Favorites',
            icon: Star,
            action: () => useWorkspaceStore.getState().addFavorite(path),
          },
    ];
  };

  return (
    <div className="overflow-y-auto flex-1 py-1">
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
        <UniversalContextMenu x={ctx.x} y={ctx.y} onClose={() => setCtx(null)} items={menuItems(ctx.path)} />
      )}
    </div>
  );
}

function basename(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() || path;
}

async function persistLastWorkspace(path: string) {
  try {
    const current = await invoke<Record<string, unknown>>('load_config');
    await invoke('save_config', { config: { ...current, last_workspace: path } });
  } catch (err) {
    console.error('Failed to persist last workspace:', err);
  }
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
  onContext: (x: number, y: number, path: string) => void;
  icon?: 'drive';
}) {
  const expanded = useWorkspaceStore((s) => s.expandedExplorerDirs);
  const children = useWorkspaceStore((s) => s.explorerChildren);
  const toggleExplorerDir = useWorkspaceStore((s) => s.toggleExplorerDir);
  const selectedFilePath = useWorkspaceStore((s) => s.selectedFilePath);
  const { openFileInEditor } = useFileOperations();

  const pad = { paddingLeft: `${8 + depth * 12}px` };

  if (entry.is_dir) {
    const open = expanded.has(entry.path);
    const kids = children[entry.path];
    const FolderIcon = icon === 'drive' ? HardDrive : open ? FolderOpen : Folder;
    return (
      <div>
        <button
          onClick={() => { void toggleExplorerDir(entry.path); }}
          onContextMenu={(e) => { e.preventDefault(); onContext(e.clientX, e.clientY, entry.path); }}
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

  const selected = entry.path === selectedFilePath;
  return (
    <button
      ref={(el) => {
        // Reveal-from-OS support: when this node becomes the selection
        // (e.g. a file opened via Windows file association), bring it into view.
        if (selected && el) el.scrollIntoView({ block: 'nearest' });
      }}
      onClick={() => { void openFileInEditor(entry.path); }}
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
