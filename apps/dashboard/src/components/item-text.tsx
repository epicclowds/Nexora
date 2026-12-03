'use client';

import { ITEM_DEFAULT_COLORS, itemTextProblems, type ItemTextProblem, type ItemTextSegment, parseItemText } from '@mnm/shared-types';
import { CircleHelp, Palette } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { segmentStyle } from '@/lib/rank';
import { Button } from './ui/primitives';

/**
 * Item name and lore as Minecraft shows them in the item tooltip, rendered
 * from the same segments the backend sends to the server (React text nodes,
 * never HTML). The tooltip keeps Minecraft's dark background in light and dark
 * themes, so the colours look like in game.
 */
export function ItemTooltipPreview({ name, fallbackName, lore }: { name: string | null; fallbackName: string; lore: string[] }) {
  const t = useTranslations('inventory');
  const nameSegments = name ? parseItemText(name) : [];
  const lines = lore.map(parseItemText);
  while (lines.length && lines[lines.length - 1].length === 0) lines.pop();
  return (
    <div className="grid gap-1">
      <span className="text-xs font-medium text-muted-foreground">{t('formatting.preview')}</span>
      <div
        className="w-fit max-w-full rounded-sm border-2 border-[#2a0e5b] bg-[#100010] px-2 py-1.5 font-mono text-sm leading-5 shadow-[0_0_0_1px_#100010] break-words whitespace-pre-wrap"
        data-testid="item-tooltip-preview"
        aria-label={t('formatting.preview')}
      >
        <Line segments={nameSegments} fallback={fallbackName} defaultColor={ITEM_DEFAULT_COLORS.name} />
        {lines.map((segments, i) => (
          <Line key={i} segments={segments} fallback=" " defaultColor={ITEM_DEFAULT_COLORS.lore} />
        ))}
      </div>
    </div>
  );
}

function Line({ segments, fallback, defaultColor }: { segments: ItemTextSegment[]; fallback: string; defaultColor: string }) {
  if (!segments.length) return <div style={{ color: defaultColor }}>{fallback}</div>;
  return (
    <div>
      {segments.map((segment, i) => (
        <span key={i} style={{ color: defaultColor, ...segmentStyle(segment) }} title={segment.obfuscated ? 'obfuscated' : undefined} className={segment.obfuscated ? 'animate-pulse' : undefined}>
          {segment.obfuscated ? segment.text.replace(/\S/g, '▒') : segment.text}
        </span>
      ))}
    </div>
  );
}

/** Validation messages for one field (name, or all lore lines). */
export function FormattingProblems({ texts }: { texts: (string | null)[] }) {
  const t = useTranslations('inventory.formatting');
  const problems = new Set<ItemTextProblem>(texts.flatMap((text) => itemTextProblems(text)));
  if (!problems.size) return null;
  return (
    <ul className="grid gap-0.5 text-xs text-destructive" role="alert">
      {[...problems].map((p) => (
        <li key={p}>{t(`problems.${p}`, { example: '&#FF5555' })}</li>
      ))}
    </ul>
  );
}

/** Colour picker that inserts `&#RRGGBB` into the last focused field. */
export function ColorInsert({ disabled, onInsert }: { disabled?: boolean; onInsert: (code: string) => void }) {
  const t = useTranslations('inventory.formatting');
  const [color, setColor] = useState('#FF5555');
  return (
    <div className="flex items-center gap-2">
      <input
        type="color"
        aria-label={t('pickColor')}
        className="h-8 w-10 cursor-pointer rounded border bg-transparent p-0.5 disabled:cursor-not-allowed"
        value={color}
        disabled={disabled}
        onChange={(e) => setColor(e.target.value)}
      />
      <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => onInsert(`&${color.toUpperCase()}`)}>
        <Palette aria-hidden /> {t('insertColor', { code: `&${color.toUpperCase()}` })}
      </Button>
    </div>
  );
}

const HELP_ROWS = [
  ['&a &c &6 …', 'legacy'],
  ['&l &o &n &m &k', 'styles'],
  ['&r', 'reset'],
  ['&#FF5555', 'hex'],
  ['<#FF5555>…</#FF5555>', 'hexTag'],
  ['<gradient:#FF0000:#0000FF>…</gradient>', 'gradient'],
  ['\\& \\<', 'escape'],
] as const;

/** Small formatting reference next to the fields. */
export function FormattingHelp() {
  const t = useTranslations('inventory.formatting');
  return (
    <span className="group relative inline-flex">
      <button type="button" className="inline-flex size-5 items-center justify-center rounded-full text-muted-foreground hover:text-foreground focus-visible:outline-2" aria-describedby="item-formatting-help">
        <CircleHelp className="size-4" aria-hidden />
        <span className="sr-only">{t('help')}</span>
      </button>
      <span
        id="item-formatting-help"
        role="tooltip"
        className="invisible absolute top-6 right-0 z-20 w-80 max-w-[85vw] rounded-md border bg-card p-3 text-xs text-card-foreground opacity-0 shadow-md transition-opacity group-focus-within:visible group-focus-within:opacity-100 group-hover:visible group-hover:opacity-100"
      >
        <span className="mb-2 block font-medium">{t('help')}</span>
        <span className="grid grid-cols-[minmax(0,11rem)_1fr] gap-x-3 gap-y-1">
          {HELP_ROWS.map(([code, key]) => (
            <span key={key} className="contents">
              <code className="font-mono break-all">{code}</code>
              <span className="text-muted-foreground">{t(`helpRows.${key}`)}</span>
            </span>
          ))}
        </span>
        <span className="mt-2 block text-muted-foreground">{t('helpOrder', { example: '&#FF5555&lName' })}</span>
      </span>
    </span>
  );
}
