import { useState } from 'react';
import { X, Copy, XCircle } from 'lucide-react';
import { useEditorStore } from '../../stores/editorStore';
import { UniversalContextMenu, type ContextMenuItem } from '../shared/UniversalContextMenu';

export function EditorTabs() {
  const tabs = useEditorStore((s) => s.tabs);
  const activeTabPath = useEditorStore((s) => s.activeTabPath);
  const setActiveTab = useEditorStore((s) => s.setActiveTab);
  const closeTab = useEditorStore((s) => s.closeTab);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; path: string } | null>(null);

  const activateTab = (path: string) => {
    setActiveTab(path);
  };

  if (tabs.length === 0) return null;

  const handleContextMenu = (e: React.MouseEvent, path: string) => {
    e.preventDefault();
    setContextMenu({ x: e.clientX, y: e.clientY, path });
  };

  const getMenuItems = (path: string): ContextMenuItem[] => [
    { label: 'Close', icon: X, action: () => closeTab(path) },
    { label: 'Close Others', icon: XCircle, action: () => {
      tabs.forEach(t => { if (t.path !== path) closeTab(t.path); });
    }},
    { label: 'Close All', icon: XCircle, action: () => {
      tabs.forEach(t => closeTab(t.path));
    }},
    { label: '', action: () => {}, divider: true },
    { label: 'Copy Path', icon: Copy, action: () => navigator.clipboard.writeText(path) },
  ];

  return (
    <div className="flex items-center bg-[var(--color-bg-secondary)] border-b border-[var(--color-border)] overflow-x-auto shrink-0">
      {tabs.map((tab) => (
        <div
          key={tab.path}
          onClick={() => activateTab(tab.path)}
          onContextMenu={(e) => handleContextMenu(e, tab.path)}
          className={`flex items-center gap-1.5 px-3 py-1.5 text-xs cursor-pointer border-r border-[var(--color-border)] shrink-0 select-none
            ${tab.path === activeTabPath
              ? 'bg-[var(--color-bg-editor)] text-[var(--color-text-primary)]'
              : 'text-[var(--color-text-muted)] hover:text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-hover)]'
            }`}
        >
          {tab.dirty && (
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--color-warning)]" />
          )}
          <span className="truncate max-w-[120px]">{tab.title}</span>
          <button
            onClick={(e) => {
              e.stopPropagation();
              closeTab(tab.path);
            }}
            className="p-0.5 rounded hover:bg-[var(--color-bg-hover)] text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
          >
            <X size={12} />
          </button>
        </div>
      ))}

      {contextMenu && (
        <UniversalContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={getMenuItems(contextMenu.path)}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
}
