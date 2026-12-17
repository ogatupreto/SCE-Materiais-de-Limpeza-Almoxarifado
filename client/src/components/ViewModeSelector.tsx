import { useState } from 'react';
import { Grid3x3, LayoutGrid, List, Square } from 'lucide-react';

export type ViewMode = 'details' | 'small' | 'medium' | 'large';

const VIEW_MODES = [
  ['details', 'Detalhes', List],
  ['small', 'Ícones Pequenos', Grid3x3],
  ['medium', 'Ícones Médios', LayoutGrid],
  ['large', 'Ícones Grandes', Square],
] as const;

export function useViewMode(storageKey: string, defaultMode: ViewMode = 'medium') {
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved === 'details' || saved === 'small' || saved === 'medium' || saved === 'large') {
        return saved;
      }
    } catch {
      // ignore storage errors
    }
    return defaultMode;
  });

  function changeViewMode(mode: ViewMode) {
    setViewMode(mode);
    try {
      localStorage.setItem(storageKey, mode);
    } catch {
      // ignore storage errors
    }
  }

  return [viewMode, changeViewMode] as const;
}

interface ViewModeSelectorProps {
  value: ViewMode;
  onChange: (mode: ViewMode) => void;
  ariaLabel?: string;
  compactLabels?: boolean;
}

export function ViewModeSelector({
  value,
  onChange,
  ariaLabel = 'Modo de visualização',
  compactLabels = false,
}: ViewModeSelectorProps) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs font-semibold shadow-2xs"
    >
      {VIEW_MODES.map(([mode, label, Icon]) => (
        <button
          key={mode}
          type="button"
          aria-pressed={value === mode}
          onClick={() => onChange(mode)}
          className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1.5 transition ${
            value === mode ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
          }`}
          title={label}
        >
          <Icon className="h-3.5 w-3.5" />
          <span className={compactLabels ? 'hidden lg:inline' : 'hidden sm:inline'}>{label}</span>
        </button>
      ))}
    </div>
  );
}
