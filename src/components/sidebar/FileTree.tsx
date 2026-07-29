import { ChevronDown, ChevronRight, FileText, Folder, FolderOpen } from 'lucide-react';
import { useWorkspaceStore } from '../../stores/workspaceStore';
import { useFileOperations } from '../../hooks/useFileOperations';
import type { FileNode } from '../../lib/types';

function TreeNode({ node, depth }: { node: FileNode; depth: number }) {
  const expandedDirs = useWorkspaceStore((s) => s.expandedDirs);
  const toggleDir = useWorkspaceStore((s) => s.toggleDir);
  const selectedFilePath = useWorkspaceStore((s) => s.selectedFilePath);
  const { openFileInEditor } = useFileOperations();

  const pad = { paddingLeft: `${8 + depth * 12}px` };

  if (node.is_dir) {
    const open = expandedDirs.has(node.path);
    return (
      <div>
        <button
          onClick={() => toggleDir(node.path)}
          style={pad}
          className="w-full flex items-center gap-1.5 py-1 pr-2 text-[11px] text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)] cursor-pointer select-none"
        >
          {open ? <ChevronDown size={11} className="shrink-0" /> : <ChevronRight size={11} className="shrink-0" />}
          {open ? <FolderOpen size={12} className="shrink-0 text-[var(--color-accent)]" /> : <Folder size={12} className="shrink-0 text-[var(--color-text-muted)]" />}
          <span className="truncate">{node.name}</span>
        </button>
        {open && node.children.map((c) => <TreeNode key={c.path} node={c} depth={depth + 1} />)}
      </div>
    );
  }

  const selected = node.path === selectedFilePath;
  return (
    <button
      onClick={() => { void openFileInEditor(node.path); }}
      style={pad}
      className={`w-full flex items-center gap-1.5 py-1 pr-2 text-[11px] cursor-pointer select-none
        ${selected
          ? 'bg-[var(--color-bg-active)] text-[var(--color-text-primary)]'
          : 'text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]'
        }`}
    >
      <span className="w-[11px] shrink-0" />
      <FileText size={12} className="shrink-0 text-[var(--color-text-muted)]" />
      <span className="truncate">{node.name}</span>
    </button>
  );
}

export function FileTree() {
  const tree = useWorkspaceStore((s) => s.tree);

  if (tree.length === 0) {
    return (
      <div className="p-3 text-[10px] text-[var(--color-text-muted)] italic">
        No markdown files found in this folder.
      </div>
    );
  }

  return (
    <div className="overflow-y-auto flex-1 py-1">
      {tree.map((n) => <TreeNode key={n.path} node={n} depth={0} />)}
    </div>
  );
}
