import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'

type Point = { date: string; revenue: number }

const money = (value: number) => new Intl.NumberFormat('bg-BG', { style: 'currency', currency: 'EUR', maximumFractionDigits: 2 }).format(value)

export default function RevenueChart({ data }: { data: Point[] }) {
  return <ResponsiveContainer width="100%" height="100%">
    <AreaChart data={data} margin={{ top: 10, right: 4, left: -20, bottom: 0 }}>
      <defs>
        <linearGradient id="revenueFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#6558e8" stopOpacity={0.17} />
          <stop offset="95%" stopColor="#6558e8" stopOpacity={0} />
        </linearGradient>
      </defs>
      <CartesianGrid stroke="#eef0f4" strokeDasharray="4 5" vertical={false} />
      <XAxis dataKey="date" axisLine={false} tickLine={false} tick={{ fill: '#9299a8', fontSize: 11 }} dy={10} />
      <YAxis axisLine={false} tickLine={false} tick={{ fill: '#9299a8', fontSize: 11 }} tickFormatter={(value: number) => `${value / 1000}k`} />
      <Tooltip formatter={(value) => [money(Number(value)), '']} contentStyle={{ borderRadius: 10, border: '1px solid #eceef2', boxShadow: '0 8px 24px #17203a12', fontSize: 12 }} />
      <Area type="monotone" dataKey="revenue" name="Платени фактури" stroke="#6558e8" strokeWidth={2.5} fill="url(#revenueFill)" />
    </AreaChart>
  </ResponsiveContainer>
}
