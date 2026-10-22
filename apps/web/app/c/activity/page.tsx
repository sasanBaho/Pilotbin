import { ActivityView } from '../../../features/activity/components/activity-view';

// Inside the /c layout: RequireAuth (verified), then CompanyGate (active member), then the shell
// with the entitlement. Managers only; Security Rules let only active managers read the audit
// log (D-050, D-069).
export default function ActivityPage() {
  return <ActivityView />;
}
