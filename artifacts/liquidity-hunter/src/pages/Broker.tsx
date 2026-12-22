import { useState, useEffect, useCallback } from "react";
import { useLocation } from "wouter";
import { ArrowLeft, Landmark, Radio, RefreshCw, AlertTriangle } from "lucide-react";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { fmtAssetPrice, formatTimestamp } from "@/lib/format";

// ─── 类型 ────────────────────────────────────────────────────────────────────

interface BrokerStatus {
  broker_name: string;
  is_ready: boolean;
  mode: "REVIEW" | "LIVE";
  is_paper: boolean;
}

interface AccountData {
  balance: {
    total_value: number;
    cash: number;
    positions_value: number;
    buying_power: number;
    updated_at?: string;
  };
  open_orders: BrokerOrder[];
}

interface BrokerOrder {
  id: string;
  symbol: string;
  side: "BUY" | "SELL";
  qty: number;
  price: number;
  status: "PENDING" | "FILLED" | "CANCELLED" | "REJECTED";
  created_at: string;
}

interface LedgerEntry {
  id: string;
  symbol: string;
  setup_type: string;
  execution_mode: string;
  confidence_score: number;
  outcome: { win: boolean; pnl: number; exit_reason: string } | null;
  created_at: string;
}

// ─── 辅助函数 ────────────────────────────────────────────────────────────────

function fmtDollar(n: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n);
}

function orderStatusColor(status: string): "default" | "secondary" | "destructive" | "outline" {
  switch (status) {
    case "FILLED": return "default";
    case "PENDING": return "secondary";
    case "REJECTED": return "destructive";
    case "CANCELLED": return "outline";
    default: return "secondary";
  }
}

function orderStatusClass(status: string): string {
  switch (status) {
    case "FILLED": return "bg-emerald-500/15 text-emerald-400 border-emerald-500/30";
    case "PENDING": return "bg-amber-500/15 text-amber-400 border-amber-500/30";
    case "REJECTED": return "bg-destructive/15 text-destructive border-destructive/30";
    case "CANCELLED": return "bg-muted text-muted-foreground border-border";
    default: return "";
  }
}

// ─── 券商页 ──────────────────────────────────────────────────────────────────

