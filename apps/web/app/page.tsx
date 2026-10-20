import Link from 'next/link';

import { BrandMark } from '../components/ui/page-frame';
import { ROUTES } from '../lib/routes/app-routes';

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-sm flex-col justify-center gap-4 px-4">
      <BrandMark />
      <h1 className="text-3xl font-bold text-fg">Pilotbin</h1>
      <p className="text-fg">Inventory for small businesses, without the spreadsheet.</p>
      <Link
        className="flex min-h-12 items-center justify-center rounded-control bg-primary px-4 font-semibold text-on-primary hover:bg-primary-hover"
        href={ROUTES.signup}
      >
        Create an account
      </Link>
      <Link
        className="flex min-h-12 items-center justify-center rounded-control border border-border-strong bg-surface px-4 font-semibold text-fg hover:bg-surface-sunken"
        href={ROUTES.login}
      >
        Sign in
      </Link>
    </main>
  );
}
