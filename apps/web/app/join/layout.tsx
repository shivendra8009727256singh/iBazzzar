import type { Metadata } from 'next';

// Join links carry a secret: never indexed, and never sent on to other sites as a referrer.
export const metadata: Metadata = { title: 'Join a team', robots: { index: false, follow: false }, referrer: 'no-referrer' };

export default function JoinLayout({ children }: { children: React.ReactNode }) {
  return children;
}