export default function Broker() {
  const [, setLocation] = useLocation();

  // ── 状态 ─────────────────────────────────────────────────────────────────
  const [status, setStatus] = useState<BrokerStatus | null>(null);
  const [account, setAccount] = useState<AccountData | null>(null);
  const [ledger, setLedger] = useState<LedgerEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [switchingToLive, setSwitchingToLive] = useState(false);
  const [liveConfirm, setLiveConfirm] = useState("");
  const [liveDialogOpen, setLiveDialogOpen] = useState(false);
  const [switchDisabled, setSwitchDisabled] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // ── 轮询 —— 15 秒间隔，与仪表盘模式一致 ─────────────────────────────────
  const fetchData = useCallback(async () => {
    try {
      const [statusRes, accountRes, ledgerRes] = await Promise.all([
        fetch("/api/broker/status"),
        fetch("/api/account"),
        fetch("/api/ledger?limit=30"),
      ]);

      if (statusRes.ok) setStatus(await statusRes.json());
      if (accountRes.ok) setAccount(await accountRes.json());
      if (ledgerRes.ok) {
        const data = await ledgerRes.json();
        setLedger(data.signals || []);
      }
      setError(null);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
    const id = setInterval(fetchData, 15000);
    return () => clearInterval(id);
  }, [fetchData]);

  // ── 模式切换处理 ─────────────────────────────────────────────────────────
  const handleModeToggle = async (checked: boolean) => {
    const targetMode = checked ? "LIVE" : "REVIEW";

    if (targetMode === "LIVE") {
      setLiveConfirm("");
      setLiveDialogOpen(true);
      return;
    }

    // REVIEW —— 立即生效（紧急刹车）
    await switchMode("REVIEW");
  };

  const switchMode = async (mode: "REVIEW" | "LIVE", confirm?: string) => {
    setSwitchDisabled(true);
    setError(null);
    try {
      const body: Record<string, string> = { mode };
      if (confirm) body.confirm = confirm;

      const res = await fetch("/api/broker/mode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      // 先把响应体按文本读取，便于调试空响应问题
      const text = await res.text();
      let data: { mode?: string; error?: string };
      try {
        data = JSON.parse(text);
      } catch {
        setError(`券商模式切换返回了无效响应（HTTP ${res.status}）："${text.slice(0, 100)}"`);
        return;
      }

      if (!res.ok || data.error) {
        setError(data.error || `切换模式失败（HTTP ${res.status}）`);
        return;
      }

      // 立即刷新状态
      const statusRes = await fetch("/api/broker/status");
      if (statusRes.ok) setStatus(await statusRes.json());
    } catch (err: any) {
      setError(err.message || "切换券商模式时发生网络错误");
    } finally {
      setSwitchDisabled(false);
    }
  };

  const confirmLiveSwitch = async () => {
    setLiveDialogOpen(false);
    await switchMode("LIVE", liveConfirm);
  };

  // ── 加载骨架屏 ───────────────────────────────────────────────────────────
  if (loading) {
    return (
      <div className="min-h-screen bg-background text-foreground font-mono">
        <header className="border-b border-border bg-card/60 backdrop-blur-sm sticky top-0 z-40">
          <div className="max-w-screen-xl mx-auto px-4 py-2.5 flex items-center gap-3">
            <button onClick={() => setLocation("/")}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-sm border border-border bg-muted text-muted-foreground hover:text-primary transition-colors text-xs font-bold">
              <ArrowLeft className="w-3.5 h-3.5" /> 返回
            </button>
            <Landmark className="w-4 h-4 text-primary" />
            <span className="font-bold text-sm text-primary tracking-tight">券商</span>
          </div>
        </header>
        <main className="max-w-screen-xl mx-auto px-4 py-5 space-y-4">
          {[1, 2, 3].map(i => (
            <Card key={i}><CardContent className="pt-6"><Skeleton className="h-24 w-full" /></CardContent></Card>
          ))}
        </main>
      </div>
    );
  }

  // ── 未连接空状态 ─────────────────────────────────────────────────────────
  if (status && !status.is_ready) {
    return (
      <div className="min-h-screen bg-background text-foreground font-mono">
        <header className="border-b border-border bg-card/60 backdrop-blur-sm sticky top-0 z-40">
          <div className="max-w-screen-xl mx-auto px-4 py-2.5 flex items-center gap-3">
            <button onClick={() => setLocation("/")}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-sm border border-border bg-muted text-muted-foreground hover:text-primary transition-colors text-xs font-bold">
              <ArrowLeft className="w-3.5 h-3.5" /> 返回
            </button>
            <Landmark className="w-4 h-4 text-primary" />
            <span className="font-bold text-sm text-primary tracking-tight">券商</span>
          </div>
        </header>
        <main className="max-w-screen-xl mx-auto px-4 py-10 flex items-center justify-center">
          <Card className="max-w-lg w-full border-destructive/20 bg-destructive/5">
            <CardContent className="pt-8 pb-8 text-center space-y-4">
              <AlertTriangle className="w-10 h-10 text-destructive mx-auto" />
              <div>
                <h2 className="text-lg font-bold text-destructive">券商未连接</h2>
                <p className="text-sm text-muted-foreground mt-2 max-w-sm mx-auto">
                  服务端尚未配置券商凭证。
                  请在服务器的 <code className="bg-muted px-1 rounded text-xs">.env</code> 文件中设置{" "}
                  <code className="bg-muted px-1 rounded text-xs">ALPACA_API_KEY_ID</code> 和{" "}
                  <code className="bg-muted px-1 rounded text-xs">ALPACA_API_SECRET_KEY</code>，
                  然后重启服务。
                </p>
              </div>
              <button onClick={() => setLocation("/")}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-sm border border-border bg-muted text-muted-foreground hover:text-primary transition-colors text-xs font-bold mt-2">
                <ArrowLeft className="w-3.5 h-3.5" /> 返回仪表盘
              </button>
            </CardContent>
          </Card>
        </main>
      </div>
    );
  }

  // ── 主页面 ───────────────────────────────────────────────────────────────
  const liveMode = status?.mode === "LIVE";
  const ledgerEntries = ledger.filter(e =>
    e.execution_mode === "REVIEW" || e.execution_mode === "LIVE"
  );

  return (
    <div className="min-h-screen bg-background text-foreground font-mono">
      {/* Header */}
      <header className="border-b border-border bg-card/60 backdrop-blur-sm sticky top-0 z-40">
        <div className="max-w-screen-xl mx-auto px-4 py-2.5 flex items-center gap-3">
          <button onClick={() => setLocation("/")}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-sm border border-border bg-muted text-muted-foreground hover:text-primary transition-colors text-xs font-bold">
            <ArrowLeft className="w-3.5 h-3.5" /> 返回
          </button>
          <Landmark className="w-4 h-4 text-primary" />
          <span className="font-bold text-sm text-primary tracking-tight">券商</span>

          {Boolean(error) && (
            <span className="text-[10px] text-destructive ml-2 truncate max-w-[300px]">{error}</span>
          )}

          <div className="ml-auto flex items-center gap-3">
            <button onClick={fetchData}
              className="relative flex items-center justify-center w-8 h-8 rounded-full border border-border hover:border-primary/60 transition-colors">
              <RefreshCw className="w-3.5 h-3.5 text-muted-foreground" />
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-screen-xl mx-auto px-4 py-5 space-y-4">
        {/* ── Connection + Mode card (most prominent) ──────────────────────── */}
        <Card className={liveMode ? "border-destructive/30" : "border-border"}>
          <CardContent className="pt-5 pb-5">
            <div className="flex flex-wrap items-center gap-4">
              {/* Broker name + connected badge */}
              <div className="flex items-center gap-2.5">
                <span className="text-sm font-bold text-foreground">
                  {status?.broker_name ?? "BROKER"}
                </span>
                <Badge variant="default"
                  className="bg-emerald-500/15 text-emerald-400 border-emerald-500/30 text-[10px]">
                  ● 已连接
                </Badge>
              </div>

              {/* Paper badge */}
              <Badge variant="outline" className="text-[10px] border-blue-500/30 text-blue-400 bg-blue-500/10">
                模拟盘
              </Badge>

              {/* Mode badge — the most visually dominant element */}
              <div className="flex items-center gap-2 ml-auto">
                {liveMode && (
                  <Radio className="w-3 h-3 text-destructive animate-pulse" />
                )}
                <span
                  className={`text-lg font-black tracking-widest uppercase px-3 py-1 rounded-sm border ${
                    liveMode
                      ? "text-destructive border-destructive/40 bg-destructive/10"
                      : "text-muted-foreground border-border bg-muted"
                  }`}
                >
                  {status?.mode === "LIVE" ? "LIVE · 实盘模拟" : "REVIEW · 预演"}
                </span>

                {/* Mode switch */}
                <div className="flex items-center gap-2 ml-3 pl-3 border-l border-border">
                  <span className="text-[10px] text-muted-foreground uppercase tracking-wider">REVIEW 预演</span>
                  <Switch
                    checked={liveMode}
                    onCheckedChange={handleModeToggle}
                    disabled={switchDisabled}
                  />
                  <span className="text-[10px] text-muted-foreground uppercase tracking-wider">LIVE 实盘模拟</span>
                </div>
              </div>
            </div>

            {!liveMode && (
              <p className="text-[10px] text-muted-foreground mt-3 border-t border-border/50 pt-3">
                在 REVIEW 预演模式下，订单只会做试运行，不会发送给券商。
                拨动开关即可启用模拟实盘交易。
              </p>
            )}
          </CardContent>
        </Card>

        {/* ── Account overview ─────────────────────────────────────────────── */}
        {account && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3">
            <Card>
              <CardHeader className="pb-1 px-3 sm:px-4 pt-3">
                <CardTitle className="text-[10px] sm:text-xs font-medium text-muted-foreground uppercase tracking-wider">
                  总资产
                </CardTitle>
              </CardHeader>
              <CardContent className="px-3 sm:px-4 pb-3">
                <div className="text-lg sm:text-xl font-bold tabular-nums">
                  {fmtDollar(account.balance.total_value)}
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-1 px-3 sm:px-4 pt-3">
                <CardTitle className="text-[10px] sm:text-xs font-medium text-muted-foreground uppercase tracking-wider">
                  现金
                </CardTitle>
              </CardHeader>
              <CardContent className="px-3 sm:px-4 pb-3">
                <div className="text-lg sm:text-xl font-bold text-emerald-400 tabular-nums">
                  {fmtDollar(account.balance.cash)}
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-1 px-3 sm:px-4 pt-3">
                <CardTitle className="text-[10px] sm:text-xs font-medium text-muted-foreground uppercase tracking-wider">
                  购买力
                </CardTitle>
              </CardHeader>
              <CardContent className="px-3 sm:px-4 pb-3">
                <div className="text-lg sm:text-xl font-bold text-blue-400 tabular-nums">
                  {fmtDollar(account.balance.buying_power)}
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardHeader className="pb-1 px-3 sm:px-4 pt-3">
                <CardTitle className="text-[10px] sm:text-xs font-medium text-muted-foreground uppercase tracking-wider">
                  持仓市值
                </CardTitle>
              </CardHeader>
              <CardContent className="px-3 sm:px-4 pb-3">
                <div className="text-lg sm:text-xl font-bold tabular-nums">
                  {fmtDollar(account.balance.positions_value)}
                </div>
              </CardContent>
            </Card>
          </div>
        )}

        {/* ── Open orders table ────────────────────────────────────────────── */}
        <Card>
          <CardHeader className="px-3 sm:px-6">
            <CardTitle className="text-sm sm:text-base">挂单</CardTitle>
          </CardHeader>
          <CardContent className="px-0 sm:px-6">
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-[10px] sm:text-xs">订单 ID</TableHead>
                    <TableHead className="text-[10px] sm:text-xs">品种</TableHead>
                    <TableHead className="text-[10px] sm:text-xs">方向</TableHead>
                    <TableHead className="text-[10px] sm:text-xs">数量</TableHead>
                    <TableHead className="text-[10px] sm:text-xs hidden sm:table-cell">价格</TableHead>
                    <TableHead className="text-[10px] sm:text-xs">状态</TableHead>
                    <TableHead className="text-[10px] sm:text-xs hidden md:table-cell">创建时间</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(account?.open_orders ?? []).length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={7} className="text-center text-muted-foreground py-8 text-xs">
                        暂无挂单
                      </TableCell>
                    </TableRow>
                  ) : (
                    account!.open_orders.map((order) => (
                      <TableRow key={order.id}>
                        <TableCell>
                          <span className="font-mono text-[10px] sm:text-xs text-muted-foreground">
                            {order.id.slice(0, 12)}…
                          </span>
                        </TableCell>
                        <TableCell>
                          <span className="font-mono font-medium text-xs sm:text-sm">{order.symbol}</span>
                        </TableCell>
                        <TableCell>
                          <Badge variant={order.side === "BUY" ? "default" : "destructive"}
                            className={`text-[10px] ${order.side === "BUY" ? "bg-emerald-500/15 text-emerald-400" : ""}`}>
                            {order.side}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          <span className="font-mono text-[10px] sm:text-xs tabular-nums">{order.qty}</span>
                        </TableCell>
                        <TableCell className="hidden sm:table-cell">
                          <span className="font-mono text-[10px] sm:text-xs tabular-nums">
                            {order.price > 0 ? fmtDollar(order.price) : "—"}
                          </span>
                        </TableCell>
                        <TableCell>
                          <Badge variant={orderStatusColor(order.status)}
                            className={`text-[10px] ${orderStatusClass(order.status)}`}>
                            {order.status}
                          </Badge>
                        </TableCell>
                        <TableCell className="hidden md:table-cell">
                          <span className="text-[10px] text-muted-foreground whitespace-nowrap">
                            {formatTimestamp(order.created_at)}
                          </span>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>

        {/* ── Execution log ────────────────────────────────────────────────── */}
        <Card>
          <CardHeader className="px-3 sm:px-6">
            <CardTitle className="text-sm sm:text-base">执行日志</CardTitle>
          </CardHeader>
          <CardContent className="px-0 sm:px-6">
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-[10px] sm:text-xs">信号</TableHead>
                    <TableHead className="text-[10px] sm:text-xs">品种</TableHead>
                    <TableHead className="text-[10px] sm:text-xs">形态</TableHead>
                    <TableHead className="text-[10px] sm:text-xs hidden sm:table-cell">模式</TableHead>
                    <TableHead className="text-[10px] sm:text-xs">结果</TableHead>
                    <TableHead className="text-[10px] sm:text-xs hidden sm:table-cell">时间</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {ledgerEntries.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} className="text-center text-muted-foreground py-8 text-xs">
                        暂无执行记录
                      </TableCell>
                    </TableRow>
                  ) : (
                    ledgerEntries.map((entry) => (
                      <TableRow key={entry.id}>
                        <TableCell>
                          <span className="font-mono text-[10px] sm:text-xs text-muted-foreground">
                            {entry.id.slice(0, 8)}…
                          </span>
                        </TableCell>
                        <TableCell>
                          <span className="font-mono font-medium text-xs sm:text-sm">{entry.symbol}</span>
                        </TableCell>
                        <TableCell>
                          <Badge variant="secondary" className="font-mono text-[10px] sm:text-xs">
                            {entry.setup_type}
                          </Badge>
                        </TableCell>
                        <TableCell className="hidden sm:table-cell">
                          <Badge variant="outline"
                            className={`text-[10px] ${
                              entry.execution_mode === "LIVE"
                                ? "border-destructive/30 text-destructive bg-destructive/5"
                                : "border-muted-foreground/30 text-muted-foreground"
                            }`}>
                            {entry.execution_mode === "LIVE" && (
                              <Radio className="w-2 h-2 inline mr-1" />
                            )}
                            {entry.execution_mode === "LIVE" ? "LIVE 实盘模拟" : "REVIEW 预演"}
                          </Badge>
                        </TableCell>
                        <TableCell>
                          {!entry.outcome ? (
                            <Badge variant="outline" className="text-[10px]">待定</Badge>
                          ) : entry.outcome.win ? (
                            <Badge variant="default" className="text-[10px] bg-emerald-500/15 text-emerald-400">
                              盈利
                            </Badge>
                          ) : (
                            <Badge variant="destructive" className="text-[10px]">亏损</Badge>
                          )}
                        </TableCell>
                        <TableCell className="hidden sm:table-cell">
                          <span className="text-[10px] text-muted-foreground whitespace-nowrap">
                            {formatTimestamp(entry.created_at)}
                          </span>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      </main>

      {/* ── LIVE confirmation dialog ────────────────────────────────────────── */}
      <AlertDialog open={liveDialogOpen} onOpenChange={setLiveDialogOpen}>
        <AlertDialogContent className="font-mono">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-destructive">
              <AlertTriangle className="w-5 h-5" />
              切换到 LIVE 模拟实盘
            </AlertDialogTitle>
            <AlertDialogDescription className="space-y-3 text-sm">
              <p>
                你即将启用 <strong>LIVE</strong> 模拟实盘交易模式。
                订单会发送到 Alpaca 的模拟盘 API，在模拟市场中撮合成交 ——
                这不是真实资金交易，但会成交并影响你的模拟账户余额。
              </p>
              <p>
                请在下方输入 <code className="bg-muted px-1.5 py-0.5 rounded text-destructive font-bold">LIVE</code>{" "}
                以确认：
              </p>
              <Input
                value={liveConfirm}
                onChange={(e) => setLiveConfirm(e.target.value)}
                placeholder='输入 "LIVE" 以确认'
                className="font-mono text-sm"
                autoFocus
              />
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="text-xs">取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmLiveSwitch}
              disabled={liveConfirm !== "LIVE"}
              className="text-xs bg-destructive text-destructive-foreground hover:bg-destructive/80 disabled:opacity-40"
            >
              切换到 LIVE
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
