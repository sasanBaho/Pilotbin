import './globals.css';

import type { Metadata } from 'next';
import type { ReactNode } from 'react';

import { AnalyticsConsent } from '../features/analytics/components/analytics-consent';
import { AuthProvider } from '../features/auth/auth-provider';

export const metadata: Metadata = {
  title: 'Pilotbin',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="bg-bg font-sans text-fg antialiased">
        <AuthProvider>
          {children}
          <AnalyticsConsent />
        </AuthProvider>
      </body>
    </html>
  );
}
