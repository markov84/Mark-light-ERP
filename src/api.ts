let workingLocation = ''

export function getWorkingLocation() {
  return workingLocation
}

export function setWorkingLocation(locationId: string) {
  workingLocation = locationId
}

export function apiFetch(input: string, init?: RequestInit) {
  const headers = new Headers(init?.headers)
  if (workingLocation && !(input === '/api/locations' && (!init?.method || init.method === 'GET'))) {
    headers.set('X-ERP-Location', workingLocation)
  }
  return globalThis.fetch(input, { ...init, headers })
}
