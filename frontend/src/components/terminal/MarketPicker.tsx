import { useEffect, useRef, useState } from "react"
import { ChevronDown, Search, Star } from "lucide-react"
import type { CryptoProduct, Quote } from "../../api/market"

const PAGE = 8

type Props = {
  products: CryptoProduct[]
  symbol: string
  favorites: string[]
  quotes: Record<string, Quote>
  quoteKey: (symbol: string) => string
  onSelect: (symbol: string) => void
  onToggleFavorite: (symbol: string) => void
  onVisibleChange: (symbols: string[]) => void
}

function price(value?: number) {
  return typeof value === "number" && value > 0 ? value.toLocaleString("en-US", { maximumFractionDigits: value < 1 ? 5 : 2 }) : "--"
}

export default function MarketPicker({ products, symbol, favorites, quotes, quoteKey, onSelect, onToggleFavorite, onVisibleChange }: Props) {
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<"Watchlist" | "All">("Watchlist")
  const [search, setSearch] = useState("")
  const [page, setPage] = useState(0)
  const root = useRef<HTMLDivElement>(null)
  const selected = products.find((item) => item.symbol === symbol)

  const filtered = products.filter((item) => search.trim()
    ? `${item.symbol} ${item.label}`.toLowerCase().includes(search.trim().toLowerCase())
    : tab === "All" || favorites.includes(item.symbol))
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE))
  const current = Math.min(page, pages - 1)
  const rows = filtered.slice(current * PAGE, current * PAGE + PAGE)
  const visibleKey = open ? rows.map((row) => row.symbol).join(",") : ""

  useEffect(() => {
    onVisibleChange(visibleKey ? visibleKey.split(",") : [])
  }, [visibleKey, onVisibleChange])

  useEffect(() => {
    if (!open) return
    const close = (event: MouseEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false) }
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false) }
    document.addEventListener("mousedown", close)
    document.addEventListener("keydown", escape)
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", escape) }
  }, [open])

  return (
    <div ref={root} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex items-center gap-3 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-term-hover"
      >
        <span className="flex h-9 w-9 items-center justify-center rounded-full bg-brand/15 text-[11px] font-bold text-brand">{symbol.replace(/USD.*$/, "").slice(0, 4)}</span>
        <span>
          <span className="flex items-center gap-1.5 text-[17px] font-semibold text-term-text">{symbol} <ChevronDown size={16} className={`text-term-muted transition-transform ${open ? "rotate-180" : ""}`} /></span>
          <span className="block text-xs text-term-muted">{selected?.label || "Delta perpetual"}</span>
        </span>
      </button>

      {open && (
        <div className="absolute left-0 top-full z-50 mt-2 w-[min(92vw,380px)] overflow-hidden rounded-xl border border-term-line bg-term-panel shadow-[0_24px_60px_-20px_rgba(0,0,0,0.7)]">
          <div className="p-3">
            <label className="flex h-10 items-center gap-2 rounded-lg border border-term-line bg-term-raised px-3 text-term-muted focus-within:border-brand">
              <Search size={15} />
              <input
                autoFocus
                aria-label="Search markets"
                value={search}
                onChange={(event) => { setPage(0); setSearch(event.target.value) }}
                placeholder="Search BTC, ETH, gold..."
                className="w-full bg-transparent text-sm text-term-text outline-none placeholder:text-term-subtle"
              />
            </label>
            <div className="mt-3 flex gap-1 rounded-lg bg-term-raised p-1">
              {(["Watchlist", "All"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={tab === value && !search}
                  onClick={() => { setSearch(""); setPage(0); setTab(value) }}
                  className={`h-8 flex-1 rounded-md text-xs font-semibold transition-colors ${tab === value && !search ? "bg-term-hover text-term-text" : "text-term-muted hover:text-term-text"}`}
                >
                  {value === "Watchlist" ? `Watchlist (${favorites.length})` : "All markets"}
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-[1fr_auto_auto] gap-x-4 border-y border-term-line px-4 py-2 text-[11px] text-term-subtle">
            <span>Contract</span><span className="text-right">Last</span><span className="w-14 text-right">24h</span>
          </div>
          <ul role="listbox" aria-label="Markets" className="max-h-[360px] overflow-y-auto py-1">
            {rows.map((item) => {
              const quote = quotes[quoteKey(item.symbol)]
              const change = typeof quote?.change_24h === "number" ? quote.change_24h : undefined
              const fav = favorites.includes(item.symbol)
              return (
                <li key={item.symbol} role="option" aria-selected={item.symbol === symbol} className={`flex items-center ${item.symbol === symbol ? "bg-term-hover" : "hover:bg-term-raised"}`}>
                  <button
                    type="button"
                    aria-label={`${fav ? "Remove" : "Add"} ${item.symbol} ${fav ? "from" : "to"} watchlist`}
                    aria-pressed={fav}
                    onClick={() => onToggleFavorite(item.symbol)}
                    className="grid h-11 w-10 shrink-0 place-items-center text-term-subtle hover:text-[#F5B841]"
                  >
                    <Star size={14} className={fav ? "fill-[#F5B841] text-[#F5B841]" : ""} />
                  </button>
                  <button
                    type="button"
                    onClick={() => { onSelect(item.symbol); setOpen(false); setSearch("") }}
                    className="grid min-w-0 flex-1 grid-cols-[1fr_auto_auto] items-center gap-x-4 py-2 pr-4 text-left"
                  >
                    <span className="min-w-0">
                      <span className="block text-[13px] font-semibold text-term-text">{item.symbol}</span>
                      <span className="block truncate text-[11px] text-term-muted">{item.label}</span>
                    </span>
                    <span className="text-right text-[13px] tabular-nums text-term-text">{price(quote?.last_price)}</span>
                    <span className={`w-14 text-right text-[12px] tabular-nums ${change === undefined ? "text-term-subtle" : change >= 0 ? "text-term-buy" : "text-term-sell"}`}>
                      {change === undefined ? "--" : `${change >= 0 ? "+" : ""}${change.toFixed(2)}%`}
                    </span>
                  </button>
                </li>
              )
            })}
            {!rows.length && <li className="px-4 py-8 text-center text-xs text-term-muted">{search ? "No matching contracts." : "Star contracts in All markets to build your watchlist."}</li>}
          </ul>
          {pages > 1 && (
            <div className="flex items-center justify-between border-t border-term-line px-4 py-2 text-xs text-term-muted">
              <button type="button" disabled={current === 0} onClick={() => setPage(current - 1)} className="font-semibold text-brand disabled:text-term-subtle">Previous</button>
              <span>{current + 1} / {pages}</span>
              <button type="button" disabled={current === pages - 1} onClick={() => setPage(current + 1)} className="font-semibold text-brand disabled:text-term-subtle">Next</button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
