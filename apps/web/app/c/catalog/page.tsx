import { CatalogView } from '../../../features/catalog/components/catalog-view';

// Inside the /c layout: RequireAuth (verified), then CompanyGate (active member), then the shell
// with the entitlement. Managers only; the callables decide every change (D-073).
export default function CatalogPage() {
  return <CatalogView />;
}
