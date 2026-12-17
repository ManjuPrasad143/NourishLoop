const { apiPost } = vi.hoisted(() => ({
  apiPost: vi.fn(),
}))

vi.unmock('../../services/api')

vi.mock('axios', () => ({
  default: {
    create: () => ({
      post: apiPost,
      get: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
      interceptors: {
        request: { use: vi.fn() },
        response: { use: vi.fn() },
      },
    }),
    isAxiosError: vi.fn(),
  },
}))

import { registerUser } from '../../services/api'

describe('registerUser', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiPost.mockResolvedValue({ data: { data: { token: 'token' } } })
  })

  it('preserves FormData for certificate uploads and allows the browser to add its boundary', async () => {
    const formData = new FormData()
    formData.append('name', 'NGO')
    formData.append('role', 'NGO')

    await registerUser(formData)

    expect(apiPost).toHaveBeenCalledWith('/auth/register', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 90000,
    })
    expect(formData.get('role')).toBe('NGO')
  })
})
