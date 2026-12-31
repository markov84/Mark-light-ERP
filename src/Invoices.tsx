import { useEffect, useRef, useState } from 'react'
import { Plus, Printer, X } from 'lucide-react'
import logo from './assets/mark-light-logo.png'
import { apiFetch as fetch } from './api'

type Id = string | number
type Product = { id: Id; name: string; sku: string; price: number }
type Customer = { id: Id; name: string; company: string; address?: string | null; eik?: string | null; vat_number?: string | null; mol?: string | null }
type InvoiceItem = { id: Id; product_id: Id | null; description: string; quantity: number | string; unit_price: number | string; line_total: number | string }
type Party = { name: string; address: string; eik: string; vat_number: string; contact: string }
type DocumentDetails = { supplier: Party; recipient: Party; tax_date: string; payment_method: string; bank_name: string; iban: string; completed_later?: boolean }
type IssuerDefaults = { supplier: Party; bank_name: string; iban: string }
export type Invoice = {
  id: Id; number: string; customer_name: string; issue_date: string; due_date?: string | null
  total: number | string; status: string; vat_rate?: number | string | null
  paid_total?: number | string; balance_due?: number | string; items?: InvoiceItem[]
  document_details?: DocumentDetails | null
  location_name?: string | null
}
type DraftLine = { id: number; product: Product | null; quantity: string; price: string }
type InvoicePayload = { customer_id: number; due_date: string | null; document_details: DocumentDetails; items: { product_id: number; quantity: number; unit_price: number }[] }

const money = (value: number) => new Intl.NumberFormat('bg-BG', { style: 'currency', currency: 'EUR' }).format(value)
const dateLabel = (value: string | null | undefined) => value ? value.slice(0, 10).split('-').reverse().join('.') : '—'
const priceCents = (value: string) => {
  if (!/^\d{1,10}(?:\.\d{1,2})?$/.test(value)) return null
  const [whole, fraction = ''] = value.split('.')
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
}

function lineValues(lines: DraftLine[]) {
  let totalCents = 0
  const items: InvoicePayload['items'] = []
  for (const line of lines) {
    const cents = priceCents(line.price)
    const quantity = Number(line.quantity)
    const productId = Number(line.product?.id)
    if (!Number.isSafeInteger(productId) || productId <= 0 || !/^\d+$/.test(line.quantity) ||
        !Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 1000000 || cents === null) return null
    totalCents += cents * quantity
    if (!Number.isSafeInteger(totalCents) || totalCents > 999999999999) return null
    items.push({ product_id: productId, quantity, unit_price: cents / 100 })
  }
  return items.length && totalCents > 0 ? { items, totalCents } : null
}

function detailsFromForm(form: FormData): DocumentDetails {
  const text = (name: string) => String(form.get(name) || '').trim()
  const party = (prefix: string): Party => ({ name: text(`${prefix}.name`), address: text(`${prefix}.address`), eik: text(`${prefix}.eik`), vat_number: text(`${prefix}.vat_number`), contact: text(`${prefix}.contact`) })
  return { supplier: party('supplier'), recipient: party('recipient'), tax_date: text('tax_date'), payment_method: text('payment_method'), bank_name: text('bank_name'), iban: text('iban') }
}

