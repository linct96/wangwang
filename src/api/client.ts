export class ApiError extends Error {
  readonly code?: string

  constructor(message: string, code?: string) {
    super(message)
    this.name = 'ApiError'
    this.code = code
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...init,
    headers: init?.body ? { 'Content-Type': 'application/json', ...init.headers } : init?.headers,
  })
  if (response.status === 401 && path !== '/auth/login') {
    window.location.reload()
    throw new Error('请先登录')
  }
  const payload = (await response.json()) as { data?: T; error?: { message: string; code?: string } }
  if (!response.ok || payload.data === undefined) {
    throw new ApiError(payload.error?.message || '请求失败', payload.error?.code)
  }
  return payload.data
}
