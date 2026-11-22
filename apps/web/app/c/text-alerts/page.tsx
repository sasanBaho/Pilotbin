import { TextAlertsView } from '../../../features/notifications/components/text-alerts-view';

// Inside the /c layout: RequireAuth (verified), then CompanyGate (active member), then the shell.
// Every member: a person's own low-stock texts (D-202); an employee adds a number only while the
// company has chosen them (the server checks).
export default function TextAlertsPage() {
  return <TextAlertsView />;
}
