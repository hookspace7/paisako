import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { ArrowUpRight, Maximize2, Minimize2, Minus, Plus, PlugZap, RefreshCw } from 'lucide-react'
import { Link } from 'react-router-dom'
import { getBrokerOverview, type BrokerOverview } from '../api/account'
import { apiErrorInfo } from '../api/errors'
import { getCryptoTickers, getCryptoUniverse, getDeltaOrderTicket, type CryptoProduct, type DeltaOrderTicket, type Quote } from '../api/market'
import { cancelOrder, closePosition, placeOrder, type Order, type PlaceOrderRequest } from '../api/orders'
import { useAuth } from '../hooks/useAuth'
import ChartWithControls from './ChartWithControls'
import Modal from './Modal'
import MarketPicker from './terminal/MarketPicker'
import OrderBook from './terminal/OrderBook'
import './HostMarketTerminal.css'

const featured: CryptoProduct[] = [
  { symbol: 'BTCUSD', label: 'Bitcoin', kind: 'crypto' },
  { symbol: 'ETHUSD', label: 'Ethereum', kind: 'crypto' },
  { symbol: 'SOLUSD', label: 'Solana', kind: 'crypto' },
  { symbol: 'XAUTUSD', label: 'Gold perpetual', kind: 'gold' },
]
const QUICK_LOTS = [1, 5, 10, 25, 50]
const marketKey = (symbol: string) => 'DELTA:' + symbol.replace(/^DELTA:/, '')
const price = (value?: number | null, digits = 8) => typeof value === 'number' && Number.isFinite(value)
  ? value.toLocaleString('en-US', { maximumFractionDigits: digits }) : '—'
const fixed = (value: number | undefined, digits: number) => typeof value === 'number' && Number.isFinite(value) && value > 0
  ? value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }) : '—'
const compactUsd = (value?: number) => typeof value === 'number' && value > 0
  ? '$' + value.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 2 }) : '—'
const guessDigits = (value?: number) => !value ? 2 : value >= 1000 ? 1 : value >= 10 ? 2 : value >= 1 ? 3 : 5
const isPending = (order: Order) => ['OPEN', 'PENDING', 'TRIGGER PENDING', 'TRIGGER_PENDING', 'NEW', 'UNTRIGGERED', 'PARTIALLY_FILLED'].includes(order.status)
type Position = BrokerOverview['positions'][number]
type Action = { kind: 'order'; order: PlaceOrderRequest } | { kind: 'close'; position: Position } | { kind: 'cancel'; order: Order }

function Stat({ label, children, tone }: { label: string; children: ReactNode; tone?: 'buy' | 'sell' }) {
  return (
    <div className="min-w-0 shrink-0">
      <dt className="text-[11px] text-term-subtle">{label}</dt>
      <dd className={`mt-0.5 text-[13px] font-medium tabular-nums ${tone === 'buy' ? 'text-term-buy' : tone === 'sell' ? 'text-term-sell' : 'text-term-text'}`}>{children}</dd>
    </div>
  )
}

function Row({ label, children, tone }: { label: string; children: ReactNode; tone?: 'buy' | 'sell' }) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5 text-[12px]">
      <dt className="text-term-muted">{label}</dt>
      <dd className={`text-right font-medium tabular-nums ${tone === 'buy' ? 'text-term-buy' : tone === 'sell' ? 'text-term-sell' : 'text-term-text'}`}>{children}</dd>
    </div>
  )
}

