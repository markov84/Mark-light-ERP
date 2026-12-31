import { useMemo, useState, type ReactNode } from 'react'
import { Download, Search } from 'lucide-react'

type Value = string | number | null | undefined
export type TableColumn<Row> = {
  label: string
  value: (row: Row) => Value
  render?: (row: Row) => ReactNode
  sortValue?: (row: Row) => Value
}

function csvCell(value: Value) {
  const text = value == null ? '' : String(value)
  const safe = typeof value === 'string' && /^[\s]*[=+\-@\t\r]/.test(text) ? `'${text}` : text
  return `"${safe.replaceAll('"', '""')}"`
}

export default function DataTable<Row>({ rows, columns, rowKey, title, empty, actions, renderMobile }: {
  rows: Row[]; columns: TableColumn<Row>[]; rowKey: (row: Row) => string | number
  title: string; empty: string; actions?: (row: Row) => ReactNode; renderMobile?: (row: Row) => ReactNode
}) {
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<{ index: number; direction: 1 | -1 } | null>(null)
  const visible = useMemo(() => {
    const term = query.trim().toLocaleLowerCase('bg-BG')
    const filtered = rows.filter((row) => !term || columns.some((column) => String(column.value(row) ?? '').toLocaleLowerCase('bg-BG').includes(term)))
    if (!sort) return filtered
    const column = columns[sort.index]
    return filtered.sort((a, b) => {
      const left = (column.sortValue || column.value)(a)
      const right = (column.sortValue || column.value)(b)
      if (left == null || right == null) return left == null ? (right == null ? 0 : 1) : -1
      return (typeof left === 'number' && typeof right === 'number'
        ? left - right
        : String(left).localeCompare(String(right), 'bg', { numeric: true, sensitivity: 'base' })) * sort.direction
    })
  }, [rows, columns, query, sort])

  function exportRows() {
    const lines = [columns.map((column) => csvCell(column.label)).join(';'), ...visible.map((row) => columns.map((column) => csvCell(column.value(row))).join(';'))]
    const url = URL.createObjectURL(new Blob(['\ufeff', lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `${title}.csv`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return <div className="managed-table">
    <div className="table-tools"><label className="table-filter"><Search size={16} /><input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Търсене в таблицата…" aria-label={`Търсене: ${title}`} /></label><button className="button button-outline small-button" type="button" onClick={exportRows}><Download size={15} /> CSV</button></div>
    {renderMobile && <div className="mobile-table-sort"><label>Сортиране <select aria-label={`Сортиране: ${title}`} value={sort?.index ?? ''} onChange={(event) => setSort(event.target.value === '' ? null : { index: Number(event.target.value), direction: 1 })}><option value="">По подразбиране</option>{columns.map((column, index) => <option key={column.label} value={index}>{column.label}</option>)}</select></label>{sort && <button className="button button-outline small-button" type="button" onClick={() => setSort({ ...sort, direction: sort.direction === 1 ? -1 : 1 })}>{sort.direction === 1 ? 'Възходящо ↑' : 'Низходящо ↓'}</button>}</div>}
    <div className={`table-scroll ${renderMobile ? 'product-table' : ''}`}><table><thead><tr>{columns.map((column, index) => <th key={column.label} aria-sort={sort?.index === index ? (sort.direction === 1 ? 'ascending' : 'descending') : 'none'}><button type="button" className="table-sort" onClick={() => setSort((current) => ({ index, direction: current?.index === index && current.direction === 1 ? -1 : 1 }))}>{column.label}{sort?.index === index ? (sort.direction === 1 ? ' ↑' : ' ↓') : ' ↕'}</button></th>)}{actions && <th>ДЕЙСТВИЯ</th>}</tr></thead><tbody>
      {visible.map((row) => <tr key={rowKey(row)}>{columns.map((column) => <td key={column.label}>{column.render ? column.render(row) : column.value(row) ?? '—'}</td>)}{actions && <td>{actions(row)}</td>}</tr>)}
      {!visible.length && <tr><td className="empty-cell" colSpan={columns.length + (actions ? 1 : 0)}>{empty}</td></tr>}
    </tbody></table></div>
    {renderMobile && <div className="product-cards">{visible.map((row) => <div key={rowKey(row)}>{renderMobile(row)}</div>)}{!visible.length && <p className="empty-cell">{empty}</p>}</div>}
    <div className="table-count">Показани: {visible.length} от {rows.length} заредени записа</div>
  </div>
}
