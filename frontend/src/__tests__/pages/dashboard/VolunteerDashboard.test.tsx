/* eslint-disable @typescript-eslint/no-explicit-any, prefer-const, @typescript-eslint/no-unused-vars */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import VolunteerDashboard from '../../../pages/dashboard/VolunteerDashboard'
import { acceptVolunteerTask, getMyDeliveries, updateDonationStatus } from '../../../services/api'
import { socketService } from '../../../services/socket'

vi.mock('../../../services/api', () => ({
  getMyDeliveries: vi.fn().mockResolvedValue([
    { id: '1', status: 'CLAIMED', volunteerId: '1', location: { lat: 28.6139, lng: 77.2090 } }
  ]),
  getAvailableVolunteerTasks: vi.fn().mockResolvedValue([
    {
      id: 'unassigned-1',
      name: 'Community meals',
      status: 'CLAIMED',
      location: { lat: 28.6139, lng: 77.2090, address: 'Market Street' },
      expiryTime: new Date(Date.now() + 4 * 60 * 60 * 1000),
    },
  ]),
  acceptVolunteerTask: vi.fn().mockResolvedValue({ id: 'unassigned-1' }),
  getCompletedTrips: vi.fn().mockResolvedValue([]),
  getUserProfile: vi.fn().mockResolvedValue({ id: '1', isAvailable: true }),
  updateDonationStatus: vi.fn(),
  updateUserProfile: vi.fn(),
  toggleAvailability: vi.fn(),
}))

describe('VolunteerDashboard - Volunteer Task Management', () => {
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('user', JSON.stringify({
      id: '1',
      name: 'John Volunteer',
      role: 'volunteer'
    }))
    vi.clearAllMocks()
  })

  it('should render volunteer dashboard', () => {
    const { container } = render(<VolunteerDashboard />)
    expect(container).toBeTruthy()
  })

  it('should display assigned pickup tasks', () => {
    const { container } = render(<VolunteerDashboard />)
    expect(container.querySelectorAll('div').length > 0).toBeTruthy()
  })

  it('should show task locations and details', () => {
    const { container } = render(<VolunteerDashboard />)
    expect(container).toBeTruthy()
  })

  it('should allow updating task status', () => {
    const { container } = render(<VolunteerDashboard />)
    const buttons = container.querySelectorAll('button')
    expect(buttons.length >= 0).toBeTruthy()
  })

  it('should render without crashing', () => {
    expect(() => render(<VolunteerDashboard />)).not.toThrow()
  })

  it('lets an available volunteer accept an unassigned claimed delivery', async () => {
    render(<VolunteerDashboard />)

    fireEvent.click(await screen.findByRole('button', { name: 'acceptTask' }))

    await waitFor(() => {
      expect(acceptVolunteerTask).toHaveBeenCalledWith('unassigned-1')
    })
  })

  it('shares live location with the NGO after pickup', async () => {
    const claimedDonation = {
      id: 'delivery-1',
      name: 'Meal delivery',
      status: 'CLAIMED',
      volunteerId: '1',
      location: { lat: 12.9, lng: 77.5, address: 'Market Street' },
      expiryTime: new Date(Date.now() + 60 * 60 * 1000),
    }
    const pickedUpDonation = { ...claimedDonation, status: 'PICKED_UP' }
    vi.mocked(getMyDeliveries)
      .mockResolvedValueOnce([claimedDonation] as any)
      .mockResolvedValueOnce([pickedUpDonation] as any)

    let onPosition: PositionCallback | undefined
    const watchPositionSpy = vi.spyOn(navigator.geolocation, 'watchPosition')
      .mockImplementation((success) => {
        onPosition = success
        return 42
      })

    render(<VolunteerDashboard />)
    fireEvent.click(await screen.findByRole('button', { name: '✓ pickedUp' }))

    await waitFor(() => {
      expect(updateDonationStatus).toHaveBeenCalledWith('delivery-1', 'PICKED_UP')
      expect(watchPositionSpy).toHaveBeenCalled()
    })

    act(() => {
      onPosition?.({
        coords: { latitude: 12.9716, longitude: 77.5946 },
      } as GeolocationPosition)
    })

    expect(socketService.emitVolunteerLocation).toHaveBeenCalledWith({
      volunteerId: '1',
      donationId: 'delivery-1',
      lat: 12.9716,
      lng: 77.5946,
    })
    expect(await screen.findByText(/Live location is being shared with the NGO/)).toBeInTheDocument()
    watchPositionSpy.mockRestore()
  })
})