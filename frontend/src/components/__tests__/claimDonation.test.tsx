/* eslint-disable @typescript-eslint/no-explicit-any, prefer-const, @typescript-eslint/no-unused-vars */
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import NGODashboard from '../../pages/dashboard/NGODashboard';
import { getMyDonations, claimDonation } from '../../services/api';
import { socketService } from '../../services/socket';

vi.mock('react-router-dom', () => ({
    Link: ({ to, children }: any) => <a href={to}>{children}</a>,
    useNavigate: () => vi.fn(),
    BrowserRouter: ({ children }: any) => children,
    Routes: ({ children }: any) => children,
    Route: ({ element }: any) => element,
}));

vi.mock('../../services/api', () => ({
    getMyDonations: vi.fn(),
    claimDonation: vi.fn(),
}));

vi.mock('react-leaflet', () => ({
    MapContainer: ({ children }: any) => <div data-testid="map-container">{children}</div>,
    TileLayer: () => <div />,
    Marker: () => <div />,
    Polyline: () => <div />,
    useMap: () => ({ flyTo: vi.fn(), getZoom: () => 15 }),
}));

describe('ClaimDonation UI Flows', () => {
    beforeEach(() => {
        localStorage.clear();
        localStorage.setItem(
            'user',
            JSON.stringify({ id: 'ngo-1', name: 'NGO Org', role: 'ngo', isVerified: false })
        );
        vi.clearAllMocks();
    });

    it('When user clicks "Claim Donation", item is removed and state updates to "Claimed"', async () => {
        const freshPayload = {
            id: 'don-1',
            name: 'Fresh Veggies',
            foodType: 'raw',
            status: 'AVAILABLE', // Currently available
            quantity: 10,
            unit: 'kg',
            donorName: 'Farm Fresh',
            location: { lat: 12.2958, lng: 76.6394, address: 'Unknown Location' },
            preparationTime: new Date().toISOString(),
            expiryTime: new Date(Date.now() + 86400000).toISOString(),
        };

        // First API call renders an available item
        (getMyDonations as any).mockResolvedValue([freshPayload]);

        render(<NGODashboard />);

        // Ensures component loaded
        await waitFor(() => {
            expect(screen.getByText('Fresh Veggies')).toBeInTheDocument();
        });
        expect(screen.getByText('12.29580, 76.63940')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: /directions/i })).toHaveAttribute(
            'href',
            expect.stringContaining('12.2958%2C76.6394'),
        );

        // 1. Click "viewDetails" to open the detail modal housing the claim button
        const viewDetailsButtons = screen.getAllByText('viewDetails');
        fireEvent.click(viewDetailsButtons[0]);

        // Ensure the modal actually opened up displaying claim button
        await waitFor(() => {
            expect(screen.getAllByRole('button', { name: 'claimThisFood' })).toHaveLength(2);
        });

        // Setup backend to return the item as CLAIMED next time around ensuring UI state refresh natively
        (getMyDonations as any).mockResolvedValue([
            { ...freshPayload, status: 'CLAIMED' },
        ]);
        (claimDonation as any).mockResolvedValueOnce({ success: true });

        // 2. Click "Claim Donation" button (text matched to translation mock 'claimThisFood')
        const claimButtons = screen.getAllByRole('button', { name: 'claimThisFood' });
        const claimBtn = claimButtons[claimButtons.length - 1];
        fireEvent.click(claimBtn);

        await waitFor(() => {
            expect(claimDonation).toHaveBeenCalledWith('don-1');
        });

        // 3. UI State: Verify the available button string flips from 'available' to 'claimed' after re-render bounds natively
        await waitFor(() => {
            // The status badges output are mapped out to the `CLAIMED` status array
            expect(screen.getByText('claimed')).toBeInTheDocument();
        });
    });

    it('opens Google Maps directions from the live volunteer location to the pickup coordinates', async () => {
            const claimedDonation = {
                id: 'don-live',
                name: 'Claimed meal',
                foodType: 'cooked',
                status: 'CLAIMED',
                quantity: 3,
                unit: 'kg',
                donorName: 'Community Kitchen',
                location: { lat: 12.2958, lng: 76.6394, address: 'Mysore pickup point' },
                preparationTime: new Date().toISOString(),
                expiryTime: new Date(Date.now() + 3600000).toISOString(),
                pickupAvailableFrom: new Date(Date.now() - 60000).toISOString(),
                pickupAvailableUntil: new Date(Date.now() + 1800000).toISOString(),
            };
            (getMyDonations as any).mockResolvedValue([claimedDonation]);
            (socketService.onVolunteerLocation as any).mockImplementation(
                (_donationId: string, callback: (location: { lat: number; lng: number; timestamp: string }) => void) => {
                    callback({ lat: 12.3001, lng: 76.645, timestamp: new Date().toISOString() });
                    return vi.fn();
                },
            );

            render(<NGODashboard />);
            fireEvent.click(await screen.findByRole('button', { name: /track volunteer/i }));

            expect(screen.getByText(/pickupWindow:/)).toBeInTheDocument();
            const directions = await screen.findByRole('link', { name: 'directionsFromLiveLocation' });
            const url = new URL(directions.getAttribute('href')!);
            expect(url.origin).toBe('https://www.google.com');
            expect(url.searchParams.get('origin')).toBe('12.3001,76.645');
            expect(url.searchParams.get('destination')).toBe('12.2958,76.6394');
            expect(url.searchParams.get('travelmode')).toBe('driving');
    });
});
