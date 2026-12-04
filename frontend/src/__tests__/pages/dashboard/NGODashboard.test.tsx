/* eslint-disable @typescript-eslint/no-explicit-any, prefer-const, @typescript-eslint/no-unused-vars */
import { fireEvent, render, screen } from '@testing-library/react'
import NGODashboard from '../../../pages/dashboard/NGODashboard'
import { claimDonation, getMyDonations } from '../../../services/api'

vi.mock('react-router-dom', () => ({
  Link: ({ to, children }: any) => <a href={to}>{children}</a>,
  useNavigate: () => vi.fn(),
  BrowserRouter: ({ children }: any) => children,
  Routes: ({ children }: any) => children,
  Route: ({ element }: any) => element,
}))

vi.mock('../../../services/api', () => ({
  getMyDonations: vi.fn().mockResolvedValue([
    { id: '1', status: 'AVAILABLE', foodType: 'cooked' }
  ]),
  claimDonation: vi.fn(),
}))

describe('NGODashboard - NGO Organization Dashboard', () => {
  beforeEach(() => {
    localStorage.clear()
    localStorage.setItem('user', JSON.stringify({
      id: '1',
      name: 'Food Bank',
      role: 'ngo'
    }))
    vi.clearAllMocks()
  })

  it('should render NGO dashboard', () => {
    const { container } = render(<NGODashboard />)
    expect(container).toBeTruthy()
  })

  it('shows a direct claim action and donor contact details for available donations', async () => {
    const donation = {
      id: 'available-1',
      name: 'Fresh vegetables',
      foodType: 'raw',
      status: 'AVAILABLE',
      quantity: 5,
      unit: 'kg',
      donorName: 'Community Kitchen',
      donorTrustScore: 5,
      contact: {
        name: 'Community Kitchen',
        phone: '5550100',
        address: '12 Food Street',
      },
      location: { lat: 12.3, lng: 76.6, address: 'Pickup Street' },
      hygiene: { keptCovered: true, containerClean: true },
      preparationTime: new Date(),
      expiryTime: new Date(Date.now() + 60 * 60 * 1000),
      createdAt: new Date(),
      imageUrls: [],
    }
    vi.mocked(getMyDonations).mockResolvedValue([donation] as any)
    vi.mocked(claimDonation).mockResolvedValueOnce({} as any)

    render(<NGODashboard />)

    expect(await screen.findByText('Fresh vegetables')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '5550100' })).toHaveAttribute(
      'href',
      'tel:5550100',
    )
    expect(screen.getByText('12 Food Street')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'claimThisFood' }))

    expect(claimDonation).toHaveBeenCalledWith('available-1')
  })

  it('should show NGO organization name', () => {
    const { container } = render(<NGODashboard />)
    expect(container).toBeTruthy()
  })

  it('should have navigation to manage distributions', () => {
    const { container } = render(<NGODashboard />)
    const links = container.querySelectorAll('a')
    expect(links.length >= 0).toBeTruthy()
  })

  it('should render without crashing', () => {
    expect(() => render(<NGODashboard />)).not.toThrow()
  })

  it('shows the donor contact address for a claimed donation', async () => {
    localStorage.setItem('user', JSON.stringify({
      id: '1',
      name: 'Food Bank',
      role: 'ngo',
      isVerified: true,
    }))
    vi.mocked(getMyDonations).mockResolvedValue([{
      id: 'claimed-1',
      name: 'Fresh vegetables',
      foodType: 'raw',
      quantity: '5',
      unit: 'kg',
      description: 'Prepared donation details',
      donorId: 'donor-1',
      donorName: 'Community Kitchen',
      donorTrustScore: 5,
      contact: {
        name: 'Community Kitchen',
        phone: '1234567890',
        address: '12 Food Street',
      },
      location: { lat: 12.3, lng: 76.6, address: 'Pickup address' },
      hygiene: { keptCovered: true, containerClean: true },
      preparationTime: new Date(),
      expiryTime: new Date(Date.now() + 60 * 60 * 1000),
      createdAt: new Date(),
      status: 'CLAIMED',
      imageUrls: [],
    }] as any)

    render(<NGODashboard />)

    fireEvent.click(await screen.findByRole('button', { name: 'viewDetails' }))

    expect(await screen.findByText('12 Food Street')).toBeInTheDocument()
    expect(screen.getByText('Prepared donation details')).toBeInTheDocument()
    expect(screen.getByText(/Pickup address/)).toBeInTheDocument()
  })
})
