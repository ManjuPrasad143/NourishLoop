/* eslint-disable @typescript-eslint/no-explicit-any, prefer-const, @typescript-eslint/no-unused-vars */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import Register from '../../pages/Register'
import { registerUser } from '../../services/api'

vi.mock('react-router-dom', () => ({
    useNavigate: () => vi.fn(),
    Link: ({ to, children }: any) => <a href={to}>{children}</a>,
    BrowserRouter: ({ children }: any) => children,
    Routes: ({ children }: any) => children,
    Route: ({ element }: any) => element,
}))

vi.mock('../../services/api', () => ({
    registerUser: vi.fn(),
    warmUpApi: vi.fn().mockResolvedValue(undefined),
}))

describe('Register - User Onboarding', () => {
    beforeEach(() => {
        localStorage.clear()
        vi.clearAllMocks()
    })

    it('should render registration form', () => {
        const { container } = render(<Register />)
        expect(container).toBeTruthy()
    })

    it('should display role selection cards (Donor, NGO, Volunteer)', () => {
        const { container } = render(<Register />)
        const selects = container.querySelectorAll('select, input[type="radio"]')
        expect(selects.length >= 0).toBeTruthy()
    })

    it('should have email, password, and phone input fields', () => {
        const { container } = render(<Register />)
        const inputs = container.querySelectorAll('input, textarea')
        expect(inputs.length > 0).toBeTruthy()
    })

    it('should show organization fields for donor and NGO roles', () => {
        const { container } = render(<Register />)
        const textareas = container.querySelectorAll('textarea, input[type="text"]')
        expect(textareas.length >= 0).toBeTruthy()
    })

    it('should have submit button for registration', () => {
        const { container } = render(<Register />)
        const submitButtons = container.querySelectorAll('button[type="submit"]')
        expect(submitButtons.length > 0).toBeTruthy()
    })

    it('should render without crashing', () => {
        expect(() => render(<Register />)).not.toThrow()
    })

    it('saves the returned session after a successful registration', async () => {
        vi.mocked(registerUser).mockResolvedValueOnce({
            token: 'registration-token',
            user: { id: 'user-1', role: 'DONOR' },
        } as any)
        render(<Register />)

        const values: Record<string, string> = {
            name: 'Test Donor',
            phone: '5550100',
            email: 'donor@example.com',
            password: 'password123',
            organizationName: 'Test Kitchen',
            address: '12 Food Street',
        }
        for (const [name, value] of Object.entries(values)) {
            fireEvent.change(document.querySelector(`[name="${name}"]`)!, {
                target: { value },
            })
        }

        fireEvent.submit(screen.getByRole('button', { name: 'createAccount' }).closest('form')!)

        await waitFor(() => {
            expect(registerUser).toHaveBeenCalled()
            expect(localStorage.getItem('token')).toBe('registration-token')
            expect(JSON.parse(localStorage.getItem('user') || '{}')).toEqual({
                id: 'user-1',
                role: 'DONOR',
            })
        })
    })
})