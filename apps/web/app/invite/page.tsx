import { InviteView } from '../../features/invite/components/invite-view';

// No RequireAuth: the invite page handles every auth state itself, so a signed-out person who
// opens a link sees what to do instead of a bare sign-in form (D-068).
export default function InvitePage() {
  return <InviteView />;
}
