import { MembersView } from '../../../features/members/components/members-view';

// Inside the /c layout: RequireAuth (verified), then CompanyGate (active member), then the shell
// with the entitlement. What a member may do is decided by the callables (D-067, D-068).
export default function MembersPage() {
  return <MembersView />;
}
