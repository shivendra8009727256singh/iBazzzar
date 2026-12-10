'use client';
import { useSession } from '@/components/providers';
import { Spinner } from '@/components/ui';
import { ProfilePhotoCard } from '@/components/profile-photo';
import { ChangePasswordCard, ProfileDetailsCard } from '@/components/profile-cards';
import { SignInProtection } from '@/components/two-step';

/** The signed-in staff member's own profile: photo, name and password. */
export function AdminProfile() {
  const { user } = useSession();
  if (!user) return <Spinner />;
  return (
    <div className="grid gap-5">
      <div>
        <h1 className="text-2xl">My profile</h1>
        <p className="text-sm text-muted mt-1">Your photo and name appear at the top of the console and in your account menu.</p>
      </div>
      <ProfilePhotoCard name={user.name} url={user.avatarUrl} />
      <ProfileDetailsCard user={user} marketing={false} />
      <ChangePasswordCard />
      <SignInProtection email={user.email} />
    </div>
  );
}
