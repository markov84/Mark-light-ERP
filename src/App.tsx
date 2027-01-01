import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import {
  ArrowUpRight, Bell, Boxes, BriefcaseBusiness, CalendarDays,
  Check, ChevronDown, ChevronRight, CircleHelp,
  CreditCard, Ellipsis, FileChartColumnIncreasing, FilePlus2,
  FileText, Headphones, LayoutDashboard, LogOut, Menu, Package, Plus, Search, Settings,
  Moon, ShoppingBag, ShoppingCart, Sparkles, Sun, TrendingUp, Users,
  UserRoundPlus, Wallet, X, Zap, Pencil, Printer,
} from 'lucide-react'
import JsBarcode from 'jsbarcode'
import './App.css'
import Operations from './Operations'
import ProductImage from './ProductImage'
import DataTable from './DataTable'
import { InvoiceDetails, InvoiceForm, type Invoice } from './Invoices'
import { apiFetch as fetch, getWorkingLocation, setWorkingLocation } from './api'
import logo from './assets/mark-light-logo.png'

const RevenueChart = lazy(() => import('./RevenueChart'))
type Section = 'overview' | 'sales' | 'invoices' | 'customers' | 'products' | 'inventory' | 'purchases' | 'suppliers' | 'finance' | 'reports' | 'users'
type NavItem = { id: Section; label: string; icon: typeof LayoutDashboard; count?: string }
type AuthUser = { id: string | number; name: string; email: string; role: 'admin' | 'manager' | 'sales' | 'warehouse' | 'finance'; location_id?: string | number | null; central_location_id?: string | number | null }
type Location = { id: string | number; name: string; is_central: boolean }
type AuthGate = 'checking' | 'setup' | 'login' | 'authenticated' | 'unavailable'
type Product = { id: string | number; name: string; sku: string; category: string; stock: number; low_stock_threshold: number; price: number; locations?: { id: string | number; name: string; stock: number }[]; barcode?: string | null; wattage?: number | null; voltage?: string | null; color_temperature?: string | number | null; color?: string | null; warranty_months?: number | null; image_url?: string | null }
type Customer = { id: string | number; name: string; company: string; email: string | null; phone: string | null; address?: string | null; eik?: string | null; vat_number?: string | null; mol?: string | null; total_spent: number }
type ApiState = 'loading' | 'demo' | 'connected' | 'error'

const demoProducts: Product[] = [
  { id: 1, name: 'LED панел 60×60 • 40W', sku: 'ML-LED-0042', category: 'LED осветление', stock: 128, low_stock_threshold: 5, price: 42.8 },
  { id: 2, name: 'Магнитен шинопровод • 2м', sku: 'ML-TRK-0108', category: 'Шинопровод', stock: 64, low_stock_threshold: 5, price: 89 },
  { id: 3, name: 'Линеен профил • черен 2м', sku: 'ML-PRO-0017', category: 'Профили', stock: 12, low_stock_threshold: 5, price: 31.5 },
  { id: 4, name: 'LED лента 24V • 14.4W/m', sku: 'ML-STR-0255', category: 'LED ленти', stock: 7, low_stock_threshold: 5, price: 18.9 },
  { id: 5, name: 'Спот за вграждане • GU10', sku: 'ML-SPT-0031', category: 'Осветителни тела', stock: 96, low_stock_threshold: 5, price: 24 },
]
const demoCustomers: Customer[] = [
  { id: 1, name: 'Иван Петров', company: 'Архитект Студио ООД', email: 'office@architect.bg', phone: '+359 888 123 456', total_spent: 12840 },
  { id: 2, name: 'Мария Георгиева', company: 'Дом и Стил ЕООД', email: 'm.georgieva@dom.bg', phone: '+359 887 234 567', total_spent: 7650 },
  { id: 3, name: 'Николай Димитров', company: 'Норд Проект АД', email: 'n.dimitrov@nord.bg', phone: '+359 889 345 678', total_spent: 5420 },
]
const demoInvoices: Invoice[] = [
  { id: 1, number: 'INV-2026-084', customer_name: 'Архитект Студио ООД', issue_date: '2026-12-28', total: 2840, status: 'paid' },
  { id: 2, number: 'INV-2026-083', customer_name: 'Дом и Стил ЕООД', issue_date: '2026-12-27', total: 1260.5, status: 'pending' },
  { id: 3, number: 'INV-2026-082', customer_name: 'Норд Проект АД', issue_date: '2026-12-25', total: 3975, status: 'overdue' },
  { id: 4, number: 'INV-2026-081', customer_name: 'Лайт Дизайн ООД', issue_date: '2026-12-24', total: 814, status: 'paid' },
]
const navGroups: { title: string; items: NavItem[] }[] = [
  { title: 'РАБОТНО ПРОСТРАНСТВО', items: [
    { id: 'overview' as Section, label: 'Табло', icon: LayoutDashboard },
    { id: 'sales' as Section, label: 'Продажби', icon: ShoppingBag, count: '12' },
    { id: 'invoices' as Section, label: 'Фактури', icon: FileText },
    { id: 'customers' as Section, label: 'Клиенти', icon: Users },
  ] },
  { title: 'ОПЕРАЦИИ', items: [
    { id: 'products' as Section, label: 'Продукти', icon: Package },
    { id: 'inventory' as Section, label: 'Склад', icon: Boxes },
    { id: 'purchases' as Section, label: 'Доставки и приемане', icon: ShoppingCart },
    { id: 'suppliers' as Section, label: 'Доставчици', icon: BriefcaseBusiness },
  ] },
  { title: 'УПРАВЛЕНИЕ', items: [
    { id: 'finance' as Section, label: 'Финанси', icon: Wallet },
    { id: 'reports' as Section, label: 'Отчети', icon: FileChartColumnIncreasing },
    { id: 'users' as Section, label: 'Потребители', icon: UserRoundPlus },
  ] },
]
const titles: Record<Section, string> = {
  overview: 'Добро утро, MARK LIGHT', sales: 'Продажби', invoices: 'Фактури',
  customers: 'Клиенти', products: 'Продукти', inventory: 'Складови наличности',
  purchases: 'Доставки и приемане', suppliers: 'Доставчици', finance: 'Финанси', reports: 'Отчети', users: 'Потребители и роли',
}
const roleLabels: Record<AuthUser['role'], string> = { admin: 'Администратор', manager: 'Мениджър', sales: 'Продажби', warehouse: 'Склад', finance: 'Финанси' }
const roleSections: Record<AuthUser['role'], Section[]> = {
  admin: ['overview', 'sales', 'invoices', 'customers', 'products', 'inventory', 'purchases', 'suppliers', 'finance', 'reports', 'users'],
  manager: ['overview', 'sales', 'invoices', 'customers', 'products', 'inventory', 'purchases', 'suppliers', 'finance', 'reports'],
  sales: ['overview', 'sales', 'invoices', 'customers', 'products', 'reports'],
  warehouse: ['overview', 'products', 'inventory', 'purchases', 'suppliers', 'reports'],
  finance: ['overview', 'invoices', 'customers', 'products', 'suppliers', 'finance', 'reports'],
}
const money = (value: number) => new Intl.NumberFormat('bg-BG', { style: 'currency', currency: 'EUR', maximumFractionDigits: 2 }).format(value)
const prettyDate = (value: string) => new Intl.DateTimeFormat('bg-BG', { day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(value))
const currentYear = new Date().getFullYear()
const todayLabel = new Intl.DateTimeFormat('bg-BG', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date()).toLocaleUpperCase('bg-BG')
const isLowStock = (product: Product) => product.stock <= product.low_stock_threshold

function imageFileAsDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Файлът не може да бъде прочетен.'))
    reader.onerror = () => reject(new Error('Файлът не може да бъде прочетен.'))
    reader.readAsDataURL(file)
  })
}

