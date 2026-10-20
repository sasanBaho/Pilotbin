/** Non-company routes. Trailing slashes match the static export layout (D-042). */
export const ROUTES = {
  home: '/',
  login: '/login/',
  signup: '/signup/',
  checkEmail: '/check-email/',
  resetPassword: '/reset-password/',
  onboarding: '/onboarding/',
  companies: '/companies/',
} as const;
