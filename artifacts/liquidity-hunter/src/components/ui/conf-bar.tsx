interface ConfBarProps {
  /** 置信度比例 0–1（对应 API 数据类型如 structure.confidence）。 */
  fraction: number;
  /** 可选的标签，显示在进度条左侧。 */
  label?: string;
  /** 覆盖百分比显示值。默认 `Math.round(fraction * 100)`。 */
  displayPct?: number;
}

/**
 * 水平置信度 / 强度条。
 * - > 65% → 绿色（看涨）
 * - > 40% → 主色（中性偏正）
 * - ≤ 40% → 红色（看跌/弱）
 */
export function ConfBar({ fraction, label, displayPct }: ConfBarProps) {
  const pct = displayPct ?? Math.round(fraction * 100);
  const color =
    pct > 65 ? "bg-[hsl(var(--bullish))]" :
    pct > 40 ? "bg-primary" :
    "bg-destructive";

  return (
    <div className="flex items-center gap-2">
      {label && <span className="text-[10px] text-muted-foreground w-16 shrink-0">{label}</span>}
      <div className="flex-1 h-1.5 bg-muted rounded-full overflow-hidden">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
      <span className="text-[10px] text-muted-foreground w-7 text-right tabular-nums">{pct}%</span>
    </div>
  );
}
