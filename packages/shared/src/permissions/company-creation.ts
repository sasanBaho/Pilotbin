/**
 * Who may create a company (D-106), from the roles of the person's ACTIVE memberships: nobody
 * yet (their first company), or at least one company where they are a manager. Someone who is
 * only ever an employee may not. Anything that isn't exactly 'manager' counts as not a manager,
 * so a malformed role never allows it. The per-user cap (maxCompaniesPerUser) is separate.
 */
export function mayCreateCompany(activeRoles: readonly unknown[]): boolean {
  return activeRoles.length === 0 || activeRoles.some((role) => role === 'manager');
}
