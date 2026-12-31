process.env.ERP_SERVERLESS = '1'
const { default: app } = await import('../server/index.js')

export default function handler(request, response) {
  const url = new URL(request.url, 'http://localhost')
  const path = url.searchParams.get('__erp_path')
  if ((url.pathname === '/api' || url.pathname === '/api/index') && path !== null) {
    url.searchParams.delete('__erp_path')
    request.url = `/api/${path}${url.search}`
  }
  return app(request, response)
}
