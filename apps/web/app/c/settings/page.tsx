import { SettingsView } from '../../../features/settings/components/settings-view';

// Inside the /c layout: RequireAuth (verified), then CompanyGate (active member), then the shell
// with the entitlement. Managers only; the callables decide every save (D-067, D-068).
export default function SettingsPage() {
  return <SettingsView />;
}
