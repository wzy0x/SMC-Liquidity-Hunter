import { TrendingUp, TrendingDown, Minus } from "lucide-react";
import { biasLabel } from "@/lib/smc-display";

interface BiasChipProps {
  bias: string;
}

/**
 * 表示 看涨 / 看跌 / 中性 偏好的彩色徽标。
 * 使用设计系统的 bullish / destructive / primary 颜色变量。
 */
export function BiasChip({ bias }: BiasChipProps) {
  const isBull = bias === "bullish";
  const isBear = bias === "bearish";

  const color = isBull
    ? "text-[hsl(var(--bullish))]"
    : isBear
      ? "text-destructive"
      : "text-primary";

  const bg = isBull
    ? "bg-[hsl(var(--bullish))]/15 border-[hsl(var(--bullish))]/30"
    : isBear
      ? "bg-destructive/15 border-destructive/30"
      : "bg-primary/15 border-primary/30";

  const Icon = isBull ? TrendingUp : isBear ? TrendingDown : Minus;

  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-sm border text-[10px] font-bold uppercase tracking-wider ${color} ${bg}`}
    >
      <Icon className="w-2.5 h-2.5" />
      {biasLabel(bias)}
    </span>
  );
}
