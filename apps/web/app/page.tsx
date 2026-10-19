import { SHARED_CONTRACT_VERSION } from '@pilotbin/shared';

export default function HomePage() {
  return (
    <main>
      <h1>Pilotbin</h1>
      <p>Shared contract {SHARED_CONTRACT_VERSION}</p>
    </main>
  );
}
