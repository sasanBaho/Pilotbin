import './globals.css';

import type { Metadata } from 'next';
import type { ReactNode } from 'react';

import { AuthProvider } from '../features/auth/auth-provider';

export const metadata: Metadata = {
  title: 'Pilotbin',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-white text-slate-900 antialiased">
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}