export function InvoiceForm({ products, customers, apiState, onClose, onSaved }: {
  products: Product[]; customers: Customer[]; apiState: 'loading' | 'demo' | 'connected' | 'error'
  onClose: () => void; onSaved: (invoice: Invoice) => void
}) {
  const [lines, setLines] = useState<DraftLine[]>([{ id: 0, product: null, quantity: '1', price: '' }])
  const nextLineId = useRef(1)
  const [customerId, setCustomerId] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [issuer, setIssuer] = useState<IssuerDefaults | null>(null)
  const [issuerLoading, setIssuerLoading] = useState(apiState === 'connected')
  const values = lineValues(lines)
  const taxCents = values ? Math.round(values.totalCents / 6) : 0
  const selectedCustomer = customers.find((customer) => String(customer.id) === customerId)

  useEffect(() => {
    if (apiState !== 'connected') return
    const controller = new AbortController()
    fetch('/api/invoice-issuer', { signal: controller.signal }).then(async (response) => {
      if (!response.ok) throw new Error('Последните данни за доставчика не могат да бъдат заредени. Попълнете ги ръчно.')
      setIssuer(await response.json() as IssuerDefaults | null)
    }).catch((loadError: unknown) => {
      if (!controller.signal.aborted) setError(loadError instanceof Error ? loadError.message : 'Данните за доставчика не могат да бъдат заредени.')
    }).finally(() => { if (!controller.signal.aborted) setIssuerLoading(false) })
    return () => controller.abort()
  }, [apiState])

  function updateLine(index: number, patch: Partial<DraftLine>) {
    setLines((current) => current.map((line, position) => position === index ? { ...line, ...patch } : line))
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!values || !customerId) {
      setError('Изберете клиент и продукти, въведете положителни количества и валидни цени.')
      return
    }
    if (apiState !== 'connected' && apiState !== 'demo') {
      setError('Няма връзка с базата. Фактурата не е запазена.')
      return
    }
    const documentDetails = detailsFromForm(new FormData(event.currentTarget))
    const payload: InvoicePayload = { customer_id: Number(customerId), due_date: dueDate || null, items: values.items, document_details: documentDetails }
    setError('')
    setBusy(true)
    try {
      if (apiState === 'demo') {
        const customer = customers.find((entry) => String(entry.id) === customerId)
        if (!customer) throw new Error('Избраният клиент не съществува.')
        const items = values.items.map((item, index) => {
          const product = lines[index].product
          if (!product) throw new Error('Избран продукт не съществува.')
          return { id: index + 1, product_id: item.product_id, description: product.name, quantity: item.quantity, unit_price: item.unit_price, line_total: item.quantity * item.unit_price }
        })
        onSaved({ id: Date.now(), number: `DEMO-${Date.now()}`, customer_name: customer.company || customer.name, issue_date: new Date().toISOString().slice(0, 10), due_date: dueDate || null, total: values.totalCents / 100, status: 'pending', vat_rate: 20, paid_total: 0, balance_due: values.totalCents / 100, items, document_details: documentDetails })
      } else {
        const response = await fetch('/api/invoices', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
        const result = await response.json() as Invoice & { error?: string }
        if (!response.ok) throw new Error(result.error || 'Фактурата не беше запазена.')
        onSaved(result)
      }
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Фактурата не беше запазена.')
    } finally {
      setBusy(false)
    }
  }

  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose() }}>
    <section className="modal invoice-form-modal" role="dialog" aria-modal="true" aria-labelledby="invoice-create-title">
      <div className="modal-header"><div><span className="modal-kicker">MARK LIGHT ERP · ОПЕРАТИВЕН ДОКУМЕНТ</span><h2 id="invoice-create-title">Нова фактура</h2></div><button className="icon-btn" onClick={onClose} disabled={busy} aria-label="Затвори"><X size={18} /></button></div>
      <form onSubmit={(event) => void submit(event)}>
        <div className="modal-fields invoice-form-fields">
          <div className="invoice-note">Цените са с включен 20% ДДС. Директната фактура не променя склада; наличностите се променят при изпращане на продажбена поръчка.</div>
          <div className="invoice-note">Документът е оперативен. Потвърдете номерацията и реквизитите със счетоводител преди използване като данъчна фактура.</div>
          <div className="field-row"><label className="form-field"><span>Клиент</span><select required value={customerId} onChange={(event) => setCustomerId(event.target.value)}><option value="">Изберете клиент…</option>{customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.company || customer.name}</option>)}</select></label><label className="form-field"><span>Падеж (по избор)</span><input type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} /></label></div>
          {issuerLoading ? <p>Зареждане на данните за доставчика…</p> : <div className="invoice-party-fields">
            <PartyFields title="Доставчик" prefix="supplier" initial={issuer?.supplier} supplier />
            <PartyFields key={customerId} title="Получател" prefix="recipient" initial={{ name: selectedCustomer?.company || selectedCustomer?.name || '', address: selectedCustomer?.address || '', eik: selectedCustomer?.eik || '', vat_number: selectedCustomer?.vat_number || '', contact: selectedCustomer?.mol || '' }} />
          </div>}
          <div className="field-row"><label className="form-field"><span>Дата на данъчно събитие (ако е различна)</span><input type="date" name="tax_date" /></label><label className="form-field"><span>Начин на плащане</span><input name="payment_method" maxLength={300} placeholder="Напр. банков превод" /></label></div>
          {!issuerLoading && <div className="field-row"><label className="form-field"><span>Банка (по избор)</span><input name="bank_name" maxLength={300} defaultValue={issuer?.bank_name || ''} /></label><label className="form-field"><span>IBAN (по избор)</span><input name="iban" maxLength={300} defaultValue={issuer?.iban || ''} /></label></div>}
          <div className="invoice-lines-heading"><strong>Продукти</strong><button type="button" className="button button-outline small-button" disabled={lines.length >= 100 || !products.length} onClick={() => {
            const id = nextLineId.current++
            setLines((current) => [...current, { id, product: null, quantity: '1', price: '' }])
          }}><Plus size={15} /> Добави ред</button></div>
          {lines.map((line, index) => <div className="invoice-draft-line" key={line.id}>
            <ProductPicker products={products} product={line.product} apiState={apiState} lineNumber={index + 1} onSelect={(product) => updateLine(index, { product, price: product ? Number(product.price).toFixed(2) : '' })} />
            <label className="form-field"><span>Количество</span><input type="number" min="1" max="1000000" step="1" required value={line.quantity} onChange={(event) => updateLine(index, { quantity: event.target.value })} /></label>
            <label className="form-field"><span>Цена с ДДС (EUR)</span><input type="number" min="0" max="9999999999.99" step="0.01" required value={line.price} onChange={(event) => updateLine(index, { price: event.target.value })} /></label>
            <div className="invoice-line-total"><span>Общо с ДДС</span><strong>{lineValues([line]) ? money(lineValues([line])!.totalCents / 100) : '—'}</strong></div>
            <button type="button" className="remove-line" aria-label={`Премахни ред ${index + 1}`} disabled={lines.length === 1} onClick={() => setLines((current) => current.filter((_, position) => position !== index))}><X size={16} /></button>
          </div>)}
          {(!products.length || !customers.length) && <p className="image-error">Добавете клиент и продукт, преди да създадете фактура.</p>}
          <div className="invoice-totals"><span>Данъчна основа</span><strong>{values ? money((values.totalCents - taxCents) / 100) : '—'}</strong><span>Включен ДДС 20%</span><strong>{values ? money(taxCents / 100) : '—'}</strong><span>Общо за плащане</span><strong>{values ? money(values.totalCents / 100) : '—'}</strong></div>
          {error && <div className="notice notice-error" role="alert">{error}</div>}
        </div>
        <div className="modal-actions"><button type="button" className="button button-outline" disabled={busy} onClick={onClose}>Отказ</button><button type="submit" className="button button-primary" disabled={busy || issuerLoading || !products.length || !customers.length}>{busy ? 'Запазване…' : 'Създай фактура'}</button></div>
      </form>
    </section>
  </div>
}

