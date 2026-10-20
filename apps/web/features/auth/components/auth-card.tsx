import type { ReactNode } from 'react';

import { PageFrame } from '../../../components/ui/page-frame';

/** Mobile-first single-column card shared by the sign-in screens. */
export function AuthCard({ title, children }: { title: string; children: ReactNode }) {
  return <PageFrame title={title}>{children}</PageFrame>;
}
