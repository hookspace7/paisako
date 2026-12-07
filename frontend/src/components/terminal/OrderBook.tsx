import { useEffect, useState } from "react"
import { getCryptoOrderBook, type BookLevel, type OrderBook as Book } from "../../api/market"

type Props = {
  symbol: string
  digits: number
  lastPrice?: number
  onPickPrice: (price: number) => void
  onTop?: (top: { bid?: number; ask?: number }) => void
}

const ROWS = 11

function fmt(value: number, digits: number) {
  return value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

function size(value: number) {
  return value.toLocaleString("en-US", { maximumFractionDigits: 0 })
}

function Level({ row, max, side, digits, onPick }: { row: BookLevel; max: number; side: "bid" | "ask"; digits: number; onPick: (price: number) => void }) {
  const width = max > 0 ? Math.min(100, (row.total / max) * 100) : 0
  return (
    <button
      type="button"
      onClick={() => onPick(row.price)}
      title="Use this price for a limit order"
      className="relative grid h-[22px] w-full grid-cols-3 items-center px-3 text-right text-[12px] tabular-nums transition-colors hover:bg-term-hover"
    >
      <span className={`absolute inset-y-0 right-0 ${side === "bid" ? "bg-term-buy/10" : "bg-term-sell/10"}`} style={{ width: `${width}%` }} aria-hidden />
      <span className={`relative text-left font-medium ${side === "bid" ? "text-term-buy" : "text-term-sell"}`}>{fmt(row.price, digits)}</span>
      <span className="relative text-term-text">{size(row.size)}</span>
      <span className="relative text-term-muted">{size(row.total)}</span>
    </button>
  )
}

export default function OrderBook({ symbol, digits, lastPrice, onPickPrice, onTop }: Props) {
  const [tab, setTab] = useState<"book" | "trades">("book")
  const [book, setBook] = useState<Book>()
  const [error, setError] = useState(false)

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    setBook(undefined)
    setError(false)
    async function load() {
      try {
        const next = await getCryptoOrderBook(symbol, ROWS)
        if (active) {
          setBook(next)
          setError(false)
        }
      } catch {
        if (active) setError(true)
      } finally {
        if (active) timer = setTimeout(load, 2500)
      }
    }
    void load()
    return () => { active = false; clearTimeout(timer) }
  }, [symbol])

  const asks = (book?.asks ?? []).slice(0, ROWS)
  const bids = (book?.bids ?? []).slice(0, ROWS)
  const max = Math.max(asks[asks.length - 1]?.total ?? 0, bids[bids.length - 1]?.total ?? 0)
  const bestBid = bids[0]?.price
  const bestAsk = asks[0]?.price
  const spread = bestBid && bestAsk ? bestAsk - bestBid : undefined

  useEffect(() => { onTop?.({ bid: bestBid, ask: bestAsk }) }, [bestBid, bestAsk, onTop])
  const lastTrade = book?.trades[0]
  const last = lastPrice ?? lastTrade?.price

  return (
    <section className="flex min-h-0 flex-col rounded-xl border border-term-line bg-term-panel" aria-label="Order book">
      <div className="flex items-center gap-5 border-b border-term-line px-3" role="tablist">
        {(["book", "trades"] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tab === value}
            onClick={() => setTab(value)}
            className={`-mb-px h-10 border-b-2 text-[13px] font-semibold transition-colors ${tab === value ? "border-brand text-term-text" : "border-transparent text-term-muted hover:text-term-text"}`}
          >
            {value === "book" ? "Order book" : "Recent trades"}
          </button>
        ))}
      </div>

      {tab === "book" ? (
        <>
          <div className="grid grid-cols-3 px-3 py-2 text-right text-[11px] text-term-subtle">
            <span className="text-left">Price</span><span>Size (lots)</span><span>Total</span>
          </div>
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex flex-col-reverse">
              {asks.map((row) => <Level key={`a${row.price}`} row={row} max={max} side="ask" digits={digits} onPick={onPickPrice} />)}
            </div>
            <div className="my-1 flex items-center justify-between border-y border-term-line bg-term-raised px-3 py-2">
              <span className={`text-[17px] font-semibold tabular-nums ${lastTrade?.side === "SELL" ? "text-term-sell" : "text-term-buy"}`}>
                {last ? fmt(last, digits) : "--"}
              </span>
              <span className="text-[11px] text-term-muted">Spread {spread !== undefined ? fmt(spread, digits) : "--"}</span>
            </div>
            <div>
              {bids.map((row) => <Level key={`b${row.price}`} row={row} max={max} side="bid" digits={digits} onPick={onPickPrice} />)}
            </div>
            {!book && <p className="px-3 py-6 text-center text-xs text-term-muted">{error ? "Order book unavailable. Retrying." : "Loading order book..."}</p>}
          </div>
        </>
      ) : (
        <>
          <div className="grid grid-cols-3 px-3 py-2 text-right text-[11px] text-term-subtle">
            <span className="text-left">Price</span><span>Size (lots)</span><span>Time</span>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {(book?.trades ?? []).map((trade, index) => (
              <div key={`${trade.time}-${index}`} className="grid h-[22px] grid-cols-3 items-center px-3 text-right text-[12px] tabular-nums">
                <span className={`text-left font-medium ${trade.side === "BUY" ? "text-term-buy" : "text-term-sell"}`}>{fmt(trade.price, digits)}</span>
                <span className="text-term-text">{size(trade.size)}</span>
                <span className="text-term-muted">{trade.time ? new Date(trade.time).toLocaleTimeString([], { hour12: false }) : "--"}</span>
              </div>
            ))}
            {!book?.trades.length && <p className="px-3 py-6 text-center text-xs text-term-muted">{error ? "Trades unavailable. Retrying." : "Loading trades..."}</p>}
          </div>
        </>
      )}
    </section>
  )
}