function ProductPicker({ products, product, apiState, lineNumber, onSelect }: {
  products: Product[]; product: Product | null; apiState: 'loading' | 'demo' | 'connected' | 'error'
  lineNumber: number; onSelect: (product: Product | null) => void
}) {
  const [search, setSearch] = useState('')
  const [result, setResult] = useState<{ term: string; products: Product[]; error: string } | null>(null)
  const [retry, setRetry] = useState(0)
  const term = search.trim()
  useEffect(() => {
    if (apiState !== 'connected' || !term) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      fetch(`/api/products?q=${encodeURIComponent(term)}`, { signal: controller.signal }).then(async (response) => {
        if (!response.ok) throw new Error('Търсенето на продукти не беше успешно. Опитайте отново.')
        const found = await response.json() as Product[]
        setResult({ term, products: found, error: '' })
      }).catch((error: unknown) => {
        if (!controller.signal.aborted) setResult({ term, products: [], error: error instanceof Error ? error.message : 'Търсенето на продукти не беше успешно.' })
      })
    }, 250)
    return () => { clearTimeout(timer); controller.abort() }
  }, [apiState, term, retry])

  const loading = apiState === 'connected' && !!term && result?.term !== term
  const error = apiState === 'connected' && term && result?.term === term ? result.error : ''
  const matches = term
    ? apiState === 'connected' ? (result?.term === term ? result.products : []) : products.filter((entry) => `${entry.name} ${entry.sku || ''}`.toLocaleLowerCase('bg-BG').includes(term.toLocaleLowerCase('bg-BG')))
    : products
  return <div className="invoice-product-picker">
    <label className="form-field"><span>Търсене по име или номер на продукта</span><input type="search" maxLength={100} value={search} placeholder="Име или номер (SKU)" aria-label={`Търсене на продукт за ред ${lineNumber}`} onChange={(event) => {
      setSearch(event.target.value)
      if (product) onSelect(null)
    }} /></label>
    {product ? <div className="invoice-product-selected"><span>Избран продукт</span><strong>{product.name}</strong><span>№ {product.sku}</span><button type="button" className="button button-outline small-button" onClick={() => onSelect(null)}>Избери друг продукт</button></div> : <>
      {!error && <span className="invoice-product-hint" aria-live="polite">{loading ? 'Търсене…' : !products.length && !term ? 'Няма продукти в каталога.' : !matches.length ? 'Няма намерени продукти.' : 'Натиснете върху продукта, за да го изберете:'}</span>}
      {!loading && !error && matches.length > 0 && <ul className="invoice-product-results" aria-label={`Продукти за ред ${lineNumber}`}>{matches.slice(0, 50).map((entry) => <li key={entry.id}><button type="button" onClick={() => onSelect(entry)}><strong>{entry.name}</strong><span>№ {entry.sku}</span></button></li>)}</ul>}
      {!term && matches.length > 50 && <span className="invoice-product-hint">Показани са първите 50. Потърсете по име или номер за останалите.</span>}
    </>}
    {error && <><span className="image-error" role="alert">{error}</span><button type="button" className="button button-outline small-button" onClick={() => { setResult(null); setRetry((current) => current + 1) }}>Опитайте отново</button></>}
    {!error && term && !loading && matches.length === 50 && apiState === 'connected' && <span className="invoice-product-hint">Показани са до 50 резултата. Уточнете търсенето.</span>}
  </div>
}

