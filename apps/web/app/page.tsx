import Link from 'next/link';

import { ROUTES } from '../lib/routes/app-routes';

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-sm flex-col justify-center gap-4 px-4">
      <h1 className="text-3xl font-semibold text-slate-900">Pilotbin</h1>
      <p className="text-slate-800">Inventory for small businesses, without the spreadsheet.</p>
      <Link
        className="flex min-h-11 items-center justify-center rounded-md bg-blue-700 px-4 font-medium text-white"
        href={ROUTES.signup}
      >
        Create an account
      </Link>
      <Link
        className="flex min-h-11 items-center justify-center rounded-md border border-slate-400 px-4 font-medium text-slate-900"
        href={ROUTES.login}
      >
        Sign in
      </Link>
    </main>
  );
}
