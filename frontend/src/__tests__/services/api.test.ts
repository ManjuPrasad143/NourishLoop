const { apiPost, apiGet, apiPatch } = vi.hoisted(() => ({
  apiPost: vi.fn(),
  apiGet: vi.fn(),
  apiPatch: vi.fn(),
}))

vi.unmock('../../services/api')

vi.mock('axios', () => ({
  default: {
    create: () => ({
      post: apiPost,
      get: apiGet,
      put: vi.fn(),
      patch: apiPatch,
      delete: vi.fn(),
      interceptors: {
        request: { use: vi.fn() },
        response: { use: vi.fn() },
      },
    }),
    isAxiosError: vi.fn(),
  },
}))

import { acceptVolunteerTask, registerUser, warmUpApi } from '../../services/api'

describe('registerUser', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    apiPost.mockResolvedValue({ data: { data: { token: 'token' } } })
    apiGet.mockResolvedValue({ data: { status: 'OK' } })
    apiPatch.mockResolvedValue({
      data: { id: 'donation-1', status: 'CLAIMED', volunteerId: 'volunteer-1' },
    })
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

  it('warms the API with its health endpoint', async () => {
    await warmUpApi()

    expect(apiGet).toHaveBeenCalledWith('/health', { timeout: 90000 })
  })

  it('accepts a volunteer task through the assignment endpoint', async () => {
    const donation = await acceptVolunteerTask('donation-1')

    expect(apiPatch).toHaveBeenCalledWith('/donations/donation-1/assign-volunteer')
    expect(donation.volunteerId).toBe('volunteer-1')
  })
})