function PartyFields({ title, prefix, initial, supplier = false }: { title: string; prefix: string; initial?: Party; supplier?: boolean }) {
  return <fieldset className="invoice-party-fieldset"><legend>{title}</legend>
    <label className="form-field"><span>Име / фирма</span><input name={`${prefix}.name`} defaultValue={initial?.name || ''} maxLength={300} required /></label>
    <label className="form-field"><span>Адрес</span><input name={`${prefix}.address`} defaultValue={initial?.address || ''} maxLength={300} required /></label>
    <label className="form-field"><span>ЕИК / идентификатор</span><input name={`${prefix}.eik`} defaultValue={initial?.eik || ''} maxLength={300} required={supplier} /></label>
    <label className="form-field"><span>ДДС номер</span><input name={`${prefix}.vat_number`} defaultValue={initial?.vat_number || ''} maxLength={300} required={supplier} /></label>
    <label className="form-field"><span>МОЛ / лице за контакт (по избор)</span><input name={`${prefix}.contact`} defaultValue={initial?.contact || ''} maxLength={300} /></label>
  </fieldset>
}

export function InvoiceDetails({ invoice, apiState, onClose }: { invoice: Invoice; apiState: 'demo' | 'connected'; onClose: () => void }) {
  const [details, setDetails] = useState<Invoice | null>(apiState === 'demo' ? invoice : null)
  const [error, setError] = useState('')
  const [supplement, setSupplement] = useState(false)
  useEffect(() => {
    if (apiState === 'demo') return
    const controller = new AbortController()
    fetch(`/api/invoices/${invoice.id}`, { signal: controller.signal }).then(async (response) => {
      const result = await response.json() as Invoice & { error?: string }
      if (!response.ok) throw new Error(result.error || 'Фактурата не може да бъде заредена.')
      setDetails(result)
    }).catch((loadError: unknown) => {
      if (!controller.signal.aborted) setError(loadError instanceof Error ? loadError.message : 'Фактурата не може да бъде заредена.')
    })
    return () => controller.abort()
  }, [apiState, invoice])

  const totalCents = details ? Math.round(Number(details.total) * 100) : 0
  const rate = details?.vat_rate == null ? null : Number(details.vat_rate)
  const taxCents = rate === null ? null : Math.round(totalCents * rate / (100 + rate))
  return <div className="modal-backdrop invoice-dialog" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
    <section className="modal invoice-detail-modal" role="dialog" aria-modal="true" aria-labelledby="invoice-details-title">
      <div className="modal-header"><div><span className="modal-kicker">MARK LIGHT ERP</span><h2 id="invoice-details-title">Преглед на фактура</h2></div><button className="icon-btn" onClick={onClose} aria-label="Затвори"><X size={18} /></button></div>
      {error && <div className="notice notice-error" role="alert">{error}</div>}
      {!details && !error && <p className="invoice-loading">Зареждане…</p>}
      {details && supplement && <SupplementDetails invoice={details} apiState={apiState} onCancel={() => setSupplement(false)} onSaved={(document_details) => { setDetails({ ...details, document_details }); setSupplement(false) }} />}
      {details && !supplement && !details.document_details && <div className="notice notice-error">Този документ няма запазени данни за доставчика и получателя. Не използвайте непълния документ като данъчна фактура. <button className="button button-outline small-button" type="button" onClick={() => setSupplement(true)}>Попълни липсващите данни</button></div>}
      {details && !supplement && <div className="invoice-document">
        <div className="invoice-document-head"><div><img className="invoice-logo" src={logo} alt="MARK LIGHT Lighting Trade" /><p>Оперативен документ — не е данъчна фактура</p></div><div><h2>ФАКТУРА</h2><strong>№ {details.number}</strong><p>Дата на издаване: {dateLabel(details.issue_date)}</p></div></div>
        <div className="invoice-parties">
          <PartyDisplay title="Доставчик" party={details.document_details?.supplier} />
          <PartyDisplay title="Получател" party={details.document_details?.recipient} fallbackName={details.customer_name} />
        </div>
        {details.document_details?.completed_later && <p className="invoice-disclaimer">Данните за страните са въведени след създаването на документа.</p>}
        <div className="invoice-meta"><div><span>Данъчно събитие</span><strong>{details.document_details?.tax_date ? dateLabel(details.document_details.tax_date) : 'Не е записано'}</strong></div><div><span>Падеж</span><strong>{dateLabel(details.due_date)}</strong></div><div><span>Начин на плащане</span><strong>{details.document_details?.payment_method || 'Не е записан'}</strong></div></div>
        <div className="table-scroll invoice-document-table"><table><thead><tr><th>№</th><th>ПРОДУКТ / УСЛУГА</th><th>КОЛ.</th>{rate !== null && <th>ЕД. ЦЕНА БЕЗ ДДС (EUR)</th>}<th>{rate === null ? 'ЕД. ЦЕНА (EUR)' : 'ЕД. ЦЕНА С ДДС (EUR)'}</th><th>ОБЩО (EUR)</th></tr></thead><tbody>
          {(details.items || []).map((item, index) => <tr key={item.id}><td>{index + 1}</td><td>{item.description}</td><td>{Number(item.quantity)}</td>{rate !== null && <td>{new Intl.NumberFormat('bg-BG', { minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(Number(item.unit_price) * 100 / (100 + rate))}</td>}<td>{money(Number(item.unit_price))}</td><td>{money(Number(item.line_total))}</td></tr>)}
          {!details.items?.length && <tr><td colSpan={rate === null ? 5 : 6}>Няма запазени продуктови редове за тази фактура.</td></tr>}
        </tbody></table></div>
        {(details.document_details?.bank_name || details.document_details?.iban) && <div className="invoice-bank">{details.document_details.bank_name && <div>Банка: <strong>{details.document_details.bank_name}</strong></div>}{details.document_details.iban && <div>IBAN: <strong>{details.document_details.iban}</strong></div>}</div>}
        <div className="invoice-document-totals">
          {taxCents !== null ? <><span>Данъчна основа</span><strong>{money((totalCents - taxCents) / 100)}</strong><span>Включен ДДС {rate}%</span><strong>{money(taxCents / 100)}</strong></> : <p>ДДС не е записан за този по-стар документ.</p>}
          <span>Общо</span><strong>{money(Number(details.total))}</strong><span>Платено</span><strong>{money(Number(details.paid_total ?? 0))}</strong><span>Остатък</span><strong>{money(Number(details.balance_due ?? details.total))}</strong>
        </div>
        <p className="invoice-disclaimer">Оперативен преглед. Задължителните реквизити и счетоводните правила не са настроени.</p>
      </div>}
      {!supplement && <div className="modal-actions"><button className="button button-outline" onClick={onClose}>Затвори</button><button className="button button-primary" disabled={!details} onClick={() => window.print()}><Printer size={16} /> Печат</button></div>}
    </section>
  </div>
}

function SupplementDetails({ invoice, apiState, onCancel, onSaved }: { invoice: Invoice; apiState: 'demo' | 'connected'; onCancel: () => void; onSaved: (details: DocumentDetails) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const document_details = detailsFromForm(new FormData(event.currentTarget))
    if (apiState === 'demo') { onSaved({ ...document_details, completed_later: true }); return }
    setBusy(true)
    setError('')
    try {
      const response = await fetch(`/api/invoices/${invoice.id}/document-details`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ document_details }) })
      const result = await response.json() as { document_details?: DocumentDetails; error?: string }
      if (!response.ok || !result.document_details) throw new Error(result.error || 'Данните не бяха записани.')
      onSaved(result.document_details)
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Данните не бяха записани.')
    } finally { setBusy(false) }
  }
  return <form onSubmit={(event) => void submit(event)}><div className="modal-fields invoice-form-fields">
    <div className="invoice-note">Данните се добавят след създаването на документа. Проверете историческата им точност; след запазване не могат да се редактират от този екран.</div>
    <div className="invoice-party-fields"><PartyFields title="Доставчик" prefix="supplier" supplier /><PartyFields title="Получател" prefix="recipient" initial={{ name: invoice.customer_name, address: '', eik: '', vat_number: '', contact: '' }} /></div>
    <div className="field-row"><label className="form-field"><span>Дата на данъчно събитие (ако е различна)</span><input type="date" name="tax_date" /></label><label className="form-field"><span>Начин на плащане</span><input name="payment_method" maxLength={300} /></label></div>
    <div className="field-row"><label className="form-field"><span>Банка (по избор)</span><input name="bank_name" maxLength={300} /></label><label className="form-field"><span>IBAN (по избор)</span><input name="iban" maxLength={300} /></label></div>
    {error && <div className="notice notice-error" role="alert">{error}</div>}
  </div><div className="modal-actions"><button className="button button-outline" type="button" disabled={busy} onClick={onCancel}>Отказ</button><button className="button button-primary" type="submit" disabled={busy}>{busy ? 'Запазване…' : 'Запази данните'}</button></div></form>
}

function PartyDisplay({ title, party, fallbackName }: { title: string; party?: Party; fallbackName?: string }) {
  return <section className="invoice-party"><h3>{title}</h3>
    <strong>{party?.name || fallbackName || 'Няма запазени данни'}</strong>
    <div>Адрес: {party?.address || 'Не е записан'}</div>
    <div>ЕИК / идентификатор: {party?.eik || 'Не е записан'}</div>
    <div>ДДС номер: {party?.vat_number || 'Не е записан'}</div>
    {party?.contact && <div>МОЛ / контакт: {party.contact}</div>}
  </section>
}