export default function HostMarketTerminal() {
  const { user } = useAuth()
  const connected = user?.broker === 'delta'
  const [products, setProducts] = useState(featured)
  const [symbol, setSymbol] = useState(featured[0].symbol)
  const [favorites, setFavorites] = useState(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem('tradehook-terminal-watchlist') || 'null')
      if (Array.isArray(saved) && saved.every(item => typeof item === 'string')) return saved as string[]
    } catch { /* The default watchlist is available without storage. */ }
    return featured.map(item => item.symbol)
  })
  const [pickerSymbols, setPickerSymbols] = useState<string[]>([])
  const [expanded, setExpanded] = useState(false)
  const [quotes, setQuotes] = useState<Record<string, Quote>>({})
  const [quoteTime, setQuoteTime] = useState<number>()
  const [quoteError, setQuoteError] = useState(false)
  const [ticketSnapshot, setTicketSnapshot] = useState<{ ticket: DeltaOrderTicket; at: number }>()
  const [bookTop, setBookTop] = useState<{ bid?: number; ask?: number }>({})
  const [account, setAccount] = useState<BrokerOverview>()
  const [accountError, setAccountError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [tab, setTab] = useState<'Positions' | 'Open orders' | 'Fills'>('Positions')
  const [selectedOnly, setSelectedOnly] = useState(false)
  const [side, setSide] = useState<'BUY' | 'SELL'>('BUY')
  const [orderType, setOrderType] = useState<'MARKET' | 'LIMIT'>('MARKET')
  const [quantity, setQuantity] = useState('1')
  const [limit, setLimit] = useState('')
  const [action, setAction] = useState<Action>()
  const [saving, setSaving] = useState(false)
  const lock = useRef(false)
  const [notice, setNotice] = useState<{ error: boolean; text: string }>()

  useEffect(() => {
    let active = true
    getCryptoUniverse().then(rows => {
      if (active && rows.length) setProducts(Array.from(new Map([...featured, ...rows].map(row => [row.symbol, row])).values()))
    }).catch(() => {})
    return () => { active = false }
  }, [])

  // The selected contract stays in the quote batch; picker rows are only fetched while the picker is open.
  const quoteKeys = [...new Set([symbol, ...pickerSymbols])].map(marketKey).join(',')
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    async function tick() {
      try {
        const rows = await getCryptoTickers(quoteKeys.split(','))
        if (active) {
          setQuotes(current => ({ ...current, ...rows }))
          setQuoteTime(Date.now())
          setQuoteError(!rows[marketKey(symbol)]?.last_price)
        }
      } catch {
        if (active) setQuoteError(true)
      } finally {
        if (active) timer = setTimeout(tick, 5000)
      }
    }
    void tick()
    return () => { active = false; clearTimeout(timer) }
  }, [quoteKeys, symbol])

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    setTicketSnapshot(undefined)
    if (!connected) return
    async function refreshTicket() {
      try {
        const ticket = await getDeltaOrderTicket(symbol)
        if (active) setTicketSnapshot({ ticket, at: Date.now() })
      } catch {
        if (active) setTicketSnapshot(undefined)
      } finally {
        if (active) timer = setTimeout(refreshTicket, 4000)
      }
    }
    void refreshTicket()
    return () => { active = false; clearTimeout(timer) }
  }, [connected, symbol, user?.user_id])

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    if (!connected) {
      setAccount(undefined)
      setAccountError('')
      return
    }
    async function loadAccount() {
      try {
        const next = await getBrokerOverview()
        if (active) {
          setAccount(next)
          setAccountError(next.cached || next.errors?.positions || next.errors?.orders || next.errors?.trades
            ? 'Some broker data is unavailable. Check the status of any outstanding orders.' : '')
        }
      } catch (error) {
        if (active) setAccountError(apiErrorInfo(error, 'Account data could not be refreshed.').message)
      } finally {
        if (active) timer = setTimeout(loadAccount, 15000)
      }
    }
    void loadAccount()
    return () => { active = false; clearTimeout(timer) }
  }, [connected, refresh, user?.user_id])

  function toggleFavorite(next: string) {
    const updated = favorites.includes(next) ? favorites.filter(item => item !== next) : [...favorites, next]
    setFavorites(updated)
    try { localStorage.setItem('tradehook-terminal-watchlist', JSON.stringify(updated)) } catch { /* Storage can be disabled. */ }
  }

  function selectSymbol(next: string) {
    const clean = next.replace(/^DELTA:/, '')
    if (clean === symbol) return
    setSymbol(clean)
    setLimit('')
  }

  const handlePickerVisible = useCallback((symbols: string[]) => {
    setPickerSymbols(current => current.join(',') === symbols.join(',') ? current : symbols)
  }, [])

  function review(event: FormEvent) {
    event.preventDefault()
    if (!ticketReady || lock.current || Date.now() - (ticketSnapshot?.at ?? 0) > 12000) return
    const size = Number(quantity)
    const limitPrice = Number(limit)
    if (!Number.isSafeInteger(size) || size < 1 || (orderType === 'LIMIT' && (!Number.isFinite(limitPrice) || limitPrice <= 0))) return
    setAction({ kind: 'order', order: {
      symbol: marketKey(symbol), transaction_type: side, quantity: size, order_type: orderType,
      product: 'NRML', ...(orderType === 'LIMIT' ? { price: limitPrice } : {}),
      tag: 'th' + crypto.randomUUID().replace(/-/g, '').slice(0, 27),
    } })
  }

  async function submit() {
    if (!action || lock.current || !connected) return
    if (action.kind === 'order' && (!ticketReady || Date.now() - (ticketSnapshot?.at ?? 0) > 12000)) {
      setAction(undefined)
      setNotice({ error: true, text: 'Delta quote is unavailable or stale. Wait for a fresh quote and review the order again.' })
      return
    }
    lock.current = true
    setSaving(true)
    setNotice(undefined)
    try {
      if (action.kind === 'cancel') {
        await cancelOrder(action.order.order_id)
        setNotice({ error: false, text: 'Cancellation requested. Check open orders and fills for the final status.' })
      } else {
        const result = action.kind === 'order' ? await placeOrder(action.order) : await closePosition({
          symbol: marketKey(action.position.tradingsymbol), quantity: Math.abs(action.position.quantity),
          transaction_type: action.position.quantity > 0 ? 'SELL' : 'BUY', product: 'NRML', order_type: 'MARKET',
        })
        if (!result.order_id) throw new Error('Missing broker order reference')
        setNotice({ error: false, text: `Order ${result.order_id} submitted. Confirmed fills enter the subscriber copy queue.` })
        setTab(action.kind === 'order' && action.order.order_type === 'LIMIT' ? 'Open orders' : 'Fills')
      }
    } catch (error) {
      const detail = apiErrorInfo(error, 'Broker response could not be confirmed.')
      setNotice({ error: true, text: `${detail.message} Check open orders and fills before submitting again.` })
    } finally {
      setAction(undefined)
      setRefresh(value => value + 1)
      lock.current = false
      setSaving(false)
    }
  }

  const quote = quotes[marketKey(symbol)]
  const ticket = ticketSnapshot?.ticket.symbol === symbol ? ticketSnapshot.ticket : undefined
  const { bid, ask } = ticket ?? {}
  const shownBid = bid ?? bookTop.bid
  const shownAsk = ask ?? bookTop.ask
  const quoteDigits = ticket ? ticket.tickSize.split('.')[1]?.replace(/0+$/, '').length ?? 0 : guessDigits(quote?.last_price)
  const estimatePrice = orderType === 'LIMIT' ? Number(limit) : side === 'BUY' ? ask : bid
  const lots = Number(quantity)
  const assetUnits = ticket && lots > 0 ? lots * ticket.contractValue : 0
  const estimatedNotional = ticket?.linear && estimatePrice && assetUnits > 0 ? estimatePrice * assetUnits : undefined
  const match = (row: { tradingsymbol: string }) => !selectedOnly || marketKey(row.tradingsymbol) === marketKey(symbol)
  const positions = account?.positions.filter(match) ?? []
  const orders = account?.orders.filter(row => isPending(row) && match(row)) ?? []
  const fills = account?.trades.filter(match) ?? []
  const currency = account?.balances.currency || ''
  const balance = (value?: number) => typeof value === 'number' ? `${price(value, 2)} ${currency}` : '—'
  const ticketReady = connected && !!ticket?.fresh && !!ticket?.tradable && !!(side === 'BUY' ? ask && ask > 0 : bid && bid > 0) && !saving
  const actionTitle = action?.kind === 'close' ? 'Review position close' : action?.kind === 'cancel' ? 'Cancel open order' : 'Review order'
  const change = typeof quote?.change_24h === 'number' ? quote.change_24h : undefined
  const changeTone = change === undefined ? undefined : change >= 0 ? 'buy' : 'sell'
  const buy = side === 'BUY'
  const funding = typeof quote?.funding_rate === 'number' ? quote.funding_rate : undefined
  const unrealized = account?.errors?.positions ? undefined : account?.pnl.unrealized
  const blockedReason = !connected ? '' : saving ? 'Sending order...' : !ticket ? 'Waiting for a live quote from your Delta account.'
    : !ticket.tradable ? 'This Delta contract is not open for trading.' : !ticket.fresh ? 'Delta quote is stale. Waiting for a fresh one.' : ''
  const step = (delta: number) => setQuantity(String(Math.max(1, (Number.isSafeInteger(lots) && lots > 0 ? lots : 1) + delta)))
  const pickPrice = (value: number) => {
    setOrderType('LIMIT')
    setLimit(String(value))
  }
  const confirmOrder = action?.kind === 'order' ? action.order : undefined

  return <div className="market-terminal font-ui text-term-text">
    <header className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-xl border border-term-line bg-term-panel px-3 py-2.5">
      <MarketPicker
        products={products}
        symbol={symbol}
        favorites={favorites}
        quotes={quotes}
        quoteKey={marketKey}
        onSelect={selectSymbol}
        onToggleFavorite={toggleFavorite}
        onVisibleChange={handlePickerVisible}
      />
      <div className="min-w-[130px]">
        <p className={`text-[22px] font-semibold leading-none tabular-nums ${changeTone === 'sell' ? 'text-term-sell' : changeTone === 'buy' ? 'text-term-buy' : 'text-term-text'}`}>{fixed(quote?.last_price, quoteDigits)}</p>
        <p className={`mt-1 text-xs tabular-nums ${changeTone === 'sell' ? 'text-term-sell' : changeTone === 'buy' ? 'text-term-buy' : 'text-term-muted'}`}>
          {quoteError ? 'Quote unavailable' : change !== undefined ? `${change >= 0 ? '+' : ''}${change.toFixed(2)}% · 24h` : quoteTime ? 'Delta India' : 'Loading quote'}
        </p>
      </div>
      <dl className="terminal-stats flex min-w-0 flex-1 gap-6 overflow-x-auto">
        <Stat label="Mark price">{fixed(quote?.mark_price, quoteDigits)}</Stat>
        <Stat label="Index price">{fixed(quote?.spot_price as number | undefined, quoteDigits)}</Stat>
        <Stat label="24h high">{fixed(quote?.ohlc?.high, quoteDigits)}</Stat>
        <Stat label="24h low">{fixed(quote?.ohlc?.low, quoteDigits)}</Stat>
        <Stat label="24h volume">{compactUsd(quote?.turnover_usd as number | undefined)}</Stat>
        <Stat label="Open interest">{compactUsd(quote?.open_interest_usd as number | undefined)}</Stat>
        <Stat label="Funding" tone={funding === undefined ? undefined : funding >= 0 ? 'buy' : 'sell'}>{funding === undefined ? '—' : `${funding.toFixed(4)}%`}</Stat>
      </dl>
      <div className="ml-auto flex items-center gap-2">
        <Link to="/dashboard#host-records" className="hidden items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-term-muted hover:bg-term-hover hover:text-term-text sm:inline-flex">Copy activity <ArrowUpRight size={13} /></Link>
        <Link to="/account" className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold ${connected ? 'bg-term-buy/10 text-term-buy' : 'bg-brand/15 text-brand'}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${connected ? 'bg-term-buy' : 'bg-brand'}`} aria-hidden />{connected ? 'Delta connected' : 'Connect Delta'}
        </Link>
      </div>
    </header>

    <div className={`terminal-grid mt-2 ${expanded ? 'terminal-expanded' : ''}`}>
      <section className="terminal-chart relative min-w-0 overflow-hidden rounded-xl border border-term-line bg-term-panel" aria-label="Market chart">
        <button type="button" className="absolute right-2 top-2 z-10 grid h-8 w-8 place-items-center rounded-md text-term-muted hover:bg-term-hover hover:text-term-text" aria-label={expanded ? 'Restore layout' : 'Expand chart'} title={expanded ? 'Restore layout' : 'Expand chart'} onClick={() => setExpanded(value => !value)}>
          {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
        </button>
        <ChartWithControls symbol={marketKey(symbol)} variant="dark" initialInterval="15minute" compactHeader collapsibleAnalysis height={expanded ? 600 : 470} liveLtp={!quoteError ? quote?.last_price : null} />
      </section>

      <div className="terminal-book min-h-0">
        <OrderBook symbol={symbol} digits={quoteDigits} lastPrice={quote?.last_price || undefined} onPickPrice={pickPrice} onTop={setBookTop} />
      </div>

      <aside className="terminal-ticket flex flex-col rounded-xl border border-term-line bg-term-panel" aria-label="Order ticket">
        <div className="grid grid-cols-2 gap-1 p-3 pb-0" role="group" aria-label="Order side">
          <button type="button" aria-pressed={buy} onClick={() => setSide('BUY')} className={`h-10 rounded-lg text-sm font-semibold transition-colors ${buy ? 'bg-term-buy text-[#04140D]' : 'bg-term-raised text-term-muted hover:text-term-text'}`}>Buy / Long</button>
          <button type="button" aria-pressed={!buy} onClick={() => setSide('SELL')} className={`h-10 rounded-lg text-sm font-semibold transition-colors ${!buy ? 'bg-term-sell text-white' : 'bg-term-raised text-term-muted hover:text-term-text'}`}>Sell / Short</button>
        </div>

        <form onSubmit={review} className="flex flex-1 flex-col p-3">
          <div className="flex gap-5 border-b border-term-line" role="group" aria-label="Order type">
            {(['MARKET', 'LIMIT'] as const).map(type => (
              <button key={type} type="button" aria-pressed={orderType === type} onClick={() => setOrderType(type)} className={`-mb-px h-9 border-b-2 text-[13px] font-semibold transition-colors ${orderType === type ? 'border-brand text-term-text' : 'border-transparent text-term-muted hover:text-term-text'}`}>
                {type === 'MARKET' ? 'Market' : 'Limit'}
              </button>
            ))}
          </div>

          <div className="mt-3 grid grid-cols-2 gap-2 text-[11px]">
            <button type="button" onClick={() => shownBid && pickPrice(shownBid)} disabled={!shownBid} className="rounded-lg bg-term-raised px-2.5 py-2 text-left disabled:cursor-default">
              <span className="block text-term-subtle">Best bid</span><span className="block text-[13px] font-semibold tabular-nums text-term-buy">{fixed(shownBid ?? undefined, quoteDigits)}</span>
            </button>
            <button type="button" onClick={() => shownAsk && pickPrice(shownAsk)} disabled={!shownAsk} className="rounded-lg bg-term-raised px-2.5 py-2 text-right disabled:cursor-default">
              <span className="block text-term-subtle">Best ask</span><span className="block text-[13px] font-semibold tabular-nums text-term-sell">{fixed(shownAsk ?? undefined, quoteDigits)}</span>
            </button>
          </div>

          {orderType === 'LIMIT' ? (
            <label className="mt-3 block">
              <span className="flex items-center justify-between text-[12px] text-term-muted">Limit price
                <button type="button" disabled={!(buy ? shownBid : shownAsk)} onClick={() => { const best = buy ? shownBid : shownAsk; if (best) setLimit(String(best)) }} className="text-[11px] font-semibold text-brand disabled:text-term-subtle">Use best {buy ? 'bid' : 'ask'}</button>
              </span>
              <span className="mt-1.5 flex h-11 items-center rounded-lg border border-term-line bg-term-raised px-3 focus-within:border-brand">
                <input required type="number" inputMode="decimal" min={ticket?.tickSize || '0'} step={ticket?.tickSize || 'any'} value={limit} onChange={event => setLimit(event.target.value)} placeholder="0.00" className="w-full bg-transparent text-[15px] font-medium tabular-nums text-term-text outline-none placeholder:text-term-subtle" />
                <span className="text-xs text-term-muted">{ticket?.quoteCurrency || 'USD'}</span>
              </span>
            </label>
          ) : (
            <div className="mt-3 flex h-11 items-center justify-between rounded-lg border border-dashed border-term-line px-3 text-[12px] text-term-muted">
              <span>Price</span><span>Best available ({buy ? 'ask' : 'bid'} {fixed((buy ? shownAsk : shownBid) ?? undefined, quoteDigits)})</span>
            </div>
          )}

          <label className="mt-3 block">
            <span className="flex items-center justify-between text-[12px] text-term-muted">Quantity
              {ticket && assetUnits > 0 && <span className="tabular-nums">≈ {price(assetUnits, 6)} {ticket.contractUnitCurrency}</span>}
            </span>
            <span className="mt-1.5 flex h-11 items-center rounded-lg border border-term-line bg-term-raised focus-within:border-brand">
              <button type="button" onClick={() => step(-1)} aria-label="Decrease quantity" className="grid h-full w-10 place-items-center text-term-muted hover:text-term-text"><Minus size={15} /></button>
              <input required type="number" inputMode="numeric" min="1" step="1" value={quantity} onChange={event => setQuantity(event.target.value)} aria-label="Quantity in lots" className="w-full bg-transparent text-center text-[15px] font-medium tabular-nums text-term-text outline-none" />
              <span className="pr-1 text-xs text-term-muted">Lots</span>
              <button type="button" onClick={() => step(1)} aria-label="Increase quantity" className="grid h-full w-10 place-items-center text-term-muted hover:text-term-text"><Plus size={15} /></button>
            </span>
          </label>
          <div className="mt-2 grid grid-cols-5 gap-1.5">
            {QUICK_LOTS.map(value => (
              <button key={value} type="button" onClick={() => setQuantity(String(value))} className={`h-7 rounded-md text-[11px] font-semibold transition-colors ${lots === value ? 'bg-brand/20 text-brand' : 'bg-term-raised text-term-muted hover:text-term-text'}`}>{value}</button>
            ))}
          </div>

          <dl className="mt-4 border-t border-term-line pt-2">
            {ticket && <Row label="1 lot">{price(ticket.contractValue)} {ticket.contractUnitCurrency}</Row>}
            <Row label="Order value">{estimatedNotional !== undefined ? `${price(estimatedNotional, 2)} ${ticket?.quoteCurrency ?? ''}` : '—'}</Row>
            <Row label="Available balance">{balance(account?.errors?.margins || account?.cached ? undefined : account?.balances.available)}</Row>
            <Row label="Time in force">{orderType === 'LIMIT' ? 'Good till cancelled' : 'Immediate'}</Row>
          </dl>

          <div className="mt-auto pt-3">
            {connected ? (
              <button type="submit" disabled={!ticketReady} className={`h-12 w-full rounded-lg text-sm font-bold transition hover:brightness-110 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-40 ${buy ? 'bg-term-buy text-[#04140D]' : 'bg-term-sell text-white'}`}>
                {buy ? 'Buy / Long' : 'Sell / Short'} {symbol}
              </button>
            ) : (
              <Link to="/account" className="flex h-12 w-full items-center justify-center gap-2 rounded-lg bg-brand text-sm font-bold text-white hover:bg-brand-strong"><PlugZap size={16} /> Connect Delta to trade</Link>
            )}
            <p className="mt-2 text-[11px] leading-relaxed text-term-subtle">{blockedReason || 'You review every order before it is sent. Confirmed fills are copied to eligible subscribers.'}</p>
          </div>
        </form>
      </aside>

      <section className="terminal-records min-w-0 overflow-hidden rounded-xl border border-term-line bg-term-panel" aria-label="Broker trading activity">
        <div className="flex flex-wrap items-center gap-x-4 border-b border-term-line px-3">
          <div className="flex gap-5" role="tablist" aria-label="Trading records">
            {(['Positions', 'Open orders', 'Fills'] as const).map(item => (
              <button type="button" role="tab" key={item} aria-selected={item === tab} onClick={() => setTab(item)} className={`-mb-px h-10 border-b-2 text-[13px] font-semibold transition-colors ${item === tab ? 'border-brand text-term-text' : 'border-transparent text-term-muted hover:text-term-text'}`}>
                {item}{item === 'Positions' ? ` (${positions.length})` : item === 'Open orders' ? ` (${orders.length})` : ''}
              </button>
            ))}
          </div>
          <label className="ml-auto flex items-center gap-2 py-2 text-[11px] text-term-muted"><input type="checkbox" checked={selectedOnly} onChange={event => setSelectedOnly(event.target.checked)} className="accent-[#2F7BF5]" /> {symbol} only</label>
          <button className="grid h-8 w-8 place-items-center rounded-md text-term-muted hover:bg-term-hover hover:text-term-text disabled:opacity-40" type="button" aria-label="Refresh broker data" title="Refresh broker data" disabled={!connected} onClick={() => setRefresh(value => value + 1)}><RefreshCw size={15} /></button>
        </div>
        {notice && <p className={`mx-3 mt-3 rounded-lg px-3 py-2 text-[12px] ${notice.error ? 'bg-term-sell/10 text-[#FF9AA6]' : 'bg-term-buy/10 text-term-buy'}`} role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
        {accountError && <p className="mx-3 mt-3 rounded-lg bg-term-sell/10 px-3 py-2 text-[12px] text-[#FF9AA6]" role="status">{accountError}</p>}
        <div className="terminal-table max-h-[320px] overflow-auto">
          <table>
            <thead><tr>{(tab === 'Positions' ? ['Contract', 'Side', 'Size (lots)', 'Entry price', 'Mark price', 'Unrealized P&L', '']
              : ['Contract', 'Side', tab === 'Open orders' ? 'Filled / size' : 'Size (lots)', tab === 'Fills' ? 'Fill price' : 'Limit price', 'Status', 'Order ID', ...(tab === 'Open orders' ? [''] : [])]).map((item, index) => <th scope="col" key={item || index}>{item}</th>)}</tr></thead>
            <tbody>
              {tab === 'Positions' && positions.map(row => <tr key={row.tradingsymbol}>
                <td><button type="button" className="font-semibold text-term-text hover:text-brand" onClick={() => selectSymbol(row.tradingsymbol)}>{row.tradingsymbol}</button></td>
                <td className={row.quantity > 0 ? 'text-term-buy' : 'text-term-sell'}>{row.quantity > 0 ? 'Long' : 'Short'}</td>
                <td>{Math.abs(row.quantity)}</td><td>{price(row.average_price)}</td><td>{price(row.last_price || undefined)}</td>
                <td className={(row.unrealized_pnl ?? 0) >= 0 ? 'text-term-buy' : 'text-term-sell'}>{balance(row.unrealized_pnl)}</td>
                <td className="text-right"><button type="button" className="terminal-row-action" disabled={!connected || !!account?.cached || !!accountError || saving} onClick={() => setAction({ kind: 'close', position: row })}>Close</button></td>
              </tr>)}
              {tab === 'Open orders' && orders.map(row => <tr key={row.order_id}>
                <td className="font-semibold">{row.tradingsymbol}</td><td className={row.transaction_type === 'BUY' ? 'text-term-buy' : 'text-term-sell'}>{row.transaction_type === 'BUY' ? 'Buy' : 'Sell'}</td><td>{row.filled_quantity} / {row.quantity}</td>
                <td>{price(row.limit_price ? Number(row.limit_price) : undefined)}</td><td>{row.status}</td><td className="text-term-muted">{row.order_id}</td>
                <td className="text-right"><button type="button" className="terminal-row-action" disabled={!connected || !!account?.cached || !!accountError || saving} onClick={() => setAction({ kind: 'cancel', order: row })}>Cancel</button></td>
              </tr>)}
              {tab === 'Fills' && fills.map((row, index) => <tr key={row.trade_id || `${row.order_id}-${index}`}><td className="font-semibold">{row.tradingsymbol}</td><td className={row.transaction_type === 'BUY' ? 'text-term-buy' : 'text-term-sell'}>{row.transaction_type === 'BUY' ? 'Buy' : 'Sell'}</td><td>{row.filled_quantity}</td><td>{price(row.average_price)}{row.currency ? ` ${row.currency}` : ''}</td><td>{row.status}</td><td className="text-term-muted">{row.order_id}</td></tr>)}
              {!(tab === 'Positions' ? positions.length : tab === 'Open orders' ? orders.length : fills.length) && <tr><td colSpan={7} className="py-10 text-center text-term-muted">{!connected ? 'Connect Delta to see your positions, orders and fills.' : accountError ? 'Broker activity could not be confirmed.' : !account ? 'Loading broker activity...' : `No ${tab.toLowerCase()} yet.`}</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section className="terminal-assets rounded-xl border border-term-line bg-term-panel p-3" aria-label="Account">
        <h2 className="text-[13px] font-semibold text-term-text">Account</h2>
        <dl className="mt-2">
          <Row label="Equity">{balance(account?.errors?.margins ? undefined : account?.balances.equity)}</Row>
          <Row label="Available">{balance(account?.errors?.margins ? undefined : account?.balances.available)}</Row>
          <Row label="Unrealized P&L" tone={unrealized === undefined ? undefined : unrealized >= 0 ? 'buy' : 'sell'}>{balance(unrealized)}</Row>
        </dl>
        {account?.cached && <p className="mt-2 text-[11px] text-term-subtle">Showing the last saved broker snapshot.</p>}
        {!connected && <p className="mt-2 text-[11px] text-term-subtle">Connect Delta to see your balance.</p>}
      </section>
    </div>

    <Modal title={actionTitle} open={!!action} onClose={() => { if (!lock.current) setAction(undefined) }}>
      {confirmOrder && <>
        <div className={`flex items-center justify-between rounded-xl px-4 py-3 ${confirmOrder.transaction_type === 'BUY' ? 'bg-term-buy/10' : 'bg-term-sell/10'}`}>
          <span className={`text-sm font-bold ${confirmOrder.transaction_type === 'BUY' ? 'text-term-buy' : 'text-term-sell'}`}>{confirmOrder.transaction_type === 'BUY' ? 'Buy / Long' : 'Sell / Short'}</span>
          <span className="text-sm font-semibold">{confirmOrder.symbol.replace('DELTA:', '')}</span>
        </div>
        <dl className="mt-3">
          <Row label="Order type">{confirmOrder.order_type === 'LIMIT' ? 'Limit' : 'Market'}</Row>
          <Row label="Quantity">{confirmOrder.quantity} lots{ticket ? ` (${price(confirmOrder.quantity * ticket.contractValue, 6)} ${ticket.contractUnitCurrency ?? ''})` : ''}</Row>
          <Row label="Price">{confirmOrder.price ? `${fixed(confirmOrder.price, quoteDigits)} ${ticket?.quoteCurrency ?? ''}` : `Market (about ${fixed((confirmOrder.transaction_type === 'BUY' ? ask : bid) ?? undefined, quoteDigits)})`}</Row>
          {estimatedNotional !== undefined && <Row label="Order value">{price(estimatedNotional, 2)} {ticket?.quoteCurrency}</Row>}
        </dl>
        <p className="mt-3 text-[12px] leading-relaxed text-term-muted">This sends a live order to your connected Delta account. Confirmed fills are copied to eligible subscribers.</p>
      </>}
      {action?.kind === 'close' && <p className="text-sm leading-relaxed">Close <strong>{Math.abs(action.position.quantity)} lots of {action.position.tradingsymbol}</strong> at market price. This order can only reduce the position.</p>}
      {action?.kind === 'cancel' && <p className="text-sm leading-relaxed">Cancel the remaining quantity of <strong>{action.order.tradingsymbol}</strong> order {action.order.order_id}. Any fills already made will remain.</p>}
      <div className="mt-5 flex justify-end gap-2">
        <button type="button" disabled={saving} onClick={() => setAction(undefined)} className="h-10 rounded-lg px-4 text-sm font-semibold text-term-muted hover:bg-term-hover hover:text-term-text">Back</button>
        <button type="button" disabled={saving || !connected} onClick={() => void submit()} className={`h-10 rounded-lg px-5 text-sm font-bold disabled:opacity-50 ${confirmOrder ? confirmOrder.transaction_type === 'BUY' ? 'bg-term-buy text-[#04140D]' : 'bg-term-sell text-white' : 'bg-brand text-white'}`}>
          {saving ? 'Sending...' : action?.kind === 'cancel' ? 'Confirm cancellation' : action?.kind === 'close' ? 'Confirm close' : `Confirm ${confirmOrder?.transaction_type === 'BUY' ? 'buy' : 'sell'}`}
        </button>
      </div>
    </Modal>
  </div>
}