function App() {
  const [section, setSection] = useState<Section>(() => {
    try {
      const savedSection = sessionStorage.getItem('mark-light-section')
      return navGroups.flatMap((group) => group.items).find((item) => item.id === savedSection)?.id ?? 'overview'
    } catch (error) {
      console.warn('Избраният модул не може да бъде възстановен.', error)
      return 'overview'
    }
  })
  const [products, setProducts] = useState<Product[]>([])
  const [customers, setCustomers] = useState<Customer[]>([])
  const [invoices, setInvoices] = useState<Invoice[]>([])
  const [apiState, setApiState] = useState<ApiState>('loading')
  const [imageMaxMb, setImageMaxMb] = useState(5)
  const [authGate, setAuthGate] = useState<AuthGate>('checking')
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null)
  const [locations, setLocations] = useState<Location[]>([])
  const [locationId, setLocationId] = useState('')
  const [notice, setNotice] = useState('')
  const [search, setSearch] = useState('')
  const [modal, setModal] = useState(false)
  const [editingProduct, setEditingProduct] = useState<Product | null>(null)
  const [editingCustomer, setEditingCustomer] = useState<Customer | null>(null)
  const [modalError, setModalError] = useState('')
  const [labelProduct, setLabelProduct] = useState<Product | null>(null)
  const [mobileNav, setMobileNav] = useState(false)
  const [busy, setBusy] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const [paymentInvoice, setPaymentInvoice] = useState<Invoice | null>(null)
  const [detailInvoice, setDetailInvoice] = useState<Invoice | null>(null)
  const [theme, setTheme] = useState<'light' | 'dark'>(() => localStorage.getItem('mark-light-theme') === 'dark' ? 'dark' : 'light')

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('mark-light-theme', theme)
  }, [theme])

  useEffect(() => {
    try {
      sessionStorage.setItem('mark-light-section', section)
    } catch (error) {
      console.warn('Избраният модул не може да бъде запазен.', error)
    }
  }, [section])

  useEffect(() => {
    let active = true
    async function load() {
      try {
        const authResponse = await fetch('/api/auth/status')
        if (!authResponse.ok) throw new Error('Проверката за достъп не беше успешна.')
        const auth = await authResponse.json() as { configured: boolean; setupRequired: boolean; authenticated: boolean; user: AuthUser | null }
        if (!active) return
        if (auth.configured && auth.setupRequired) {
          setAuthGate('setup')
          return
        }
        if (auth.configured && !auth.authenticated) {
          setAuthGate('login')
          return
        }
        if (auth.user) {
          const role = auth.user.role
          setSection((current) => roleSections[role].includes(current) ? current : 'overview')
          const response = await fetch('/api/locations')
          if (!response.ok) throw new Error('Обектите не могат да бъдат заредени.')
          const available = await response.json() as Location[]
          if (!active) return
          const unrestricted = role === 'admin' || role === 'manager'
          const desired = unrestricted ? getWorkingLocation() || String(auth.user.central_location_id ?? '') : String(auth.user.location_id ?? '')
          const selected = available.find((location) => String(location.id) === desired) ||
            (unrestricted ? available.find((location) => location.is_central) : undefined)
          if (!selected) throw new Error('Работният обект не е достъпен. Свържете се с администратора.')
          setWorkingLocation(String(selected.id))
          setLocationId(String(selected.id))
          setLocations(available)
        }
        setCurrentUser(auth.user)
        setAuthGate('authenticated')
        const healthResponse = await fetch('/api/health')
        if (healthResponse.status === 503) throw new Error('PostgreSQL не е достъпен. Проверете DATABASE_URL и достъпа до базата.')
        if (!healthResponse.ok) throw new Error('Сървърът не отговаря.')
        const health = await healthResponse.json() as { configured: boolean; connected: boolean; imageMaxMb?: number }
        if (!active) return
        if (health.imageMaxMb === 3 || health.imageMaxMb === 5) setImageMaxMb(health.imageMaxMb)
        if (!health.configured) {
          setProducts(demoProducts); setCustomers(demoCustomers); setInvoices(demoInvoices)
          setApiState('demo')
          return
        }
        if (!health.connected) throw new Error('PostgreSQL не е достъпен. Проверете DATABASE_URL и достъпа до базата.')
        const [p, c, i] = await Promise.all([
          fetch('/api/products'),
          auth.user && !roleSections[auth.user.role].includes('customers') ? Promise.resolve(null) : fetch('/api/customers'),
          auth.user && !roleSections[auth.user.role].includes('invoices') ? Promise.resolve(null) : fetch('/api/invoices'),
        ])
        for (const response of [p, c, i]) if (response && !response.ok) throw new Error('Неуспешно зареждане на данните от базата.')
        const [productRows, customerRows, invoiceRows] = await Promise.all([
          p.json(),
          c ? c.json() : Promise.resolve([]),
          i ? i.json() : Promise.resolve([]),
        ])
        if (!active) return
        setProducts(productRows); setCustomers(customerRows); setInvoices(invoiceRows)
        setApiState('connected')
      } catch (error) {
        if (!active) return
        setApiState('error')
        setAuthGate('unavailable')
        setNotice(error instanceof Error ? error.message : 'Възникна грешка при връзката с базата.')
      }
    }
    void load()
    return () => { active = false }
  }, [refreshKey])

  function refreshData() {
    setRefreshKey((value) => value + 1)
  }

  function canAccess(target: Section) {
    return !currentUser || roleSections[currentUser.role].includes(target)
  }

  function canCreate(target: Section) {
    if (!currentUser || currentUser.role === 'admin' || currentUser.role === 'manager') return true
    if (target === 'products') return currentUser.role === 'warehouse'
    if (currentUser.role === 'warehouse') return true
    if (currentUser.role === 'sales') return true
    return target === 'invoices' || target === 'finance'
  }

  function navigateTo(target: Section) {
    if (!canAccess(target)) {
      setNotice('Нямате права за този модул.')
      return
    }
    setSection(target)
    setSearch('')
    setMobileNav(false)
  }

  async function handleAuth(mode: 'setup' | 'login', payload: { name?: string; email: string; password: string }) {
    setBusy(true)
    setNotice('')
    try {
      const response = await fetch(`/api/auth/${mode}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      const result = await response.json() as { user?: AuthUser; error?: string }
      if (!response.ok || !result.user) throw new Error(result.error || 'Входът не беше извършен.')
      setCurrentUser(result.user)
      setAuthGate('authenticated')
      refreshData()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Входът не беше извършен.')
    } finally {
      setBusy(false)
    }
  }

  async function logout() {
    if (!currentUser) return
    try {
      const response = await fetch('/api/auth/logout', { method: 'POST' })
      if (!response.ok) throw new Error('Изходът не беше извършен.')
      setCurrentUser(null)
      setWorkingLocation('')
      setLocationId('')
      setLocations([])
      setSection('overview')
      setAuthGate('login')
    } catch {
      setNotice('Изходът не беше извършен.')
    }
  }

  const filteredProducts = useMemo(() => products.filter((p) => `${p.name} ${p.sku} ${p.barcode || ''} ${p.category}`.toLowerCase().includes(search.toLowerCase())), [products, search])
  const filteredCustomers = useMemo(() => customers.filter((c) => `${c.name} ${c.company} ${c.email || ''} ${c.eik || ''} ${c.vat_number || ''}`.toLowerCase().includes(search.toLowerCase())), [customers, search])
  const filteredInvoices = useMemo(() => invoices.filter((i) => `${i.number} ${i.customer_name}`.toLowerCase().includes(search.toLowerCase())), [invoices, search])

  async function submitProductForm(form: FormData) {
    setModalError('')
    const fileValue = form.get('image_file')
    const imageFile = fileValue instanceof File && fileValue.size > 0 ? fileValue : null
    const imageUrl = String(form.get('image_url') || '').trim()
    const removeImage = form.get('remove_image') === 'on'
    const rawThreshold = String(form.get('low_stock_threshold') || '').trim()
    const threshold = Number(rawThreshold)
    if (!rawThreshold || !Number.isInteger(threshold) || threshold < 0 || threshold > 2147483647) {
      setModalError('Прагът за ниска наличност трябва да е неотрицателно цяло число.')
      return
    }
    const temperature = String(form.get('color_temperature') || '').trim()
    if (temperature) {
      const match = /^(\d{1,10})(?:\s*[-–—]\s*(\d{1,10}))?$/.exec(temperature)
      if (!match || Number(match[1]) > 2147483647 ||
          (match[2] !== undefined && (Number(match[2]) > 2147483647 || Number(match[1]) > Number(match[2])))) {
        setModalError('Въведете валидна цветна температура или нарастващ диапазон, например 2700-6500.')
        return
      }
    }
    if (imageFile && (imageFile.size > imageMaxMb * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(imageFile.type))) {
      setModalError(`Изберете PNG, JPEG или WebP изображение с размер до ${imageMaxMb} MB.`)
      return
    }
    if (apiState !== 'connected' && apiState !== 'demo') {
      setModalError('Няма връзка с базата данни. Записът не е запазен.')
      return
    }
    setBusy(true)
    try {
      const body: Record<string, unknown> = {
        name: form.get('name'),
        sku: form.get('sku'),
        category: form.get('category'),
        low_stock_threshold: threshold,
        price: Number(form.get('price')),
        barcode: form.get('barcode'),
        wattage: form.get('wattage') ? Number(form.get('wattage')) : null,
        voltage: form.get('voltage'),
        color_temperature: temperature || null,
        color: form.get('color'),
        warranty_months: form.get('warranty_months') ? Number(form.get('warranty_months')) : null,
      }
      if (!editingProduct) body.stock = Number(form.get('stock'))
      const imageDataUrl = imageFile ? await imageFileAsDataUrl(imageFile) : null
      if (imageDataUrl) body.image_data_url = imageDataUrl
      else if (removeImage) body.remove_image = true
      else if (imageUrl) body.image_url = imageUrl

      if (apiState === 'demo') {
        const demoImageUrl = imageDataUrl || (removeImage ? null : imageUrl || editingProduct?.image_url || null)
        const product: Product = {
          id: editingProduct?.id || Date.now(),
          name: String(form.get('name')),
          sku: String(form.get('sku') || '').trim() || `ML-DEMO-${Date.now()}`,
          category: String(form.get('category')),
          stock: editingProduct?.stock ?? Number(form.get('stock')),
          low_stock_threshold: threshold,
          price: Number(form.get('price')),
          barcode: String(form.get('barcode') || '') || null,
          wattage: form.get('wattage') ? Number(form.get('wattage')) : null,
          voltage: String(form.get('voltage') || '') || null,
          color_temperature: temperature.replace(/\s*[-–—]\s*/, '-') || null,
          color: String(form.get('color') || '') || null,
          warranty_months: form.get('warranty_months') ? Number(form.get('warranty_months')) : null,
          image_url: demoImageUrl,
        }
        setProducts((current) => editingProduct ? current.map((item) => item.id === editingProduct.id ? product : item) : [product, ...current])
      } else {
        const response = await fetch(editingProduct ? `/api/products/${editingProduct.id}` : '/api/products', {
          method: editingProduct ? 'PUT' : 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        })
        const result = await response.json() as Product & { error?: string }
        if (!response.ok) throw new Error(result.error || 'Продуктът не беше записан.')
        setProducts((current) => editingProduct ? current.map((item) => item.id === editingProduct.id ? result : item) : [result, ...current])
        refreshData()
      }
      setModal(false)
      setEditingProduct(null)
      setNotice(apiState === 'demo' ? 'Записът е добавен в демо режима.' : 'Промените са запазени успешно.')
    } catch (error) {
      setModalError(error instanceof Error ? error.message : 'Продуктът не беше записан.')
    } finally {
      setBusy(false)
    }
  }

  async function submitForm(form: FormData) {
    if (section === 'products') {
      await submitProductForm(form)
      return
    }
    setModalError('')
    const text = (name: string) => String(form.get(name) || '').trim()
    const body = { name: text('name'), company: text('company'), email: text('email'), phone: text('phone'), address: text('address'), eik: text('eik'), vat_number: text('vat_number'), mol: text('mol') }
    if (apiState === 'demo') {
      const customer = { ...body, id: editingCustomer?.id ?? Date.now(), total_spent: editingCustomer?.total_spent ?? 0 }
      setCustomers((current) => editingCustomer ? current.map((item) => item.id === editingCustomer.id ? customer : item) : [customer, ...current])
      setModal(false); setNotice('Записът е добавен в демо режима.'); return
    }
    if (apiState !== 'connected') {
      setModalError('Няма връзка с базата данни. Записът не е запазен.')
      return
    }
    setBusy(true)
    try {
      const response = await fetch(editingCustomer ? `/api/customers/${editingCustomer.id}` : '/api/customers', { method: editingCustomer ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const result = await response.json() as Customer & { error?: string }
      if (!response.ok) throw new Error(result.error || 'Записът не беше запазен.')
      setCustomers((current) => editingCustomer ? current.map((item) => item.id === editingCustomer.id ? { ...result, total_spent: item.total_spent } : item) : [result, ...current])
      setModal(false); setNotice('Промените са запазени успешно.')
    } catch (error) {
      setModalError(error instanceof Error ? error.message : 'Записът не беше запазен.')
    } finally { setBusy(false) }
  }

  const addLabel = section === 'customers' ? 'Нов клиент' : section === 'invoices' ? 'Нова фактура' : 'Нов продукт'
  const visibleNavGroups = navGroups
    .map((group) => ({ ...group, items: group.items.filter((item) => canAccess(item.id)) }))
    .filter((group) => group.items.length > 0)

  if (authGate !== 'authenticated') {
    return <AuthScreen mode={authGate} busy={busy} notice={notice} theme={theme} onThemeToggle={() => setTheme((value) => value === 'dark' ? 'light' : 'dark')} onSubmit={handleAuth} onRetry={refreshData} />
  }

  return (
    <div className="app-shell">
      {mobileNav && <button className="mobile-backdrop" onClick={() => setMobileNav(false)} aria-label="Затвори менюто" />}
      <aside className={`sidebar ${mobileNav ? 'sidebar-open' : ''}`}>
        <div className="brand">
          <img className="brand-logo" src={logo} alt="MARK LIGHT Lighting Trade" />
          <button className="org-switch" aria-label="Смени организация"><ChevronDown size={15} /></button>
        </div>
        <div className="workspace-chip"><div className="workspace-dot">M</div><div><strong>MARK LIGHT LTD</strong><small>Бизнес план</small></div><ChevronDown size={14} /></div>
        <nav className="main-nav">
          {visibleNavGroups.map((group) => <div className="nav-group" key={group.title}>
            <p className="nav-caption">{group.title}</p>
            {group.items.map(({ id, label, icon: Icon, count }) => <button key={id} onClick={() => navigateTo(id)} className={`nav-item ${section === id ? 'active' : ''}`}>
              <Icon size={18} strokeWidth={1.8} /><span>{label}</span>{count && <small className="nav-count">{count}</small>}
            </button>)}
          </div>)}
        </nav>
        <div className="sidebar-bottom">
          <div className="help-card"><div className="help-icon"><Headphones size={17} /></div><div><strong>Нужда от помощ?</strong><small>Нашият екип е насреща</small></div><ChevronRight size={15} /></div>
          <button className="nav-item settings-link" onClick={() => navigateTo('users')}><Settings size={18} /><span>Потребители и роли</span></button>
          <div className="profile"><div className="avatar">{currentUser?.name.slice(0, 2).toLocaleUpperCase('bg-BG') || 'МК'}</div><div className="profile-copy"><strong>{currentUser?.name || 'Демо потребител'}</strong><small>{currentUser ? roleLabels[currentUser.role] : 'Демо режим'}</small></div><button className="profile-logout" onClick={() => void logout()} aria-label="Изход" title="Изход"><LogOut size={16} /></button></div>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div className="topbar-left"><button className="mobile-menu" onClick={() => setMobileNav(true)} aria-label="Отвори меню"><Menu size={20} /></button><div className="breadcrumb">MARK LIGHT LTD <ChevronRight size={14} /><strong>{section === 'overview' ? 'Общ преглед' : titles[section]}</strong></div></div>
          <div className="topbar-actions">{section !== 'overview' && <label className="searchbox"><Search size={15} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Търси..." aria-label="Търси в текущия раздел" /></label>}<button className="icon-btn theme-toggle" aria-label={theme === 'dark' ? 'Включи светла тема' : 'Включи тъмна тема'} title={theme === 'dark' ? 'Светла тема' : 'Тъмна тема'} onClick={() => setTheme((value) => value === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}</button><div className={`connection-pill ${apiState}`}><span />{apiState === 'connected' ? 'Базата е свързана' : apiState === 'demo' ? 'Демо режим' : apiState === 'error' ? 'Няма връзка' : 'Свързване…'}</div><button className="icon-btn" aria-label="Известия" onClick={() => setNotice('Нямате нови известия.')}><Bell size={18} /><i /></button><div className="top-separator" /><button className="top-avatar" title="Изход" onClick={() => void logout()}>{currentUser?.name.slice(0, 2).toLocaleUpperCase('bg-BG') || 'МК'}</button></div>
        </header>
        <div className="content">
          {currentUser && locations.length > 0 && <label className="form-field working-location"><span>Работен обект</span><select value={locationId} disabled={!['admin', 'manager'].includes(currentUser.role)} onChange={(event) => { setWorkingLocation(event.target.value); setLocationId(event.target.value); refreshData() }}>{locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label>}
          {notice && <div className={`notice ${apiState === 'error' ? 'notice-error' : ''}`} role="status">{apiState === 'error' && <CircleHelp size={17} />}{notice}<button onClick={() => setNotice('')} aria-label="Затвори"><X size={15} /></button></div>}
          {apiState === 'demo' && <div className="demo-banner"><Sparkles size={16} /><span>Разглеждате примерни данни. Настройте <code>DATABASE_URL</code>, за да свържете фирмената база.</span></div>}
          {apiState === 'error' && <div className="error-banner"><CircleHelp size={17} /><span>Данните не са заредени. Проверете PostgreSQL връзката и презаредете приложението.</span></div>}

          <div className="page-heading">
            <div><div className="eyebrow"><span className="eyebrow-dot" /> {todayLabel}</div><h1>{titles[section]}</h1><p>{section === 'overview' ? 'Ето как се развива бизнесът ви днес.' : `Управлявайте ${titles[section].toLowerCase()} и следете актуалните данни.`}</p></div>
            <div className="heading-actions"><button className="button button-outline" onClick={() => setNotice('Период: последните 7 дни')}><CalendarDays size={16} /> Последните 7 дни <ChevronDown size={14} /></button>{['products', 'customers', 'invoices'].includes(section) && canCreate(section) && <button className="button button-primary" onClick={() => { setEditingProduct(null); setEditingCustomer(null); setModalError(''); setModal(true) }}><Plus size={17} /> {addLabel}</button>}</div>
          </div>
          {section !== 'overview' && <label className="mobile-search"><Search size={18} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Търсене..." aria-label="Търси в текущия раздел" /></label>}

          {section === 'overview' && <Dashboard products={products} invoices={invoices} locationId={locationId} locationName={locations.find((location) => String(location.id) === locationId)?.name || ''} canManageStock={canAccess('purchases')} onNavigate={navigateTo} />}
          {section === 'products' && <ProductsView products={filteredProducts} onAdd={() => { setEditingProduct(null); setModalError(''); setModal(true) }} onEdit={(product) => { setEditingProduct(product); setModalError(''); setModal(true) }} onPrint={setLabelProduct} canAdd={canCreate('products')} canEdit={Boolean(currentUser && ['admin', 'manager'].includes(currentUser.role))} />}
          {section === 'customers' && <CustomersView customers={filteredCustomers} canEdit={canCreate('customers')} onEdit={(customer) => { setEditingCustomer(customer); setModalError(''); setModal(true) }} />}
          {section === 'invoices' && <InvoicesView invoices={filteredInvoices} onDetails={setDetailInvoice} onPay={apiState === 'connected' ? setPaymentInvoice : undefined} />}
          {['sales', 'inventory', 'purchases', 'suppliers', 'finance', 'reports'].includes(section) && <Operations key={locationId} section={section} apiState={apiState} products={products} customers={customers} search={search} onChanged={refreshData} locations={locations} locationId={locationId} canManageLocations={Boolean(currentUser && ['admin', 'manager'].includes(currentUser.role))} canRegisterProducts={Boolean(currentUser && ['admin', 'manager', 'warehouse'].includes(currentUser.role))} canManageSuppliers={Boolean(currentUser && ['admin', 'manager', 'warehouse'].includes(currentUser.role))} />}
          {section === 'users' && <UsersView apiState={apiState} locations={locations} />}
        </div>
        <footer className="footer"><span>© {currentYear} MARK LIGHT LTD</span><span>ERP система <i /> Всички системи работят</span></footer>
      </main>
      {modal && section === 'invoices' && <InvoiceForm products={products} customers={customers} apiState={apiState} onClose={() => setModal(false)} onSaved={(invoice) => { setInvoices((current) => [invoice, ...current]); setModal(false); setNotice(apiState === 'demo' ? 'Фактурата е създадена в демо режима.' : 'Фактурата е създадена успешно.'); if (apiState === 'connected') refreshData() }} />}
      {modal && section !== 'invoices' && <CreateModal section={section} product={editingProduct} customer={editingCustomer} imageMaxMb={imageMaxMb} error={modalError} busy={busy} locations={locations} stockLocationId={locationId} canSelectStockLocation={Boolean(currentUser && ['admin', 'manager'].includes(currentUser.role))} canEnterInitialStock={!currentUser || ['admin', 'manager'].includes(currentUser.role)} onStockLocationChange={(nextLocationId) => { setWorkingLocation(nextLocationId); setLocationId(nextLocationId); refreshData() }} onClose={() => { setModal(false); setEditingProduct(null); setEditingCustomer(null); setModalError('') }} onSubmit={submitForm} />}
      {labelProduct && <LabelModal product={labelProduct} onClose={() => setLabelProduct(null)} />}
      {detailInvoice && (apiState === 'connected' || apiState === 'demo') && <InvoiceDetails invoice={detailInvoice} apiState={apiState} onClose={() => setDetailInvoice(null)} />}
      {paymentInvoice && <PaymentModal invoice={paymentInvoice} busy={busy} onClose={() => setPaymentInvoice(null)} onSubmit={async (amount, method) => {
        setBusy(true)
        try {
          const response = await fetch(`/api/invoices/${paymentInvoice.id}/payments`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amount, method }) })
          const result = await response.json()
          if (!response.ok) throw new Error(result.error || 'Плащането не беше записано.')
          setPaymentInvoice(null)
          setNotice('Плащането е регистрирано.')
          refreshData()
        } catch (error) {
          setNotice(error instanceof Error ? error.message : 'Плащането не беше записано.')
        } finally {
          setBusy(false)
        }
      }} />}
    </div>
  )
}

function Dashboard({ products, invoices, locationId, locationName, canManageStock, onNavigate }: { products: Product[]; invoices: Invoice[]; locationId: string; locationName: string; canManageStock: boolean; onNavigate: (section: Section) => void }) {
  const lowStockProducts = products.flatMap((product) => {
    const stock = locationId
      ? product.locations?.find((location) => String(location.id) === locationId)?.stock
      : product.stock
    return stock !== undefined && Number(stock) <= product.low_stock_threshold
      ? [{ ...product, currentStock: Number(stock), minimumOrderQuantity: Math.max(0, product.low_stock_threshold + 1 - Number(stock)) }]
      : []
  })
  const lowStock = lowStockProducts.length
  const revenue = invoices.reduce((sum, invoice) => sum + Number(invoice.paid_total ?? (invoice.status === 'paid' ? invoice.total : 0)), 0)
  const totalOutstanding = invoices.reduce((sum, invoice) => sum + Number(invoice.balance_due ?? (invoice.status === 'paid' ? 0 : invoice.total)), 0)
  const averageOrder = invoices.length ? invoices.reduce((sum, i) => sum + Number(i.total), 0) / invoices.length : 0
  const revenueByDay = Array.from({ length: 7 }, (_, index) => {
    const date = new Date()
    date.setHours(12, 0, 0, 0)
    date.setDate(date.getDate() - 6 + index)
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    const day = new Intl.DateTimeFormat('bg-BG', { weekday: 'short' }).format(date).replace('.', '')
    const paidTotal = invoices.filter((invoice) => invoice.issue_date.slice(0, 10) === key).reduce((sum, invoice) => sum + Number(invoice.paid_total ?? (invoice.status === 'paid' ? invoice.total : 0)), 0)
    return { date: day, revenue: paidTotal }
  })
  return <>
    {lowStock > 0 && <div className="notice notice-error" role="status">
      {lowStock} продукта са на или под минималната наличност{locationName ? ` в ${locationName}` : ''}.
      {canManageStock && <button type="button" className="text-button" onClick={() => onNavigate('purchases')}>Преглед на доставките</button>}
    </div>}
    <section className="stats-grid">
      <StatCard label="Общо приходи" value={money(revenue)} change="Платени фактури" note={`${invoices.filter((i) => i.status === 'paid').length} платени`} icon={Wallet} color="violet" />
      <StatCard label="Поръчки" value={String(invoices.length)} change="Всички записи" note="фактури в системата" icon={ShoppingBag} color="blue" />
      <StatCard label="Средна поръчка" value={money(averageOrder)} change="Средна стойност" note="на фактура" icon={TrendingUp} color="amber" />
      <StatCard label="Чакащи плащания" value={money(totalOutstanding)} change={`${invoices.filter((i) => i.status !== 'paid').length} фактури`} note="изискват внимание" icon={CreditCard} color="green" negative />
    </section>
    <section className="overview-grid">
      <div className="panel revenue-panel">
        <div className="panel-heading"><div><h2>Платени фактури</h2><p>Стойност по дата на издаване за последните 7 дни</p></div><button className="more-btn" aria-label="Още опции"><Ellipsis size={20} /></button></div>
        <div className="chart-legend"><span><i className="legend-dot revenue-dot" /> Платени фактури</span><strong>Общо: <b>{money(revenue)}</b></strong></div>
        <div className="chart-wrap"><Suspense fallback={<div className="chart-loading" />}><RevenueChart data={revenueByDay} /></Suspense></div>
      </div>
      <div className="panel quick-panel">
        <div className="panel-heading"><div><h2>Бързи действия</h2><p>Най-използваните инструменти</p></div></div>
        <div className="quick-actions">
          <button onClick={() => onNavigate('invoices')}><span className="quick-icon purple"><FilePlus2 size={18} /></span><span><strong>Нова фактура</strong><small>Издай фактура за клиент</small></span><ChevronRight size={16} /></button>
          <button onClick={() => onNavigate('products')}><span className="quick-icon orange"><Package size={18} /></span><span><strong>Добави продукт</strong><small>Разшири продуктовия каталог</small></span><ChevronRight size={16} /></button>
          <button onClick={() => onNavigate('customers')}><span className="quick-icon blue"><Users size={18} /></span><span><strong>Нов клиент</strong><small>Добави клиентска информация</small></span><ChevronRight size={16} /></button>
        </div>
        <div className="upgrade-card"><div className="upgrade-spark"><Zap size={16} fill="currentColor" /></div><strong>По-малко ръчна работа</strong><p>Автоматизирайте повтарящите се задачи и спестете време.</p><button onClick={() => onNavigate('reports')}>Разгледай възможностите <ArrowUpRight size={14} /></button><span className="upgrade-orb orb-one" /><span className="upgrade-orb orb-two" /></div>
      </div>
    </section>
    <section className="bottom-grid">
      <div className="panel table-panel">
        <div className="panel-heading"><div><h2>Последни фактури</h2><p>Проследявайте плащанията си</p></div><button className="text-button" onClick={() => onNavigate('invoices')}>Всички фактури <ArrowUpRight size={14} /></button></div>
        <InvoiceTable invoices={invoices.slice(0, 4)} />
      </div>
      <div className="panel stock-panel">
        <div className="panel-heading"><div><h2>Ниски наличности</h2><p>{locationName ? `За презареждане в ${locationName}` : 'Продукти за презареждане'}</p></div><button className="more-btn" onClick={() => onNavigate('inventory')} aria-label="Виж склада"><ArrowUpRight size={17} /></button></div>
        {lowStockProducts.slice(0, 3).map((product) => <div className="stock-item" key={product.id}><ProductImage className="product-thumb stock-product-image" imageUrl={product.image_url} alt={product.name} /><div className="stock-copy"><strong>{product.name}</strong><small>{product.sku} · поръчай поне {product.minimumOrderQuantity} бр., за да е над прага</small></div><span className={`stock-qty ${product.currentStock <= 8 ? 'critical' : ''}`}>{product.currentStock} бр.</span></div>)}
        {!lowStock && <div className="empty-note"><Check size={17} /> Всички продукти са с достатъчна наличност.</div>}
        <button className="stock-link" onClick={() => onNavigate('inventory')}>Отвори склада <ChevronRight size={15} /></button>
      </div>
    </section>
  </>
}

function StatCard({ label, value, change, note, icon: Icon, color, negative = false }: { label: string; value: string; change: string; note: string; icon: typeof Wallet; color: string; negative?: boolean }) {
  return <article className="stat-card"><div className="stat-top"><span>{label}</span><span className={`stat-icon ${color}`}><Icon size={17} /></span></div><strong className="stat-value">{value}</strong><div className="stat-foot"><span className={`stat-change ${negative ? 'neutral' : ''}`}>{!negative && <ArrowUpRight size={13} />}{change}</span><span className="stat-note">{note}</span></div></article>
}

function InvoiceTable({ invoices, onPay, onDetails }: { invoices: Invoice[]; onPay?: (invoice: Invoice) => void; onDetails?: (invoice: Invoice) => void }) {
  return <DataTable title="Фактури" rows={invoices} rowKey={(row) => row.id} empty="Няма фактури за показване." columns={[
    { label: 'Номер', value: (row) => row.number, render: (row) => <strong className="invoice-no">{row.number}</strong> },
    { label: 'Клиент', value: (row) => row.customer_name },
    { label: 'Обект', value: (row) => row.location_name || 'Неизвестен' },
    { label: 'Дата', value: (row) => prettyDate(row.issue_date), sortValue: (row) => row.issue_date },
    { label: 'Сума (EUR)', value: (row) => Number(row.total), render: (row) => money(Number(row.total)) },
    { label: 'Статус', value: (row) => ({ paid: 'Платена', pending: 'Изчаква', overdue: 'Просрочена', draft: 'Чернова' }[row.status] || row.status), render: (row) => <Status status={row.status} /> },
  ]} actions={onDetails || onPay ? (row) => <div className="product-actions">{onDetails && <button className="button button-outline small-button" onClick={() => onDetails(row)}>Преглед</button>}{onPay && row.status !== 'paid' && <button className="button button-outline small-button" onClick={() => onPay(row)}><CreditCard size={13} /> Плащане</button>}</div> : undefined} />
}

function Status({ status }: { status: string }) {
  const labels: Record<string, string> = { paid: 'Платена', pending: 'Изчаква', overdue: 'Просрочена', draft: 'Чернова' }
  return <span className={`status-badge ${status}`}>{status === 'paid' && <Check size={11} />}{labels[status] || status}</span>
}

function ProductsView({ products, onAdd, onEdit, onPrint, canAdd, canEdit }: { products: Product[]; onAdd: () => void; onEdit: (product: Product) => void; onPrint: (product: Product) => void; canAdd: boolean; canEdit: boolean }) {
  return <section className="panel data-panel product-data-panel">
    <div className="data-toolbar"><div><h2>Продуктов каталог</h2><p>{products.length} продукта · снимки, характеристики и наличност</p></div></div>
    <DataTable title="Продукти" rows={products} rowKey={(row) => row.id} empty="Няма продукти за показване." columns={[
      { label: 'Продукт', value: (row) => row.name, render: (row) => <span className="product-cell"><ProductImage className="product-thumb table-product-image" imageUrl={row.image_url} alt={row.name} /><span className="product-cell-details"><strong>{row.name}</strong><small>№ на продукта: {row.sku}</small></span></span> },
      { label: 'Номер на продукта (SKU)', value: (row) => row.sku }, { label: 'Категория', value: (row) => row.category },
      { label: 'Технически данни', value: (row) => [row.wattage ? `${row.wattage}W` : '', row.voltage || '', row.color_temperature ? `${row.color_temperature}K` : '', row.color || '', row.warranty_months ? `${row.warranty_months} мес.` : ''].filter(Boolean).join(' · ') || '—' },
      { label: 'Общо наличност', value: (row) => Number(row.stock), render: (row) => <span className={`stock-label ${isLowStock(row) ? 'low' : ''}`}>{row.stock} бр.</span> },
      { label: 'По обекти', value: (row) => row.locations?.map((location) => `${location.name}: ${location.stock} бр.`).join(' · ') || '—' },
      { label: 'Цена (EUR)', value: (row) => Number(row.price), render: (row) => money(Number(row.price)) },
      { label: 'Статус', value: (row) => isLowStock(row) ? 'Ниска наличност' : 'В наличност', render: (row) => <span className={`status-badge ${isLowStock(row) ? 'overdue' : 'paid'}`}>{isLowStock(row) ? 'Ниска наличност' : 'В наличност'}</span> },
    ]} actions={(product) => <div className="product-actions"><button className="row-more edit-product-button" aria-label={`Етикет за ${product.name}`} title="Печат на етикет" onClick={() => onPrint(product)}><Printer size={17} /></button><button className="row-more edit-product-button" aria-label={`Редактирай ${product.name}`} title="Редактирай продукт" disabled={!canEdit} onClick={() => onEdit(product)}><Pencil size={17} /></button></div>}
      renderMobile={(product) => <article className="product-card">
        <div className="product-card-heading"><ProductImage className="product-thumb table-product-image" imageUrl={product.image_url} alt={product.name} /><div><strong>{product.name}</strong><small>№ на продукта: {product.sku}</small></div></div>
        <div className="product-card-details"><span>{product.category}</span><strong>{money(Number(product.price))}</strong><span className={`stock-label ${isLowStock(product) ? 'low' : ''}`}>{product.stock} бр.</span></div>
        {product.locations && <p>По обекти: {product.locations.map((location) => `${location.name}: ${location.stock} бр.`).join(' · ')}</p>}
        <div className="product-card-actions"><button className="button button-outline" onClick={() => onPrint(product)}><Printer size={16} /> Етикет</button>{canEdit && <button className="button button-outline" onClick={() => onEdit(product)}><Pencil size={16} /> Редактирай</button>}</div>
      </article>} />
    {canAdd && <button className="floating-add" onClick={onAdd}><Plus size={16} /> Нов продукт</button>}
  </section>
}

function LabelModal({ product, onClose }: { product: Product; onClose: () => void }) {
  const [copies, setCopies] = useState(1)
  const barcodeValue = (product.barcode || product.sku).trim()
  const validCode = /^[\x20-\x7e]{1,24}$/.test(barcodeValue)
  const encoded = useMemo(() => {
    if (!validCode) return ''
    const result: { encodings?: { data: string }[] } = {}
    JsBarcode(result, barcodeValue, { format: 'CODE128', displayValue: false })
    return result.encodings?.map((encoding) => encoding.data).join('') || ''
  }, [barcodeValue, validCode])
  const bars = useMemo(() => {
    const rectangles: { start: number; width: number }[] = []
    for (let index = 0; index < encoded.length;) {
      if (encoded[index] === '0') { index += 1; continue }
      const start = index
      while (encoded[index] === '1') index += 1
      rectangles.push({ start, width: index - start })
    }
    return rectangles
  }, [encoded])

  return <div className="modal-backdrop label-dialog" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
    <section className="modal label-modal" role="dialog" aria-modal="true" aria-labelledby="label-modal-title">
      <div className="modal-header"><div><span className="modal-kicker">MARK LIGHT ERP</span><h2 id="label-modal-title">Печат на етикет · 70 × 60 мм</h2></div><button className="icon-btn" onClick={onClose} aria-label="Затвори"><X size={18} /></button></div>
      <div className="modal-fields label-options">
        <p>Преглед на етикета за {product.name}. Изберете принтера и размер 70 × 60 мм в настройките за печат.</p>
        {!encoded && <p className="image-error" role="alert">Баркодът (или SKU, ако няма баркод) трябва да съдържа до 24 латински букви, цифри или стандартни символи. Редактирайте продукта, преди да печатате.</p>}
        <label className="form-field"><span>Брой етикети (1–100)</span><input type="number" min="1" max="100" step="1" value={copies} onChange={(event) => setCopies(Number(event.target.value))} /></label>
      </div>
      <div className="label-preview">
        <ProductLabel product={product} barcodeValue={barcodeValue} encoded={encoded} bars={bars} />
      </div>
      <div className="modal-actions"><button className="button button-outline" onClick={onClose}>Отказ</button><button className="button button-primary" disabled={!encoded || !Number.isInteger(copies) || copies < 1 || copies > 100} onClick={() => window.print()}><Printer size={16} /> Печат</button></div>
    </section>
    <div className="label-print-pages" aria-hidden="true">
      {encoded && Number.isInteger(copies) && copies >= 1 && copies <= 100 && Array.from({ length: copies }, (_, index) => <ProductLabel key={index} product={product} barcodeValue={barcodeValue} encoded={encoded} bars={bars} />)}
    </div>
  </div>
}

function ProductLabel({ product, barcodeValue, encoded, bars }: { product: Product; barcodeValue: string; encoded: string; bars: { start: number; width: number }[] }) {
  return <div className="thermal-label">
    <img className="label-brand" src={logo} alt="MARK LIGHT Lighting Trade" />
    <div className="label-product-name">{product.name}</div>
    <div className="label-price">{money(Number(product.price))}</div>
    {encoded && <svg className="label-barcode" viewBox={`0 0 ${encoded.length + 20} 60`} preserveAspectRatio="none" shapeRendering="crispEdges" aria-label={`Баркод ${barcodeValue}`}><rect width="100%" height="100%" fill="white" />{bars.map((bar) => <rect key={bar.start} x={bar.start + 10} y="0" width={bar.width} height="60" fill="black" />)}</svg>}
    <div className="label-barcode-value">{barcodeValue}</div>
    <div className="label-sku">SKU: {product.sku}</div>
  </div>
}

function CustomersView({ customers, canEdit, onEdit }: { customers: Customer[]; canEdit: boolean; onEdit: (customer: Customer) => void }) {
  return <section className="panel data-panel"><div className="data-toolbar"><div><h2>Клиентска база</h2><p>{customers.length} клиенти</p></div></div><DataTable title="Клиенти" rows={customers} rowKey={(row) => row.id} empty="Няма клиенти за показване." columns={[
    { label: 'Компания', value: (row) => row.company }, { label: 'ЕИК / идентификатор', value: (row) => row.eik }, { label: 'ДДС номер', value: (row) => row.vat_number }, { label: 'Адрес', value: (row) => row.address }, { label: 'МОЛ', value: (row) => row.mol }, { label: 'Лице за контакт', value: (row) => row.name }, { label: 'Имейл', value: (row) => row.email }, { label: 'Телефон', value: (row) => row.phone }, { label: 'Оборот (EUR)', value: (row) => Number(row.total_spent), render: (row) => money(Number(row.total_spent)) },
  ]} actions={canEdit ? (customer) => <button className="row-more edit-product-button" aria-label={`Редактирай ${customer.company}`} onClick={() => onEdit(customer)}><Pencil size={17} /></button> : undefined}
    renderMobile={(customer) => <article className="product-card"><div className="product-card-heading"><div><strong>{customer.company}</strong><small>ЕИК / идентификатор: {customer.eik || 'Не е въведен'}</small><small>Адрес: {customer.address || 'Не е въведен'}</small><small>ДДС номер: {customer.vat_number || 'Не е въведен'}</small><small>МОЛ: {customer.mol || 'Не е въведено'}</small><small>Контакт: {customer.name || 'Не е въведен'}</small><small>{customer.email || ''} {customer.phone || ''}</small></div></div>{canEdit && <div className="product-card-actions"><button className="button button-outline" onClick={() => onEdit(customer)}><Pencil size={16} /> Редактирай</button></div>}</article>} /></section>
}

function InvoicesView({ invoices, onPay, onDetails }: { invoices: Invoice[]; onPay?: (invoice: Invoice) => void; onDetails: (invoice: Invoice) => void }) {
  return <section className="panel data-panel"><div className="data-toolbar"><div><h2>Всички фактури</h2><p>Следете статуса и плащанията</p></div></div><InvoiceTable invoices={invoices} onPay={onPay} onDetails={onDetails} /></section>
}

function CreateModal({ section, product, customer, imageMaxMb, error, busy, locations, stockLocationId, canSelectStockLocation, canEnterInitialStock, onStockLocationChange, onClose, onSubmit }: {
  section: Section
  product: Product | null
  customer: Customer | null
  imageMaxMb: number
  error: string
  busy: boolean
  locations: Location[]
  stockLocationId: string
  canSelectStockLocation: boolean
  canEnterInitialStock: boolean
  onStockLocationChange: (locationId: string) => void
  onClose: () => void
  onSubmit: (data: FormData) => void
}) {
  const type = section === 'customers' ? 'customer' : 'product'
  const title = type === 'customer' ? customer ? 'Редактиране на клиент' : 'Нов клиент' : product ? 'Редактиране на продукт' : 'Нов продукт'
  const [previewUrl, setPreviewUrl] = useState(product?.image_url || '')
  const [imageError, setImageError] = useState('')
  useEffect(() => () => {
    if (previewUrl.startsWith('blob:')) URL.revokeObjectURL(previewUrl)
  }, [previewUrl])

  function chooseFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    if (!file) return
    if (file.size > imageMaxMb * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setImageError(`Изберете PNG, JPEG или WebP файл до ${imageMaxMb} MB.`)
      event.currentTarget.value = ''
      setPreviewUrl(product?.image_url || '')
      return
    }
    setImageError('')
    const form = event.currentTarget.form
    const urlInput = form?.elements.namedItem('image_url')
    if (urlInput instanceof HTMLInputElement) urlInput.value = ''
    const removeInput = form?.elements.namedItem('remove_image')
    if (removeInput instanceof HTMLInputElement) removeInput.checked = false
    setPreviewUrl(URL.createObjectURL(file))
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (imageError) return
    void onSubmit(new FormData(event.currentTarget))
  }
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}><section className="modal product-modal" role="dialog" aria-modal="true" aria-labelledby="modal-title">
    <div className="modal-header"><div><span className="modal-kicker">MARK LIGHT ERP</span><h2 id="modal-title">{title}</h2></div><button className="icon-btn" onClick={onClose} aria-label="Затвори"><X size={18} /></button></div>
    <form onSubmit={submit}><div className="modal-fields">
      {type === 'product' && <>
        <div className="product-form-grid">
          <div className="product-form-main">
            <Field label="Име на продукта" name="name" placeholder="Напр. LED панел 60×60" defaultValue={product?.name || ''} required />
            <div className="field-row"><Field label="Номер на продукта (SKU)" name="sku" placeholder="Автоматичен при празно поле" defaultValue={product?.sku || ''} required={Boolean(product)} /><Field label="Категория" name="category" placeholder="Осветление" defaultValue={product?.category || ''} required /></div>
            {!product && <small className="auth-help">Оставете номера празен, за да се генерира автоматично при запазване, или въведете собствен. Номерът е различен от баркода.</small>}
            {!product && locations.length > 0 && <><label className="form-field"><span>Обект за началната наличност</span>{canSelectStockLocation
              ? <select value={stockLocationId} onChange={(event) => onStockLocationChange(event.target.value)} required><option value="" disabled>Изберете обект</option>{locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}</select>
              : <input value={locations.find((location) => String(location.id) === stockLocationId)?.name || 'Назначеният обект'} readOnly />}</label><small className="auth-help">Началното количество ще се запише директно в този обект.</small></>}
            <div className="field-row">{product ? <div className="stock-readonly"><span>Наличност</span><strong>{product.stock} бр.</strong><small>Променя се през модула „Склад“.</small></div> : canEnterInitialStock
              ? <Field label="Начална наличност" name="stock" type="number" min="0" step="1" placeholder="0" required />
              : <div className="stock-readonly"><span>Начална наличност</span><strong>0 бр.</strong><small>Добавете количество при приемане на доставка.</small><input type="hidden" name="stock" value="0" /></div>}<Field label="Цена (EUR)" name="price" type="number" min="0" step="0.01" placeholder="0.00" defaultValue={product?.price ?? ''} required /></div>
            <Field label="Праг за ниска наличност (бр.)" name="low_stock_threshold" type="number" min="0" max="2147483647" step="1" defaultValue={product?.low_stock_threshold ?? 5} required />
            <small className="auth-help">Предупреждение при наличност, равна на или по-малка от този праг.</small>
            <Field label="Баркод" name="barcode" placeholder="EAN / UPC" defaultValue={product?.barcode || ''} />
            <div className="field-row"><Field label="Мощност (W)" name="wattage" type="number" min="0" step="0.01" defaultValue={product?.wattage ?? ''} /><Field label="Напрежение" name="voltage" placeholder="12V / 24V / 230V" defaultValue={product?.voltage || ''} /></div>
            <div className="field-row"><Field label="Цветна температура (K)" name="color_temperature" type="text" maxLength={24} placeholder="Напр. 2700 или 2700-6500" defaultValue={product?.color_temperature ?? ''} /><Field label="Цвят" name="color" placeholder="Черен / бял" defaultValue={product?.color || ''} /></div>
            <Field label="Гаранция (месеци)" name="warranty_months" type="number" min="0" step="1" defaultValue={product?.warranty_months ?? ''} />
          </div>
          <aside className="product-image-editor">
            <ProductImage className="image-preview" imageUrl={previewUrl} alt="Преглед на снимката на продукта" />
            <label className="button button-outline file-picker"><Plus size={15} /> Избери от компютъра<input type="file" name="image_file" accept="image/png,image/jpeg,image/webp" onChange={chooseFile} /></label>
            <Field label="Или HTTPS адрес на изображение" name="image_url" type="url" placeholder="https://example.com/image.jpg" defaultValue={product?.image_url?.startsWith('https://') ? product.image_url : ''} onChange={(event) => {
              const value = event.currentTarget.value.trim()
              const form = event.currentTarget.form
              const fileInput = form?.elements.namedItem('image_file')
              if (fileInput instanceof HTMLInputElement) fileInput.value = ''
              const removeInput = form?.elements.namedItem('remove_image')
              if (removeInput instanceof HTMLInputElement) removeInput.checked = false
              try {
                setPreviewUrl(value && new URL(value).protocol === 'https:' ? value : product?.image_url || '')
              } catch {
                setPreviewUrl(product?.image_url || '')
              }
            }} />
            <small className="image-help">PNG, JPEG или WebP · максимум {imageMaxMb} MB</small>
            {product?.image_url && <label className="remove-image-control"><input type="checkbox" name="remove_image" /> Премахни текущата снимка</label>}
            {imageError && <span className="image-error" role="alert">{imageError}</span>}
          </aside>
        </div>
      </>}
      {type === 'customer' && <>
        <Field label="Наименование на фирмата" name="company" placeholder="Име на фирмата" defaultValue={customer?.company || ''} maxLength={300} required />
        <Field label="Адрес за фактуриране" name="address" placeholder="Пълен адрес на фирмата" defaultValue={customer?.address || ''} maxLength={300} />
        <div className="field-row"><Field label="ЕИК / идентификатор" name="eik" defaultValue={customer?.eik || ''} maxLength={300} /><Field label="ДДС номер (ако е регистриран)" name="vat_number" defaultValue={customer?.vat_number || ''} maxLength={300} /></div>
        <Field label="МОЛ / представляващ" name="mol" defaultValue={customer?.mol || ''} maxLength={300} />
        <Field label="Лице за контакт" name="name" placeholder="Име и фамилия" defaultValue={customer?.name || ''} maxLength={300} />
        <div className="field-row"><Field label="Имейл (по избор)" name="email" type="email" placeholder="office@company.bg" defaultValue={customer?.email || ''} maxLength={300} /><Field label="Телефон (по избор)" name="phone" placeholder="+359 ..." defaultValue={customer?.phone || ''} maxLength={300} /></div>
        <small className="auth-help">Проверете реквизитите според вида клиент и сделката. За фактурата е необходим пълен адрес.</small>
      </>}
      {error && <div className="notice notice-error" role="alert">{error}</div>}
    </div><div className="modal-actions"><button type="button" className="button button-outline" onClick={onClose}>Отказ</button><button type="submit" className="button button-primary" disabled={busy}>{busy ? 'Запазване…' : product || customer ? 'Запази промените' : <><Plus size={16} /> Създай</>}</button></div></form>
  </section></div>
}

function Field({ label, ...props }: React.InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return <label className="form-field"><span>{label}</span><input {...props} /></label>
}

function PaymentModal({ invoice, busy, onClose, onSubmit }: { invoice: Invoice; busy: boolean; onClose: () => void; onSubmit: (amount: number, method: string) => void }) {
  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    onSubmit(Number(form.get('amount')), String(form.get('method')))
  }
  const remaining = Number(invoice.balance_due ?? invoice.total)
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}><section className="modal" role="dialog" aria-modal="true" aria-labelledby="payment-title"><div className="modal-header"><div><span className="modal-kicker">{invoice.number}</span><h2 id="payment-title">Регистрирай плащане</h2></div><button className="icon-btn" onClick={onClose} aria-label="Затвори"><X size={18} /></button></div><form onSubmit={submit}><div className="modal-fields"><p className="payment-balance">Остатък за плащане: <strong>{money(remaining)}</strong></p><Field label="Сума (EUR)" name="amount" type="number" min="0.01" max={remaining} step="0.01" defaultValue={remaining.toFixed(2)} required /><label className="form-field"><span>Начин на плащане</span><select name="method" defaultValue="bank_transfer"><option value="bank_transfer">Банков превод</option><option value="cash">В брой</option><option value="card">Карта</option></select></label></div><div className="modal-actions"><button type="button" className="button button-outline" onClick={onClose}>Отказ</button><button type="submit" className="button button-primary" disabled={busy}>{busy ? 'Запазване…' : <><CreditCard size={15} /> Запиши плащане</>}</button></div></form></section></div>
}

function AuthScreen({ mode, busy, notice, theme, onThemeToggle, onSubmit, onRetry }: { mode: AuthGate; busy: boolean; notice: string; theme: 'light' | 'dark'; onThemeToggle: () => void; onSubmit: (mode: 'setup' | 'login', payload: { name?: string; email: string; password: string }) => void; onRetry: () => void }) {
  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    onSubmit(mode === 'setup' ? 'setup' : 'login', {
      name: mode === 'setup' ? String(form.get('name')) : undefined,
      email: String(form.get('email')),
      password: String(form.get('password')),
    })
  }
  const unavailable = mode === 'unavailable'
  return <main className="auth-page"><section className="auth-card">
    <div className="auth-card-top"><img className="brand-logo auth-brand" src={logo} alt="MARK LIGHT Lighting Trade" /><button className="icon-btn theme-toggle" aria-label={theme === 'dark' ? 'Включи светла тема' : 'Включи тъмна тема'} onClick={onThemeToggle}>{theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}</button></div>
    <span className="modal-kicker">MARK LIGHT BUSINESS SUITE</span>
    <h1>{mode === 'checking' ? 'Проверка на достъпа' : mode === 'setup' ? 'Създайте администратор' : unavailable ? 'Системата не е достъпна' : 'Вход в системата'}</h1>
    <p>{mode === 'setup' ? 'Създайте първия профил. Той ще получи администраторски права и ще може да добавя потребители.' : mode === 'login' ? 'Влезте с фирмения си профил, за да продължите.' : unavailable ? 'Проверете връзката с API и миграциите на базата данни.' : 'Моля, изчакайте…'}</p>
    {notice && <div className="notice notice-error" role="alert">{notice}</div>}
    {(mode === 'setup' || mode === 'login') && <form onSubmit={submit} className="auth-form">
      {mode === 'setup' && <Field label="Име и фамилия" name="name" autoComplete="name" minLength={2} maxLength={120} required />}
      <Field label="Имейл" name="email" type="email" autoComplete="username" required />
      <Field label="Парола" name="password" type="password" autoComplete={mode === 'setup' ? 'new-password' : 'current-password'} minLength={12} maxLength={256} required />
      {mode === 'setup' && <small className="auth-help">Използвайте поне 12 символа. Паролата се съхранява като криптографски хеш.</small>}
      <button className="button button-primary auth-submit" type="submit" disabled={busy}>{busy ? 'Моля, изчакайте…' : mode === 'setup' ? 'Създай администратор' : 'Вход'}</button>
    </form>}
    {unavailable && <button className="button button-outline auth-submit" onClick={onRetry}>Опитай отново</button>}
  </section></main>
}

type ManagedUser = { id: string | number; name: string; email: string; role: AuthUser['role']; location_id: string | number | null; active: boolean; created_at: string }

function UsersView({ apiState, locations }: { apiState: ApiState; locations: Location[] }) {
  const [users, setUsers] = useState<ManagedUser[]>([])
  const [modal, setModal] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [reloadKey, setReloadKey] = useState(0)
  const [isManager, setIsManager] = useState(false)
  useEffect(() => {
    if (apiState !== 'connected') return
    let active = true
    fetch('/api/users').then(async (response) => {
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Потребителите не могат да бъдат заредени.')
      if (active) setUsers(result as ManagedUser[])
    }).catch((loadError: unknown) => {
      if (active) setError(loadError instanceof Error ? loadError.message : 'Потребителите не могат да бъдат заредени.')
    })
    return () => { active = false }
  }, [apiState, reloadKey])

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/users', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        name: form.get('name'), email: form.get('email'), password: form.get('password'), role: form.get('role'), location_id: form.get('location_id'),
      }) })
      const result = await response.json() as { error?: string }
      if (!response.ok) throw new Error(result.error || 'Потребителят не беше създаден.')
      setModal(false)
      setNotice('Потребителят е създаден. Изпратете му данните за вход по защитен канал.')
      setReloadKey((value) => value + 1)
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Потребителят не беше създаден.')
    } finally {
      setBusy(false)
    }
  }

  async function assignLocation(userId: string | number, assignedLocationId: string) {
    setError('')
    setBusy(true)
    try {
      const response = await fetch(`/api/users/${userId}/location`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ location_id: assignedLocationId }) })
      const result = await response.json() as { error?: string }
      if (!response.ok) throw new Error(result.error || 'Обектът не беше променен.')
      setNotice('Обектът на потребителя е променен.')
      setReloadKey((value) => value + 1)
    } catch (assignError) {
      setError(assignError instanceof Error ? assignError.message : 'Обектът не беше променен.')
    } finally {
      setBusy(false)
    }
  }

  if (apiState !== 'connected') return <section className="panel operations-empty"><h2>Потребители и роли</h2><p>Управлението е налично след свързване с PostgreSQL.</p></section>
  return <section className="panel data-panel users-panel">
    <div className="data-toolbar"><div><h2>Потребители и роли</h2><p>{users.length} профила · достъпът се проверява при всяка API заявка</p></div><button className="button button-primary small-button" onClick={() => { setIsManager(false); setModal(true) }}><Plus size={15} /> Нов потребител</button></div>
    {notice && <div className="notice" role="status">{notice}<button onClick={() => setNotice('')} aria-label="Затвори"><X size={14} /></button></div>}
    {error && <div className="notice notice-error" role="alert">{error}<button onClick={() => setError('')} aria-label="Затвори"><X size={14} /></button></div>}
    <DataTable title="Потребители" rows={users} rowKey={(row) => row.id} empty="Няма добавени профили." columns={[
      { label: 'Потребител', value: (row) => row.name }, { label: 'Имейл', value: (row) => row.email },
      { label: 'Роля', value: (row) => roleLabels[row.role] },
      { label: 'Работен обект', value: (row) => ['admin', 'manager'].includes(row.role) ? 'Всички' : locations.find((location) => String(location.id) === String(row.location_id))?.name || 'Не е определен', render: (row) => ['admin', 'manager'].includes(row.role) ? 'Всички' : <select aria-label={`Обект на ${row.name}`} value={String(row.location_id || '')} disabled={busy} onChange={(event) => void assignLocation(row.id, event.target.value)}><option value="" disabled>Изберете обект</option>{locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}</select> },
      { label: 'Статус', value: (row) => row.active ? 'Активен' : 'Неактивен', render: (row) => <span className={`status-badge ${row.active ? 'paid' : 'overdue'}`}>{row.active ? 'Активен' : 'Неактивен'}</span> },
      { label: 'Създаден', value: (row) => prettyDate(row.created_at), sortValue: (row) => row.created_at },
    ]} />
    {modal && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setModal(false) }}><section className="modal" role="dialog" aria-modal="true" aria-labelledby="user-modal-title"><div className="modal-header"><div><span className="modal-kicker">MARK LIGHT ERP</span><h2 id="user-modal-title">Нов потребител</h2></div><button className="icon-btn" onClick={() => setModal(false)} aria-label="Затвори"><X size={18} /></button></div><form onSubmit={(event) => void submit(event)}><div className="modal-fields"><Field label="Име и фамилия" name="name" minLength={2} maxLength={120} required /><Field label="Имейл" name="email" type="email" required /><Field label="Временна парола" name="password" type="password" minLength={12} maxLength={256} required /><label className="form-field"><span>Роля</span><select name="role" defaultValue="sales" onChange={(event) => setIsManager(event.target.value === 'manager')}><option value="manager">Мениджър</option><option value="sales">Продажби</option><option value="warehouse">Склад</option><option value="finance">Финанси</option></select></label>{!isManager && <label className="form-field"><span>Работен обект</span><select name="location_id" defaultValue="" required><option value="">Изберете обект</option>{locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label>}<small className="auth-help">Минимум 12 символа. Потребителят може да влезе веднага след създаването.</small></div><div className="modal-actions"><button type="button" className="button button-outline" onClick={() => setModal(false)}>Отказ</button><button type="submit" className="button button-primary" disabled={busy}>{busy ? 'Създаване…' : 'Създай профил'}</button></div></form></section></div>}
  </section>
}

export default App
