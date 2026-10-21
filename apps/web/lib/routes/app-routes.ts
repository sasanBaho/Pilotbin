/** Non-company routes. Trailing slashes match the static export layout (D-042). */
export const ROUTES = {
  home: '/',
  login: '/login/',
  signup: '/signup/',
  checkEmail: '/check-email/',
  resetPassword: '/reset-password/',
  onboarding: '/onboarding/',
  companies: '/companies/',
  /** Invite links land here; the token is in the fragment, never the path or query (D-067). */
  invite: '/invite/',
} as const;
