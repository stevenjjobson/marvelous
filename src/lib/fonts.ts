// Typography options shared by Settings (all three font slots) and the editor
// toolbar's font picker. `value` is the CSS font-family string applied to a CSS
// custom property; `kind` controls which slots offer this font in their picker
// (mono fonts are valid anywhere; serif/proportional are awkward in the editor but
// allowed for users who want them). `null` value = "use the theme default".
//
// Canonical source of the picker list — keep the bundled entries in sync with the
// @font-face declarations in src/styles/fonts.css.
export type FontKind = 'mono' | 'proportional' | 'serif' | 'default';

export const FONT_OPTIONS: { label: string; value: string | null; kind: FontKind }[] = [
  { label: '— Theme default —', value: null, kind: 'default' },
  // Bundled Nerd Fonts (woff2 in src/assets/fonts/)
  { label: 'JetBrains Mono NF (bundled)', value: "'JetBrains Mono NF', monospace", kind: 'mono' },
  { label: 'FiraCode NF (bundled)', value: "'FiraCode NF', monospace", kind: 'mono' },
  { label: 'CaskaydiaCove NF (bundled)', value: "'CaskaydiaCove NF', monospace", kind: 'mono' },
  { label: 'MesloLGS NF (bundled, Oh My Posh default)', value: "'MesloLGS NF', monospace", kind: 'mono' },
  // System monospace fonts
  { label: 'Cascadia Code (system)', value: "'Cascadia Code', monospace", kind: 'mono' },
  { label: 'Consolas (system)', value: "'Consolas', monospace", kind: 'mono' },
  { label: 'Menlo (system)', value: "'Menlo', monospace", kind: 'mono' },
  { label: 'SF Mono (system)', value: "'SF Mono', monospace", kind: 'mono' },
  // Proportional system fonts
  { label: 'Inter (system)', value: "'Inter', system-ui, sans-serif", kind: 'proportional' },
  { label: 'Segoe UI Variable (system)', value: "'Segoe UI Variable', 'Segoe UI', sans-serif", kind: 'proportional' },
  { label: 'System UI', value: 'system-ui, sans-serif', kind: 'proportional' },
  // Serif system fonts (great for the preview pane)
  { label: 'Charter (serif)', value: "'Charter', 'Iowan Old Style', Georgia, serif", kind: 'serif' },
  { label: 'Georgia (serif)', value: 'Georgia, serif', kind: 'serif' },
  { label: 'Cambria (serif)', value: 'Cambria, Georgia, serif', kind: 'serif' },
];
