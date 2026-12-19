// Pausing and resuming team members (store staff, business buyers/approvers), and telling people when they lose a
// place on a team. A paused member keeps their account and their role, but can't open the team until resumed
// (http/middleware.js leaves paused teams out of their memberships). The owner can't be paused.
import { DomainError } from '../../../../packages/shared/src/index.js';
import { audit, notify } from '../lib/audit.js';
import { assertMayManage } from './org-limits.js';

const where = (kind, teamId, userId) => (kind === 'store' ? { storeId_userId: { storeId: teamId, userId } } : { organizationId_userId: { organizationId: teamId, userId } });
const table = (tx, kind) => (kind === 'store' ? tx.sellerMember : tx.organizationMember);
const entity = (kind) => (kind === 'store' ? 'store' : 'organization');

/** Business: an Admin leaves other Admins alone. Store: a co-owner leaves other co-owners alone. */
function assertMayActOn(kind, actorRole, member) {
  if (kind === 'business') assertMayManage(actorRole, member.role);
  else if (member.coOwner && actorRole !== 'OWNER') throw new DomainError('Only the owner can change a co-owner', 403);
}

/** Pauses (`paused: true`) or resumes a member. Their open sessions stop working in the team at once; they are told. */
export async function setPaused(tx, { kind, teamId, teamName, userId, actor, actorRole = 'OWNER', paused }) {
  if (userId === actor.id) throw new DomainError('You can’t pause yourself', 409);
  const member = await table(tx, kind).findUnique({ where: where(kind, teamId, userId) });
  if (!member || member.role === 'OWNER') throw new DomainError('Team member not found', 404);
  assertMayActOn(kind, actorRole, member);
  if (Boolean(member.pausedAt) === paused) return member;
  const updated = await table(tx, kind).update({ where: where(kind, teamId, userId), data: paused ? { pausedAt: new Date(), pausedBy: actor.id } : { pausedAt: null, pausedBy: null } });
  if (paused) await leaveActiveTeam(tx, { kind, teamId, userId });
  await audit(tx, { actorId: actor.id, action: `${kind === 'store' ? 'seller.staff' : 'organization.member'}-${paused ? 'paused' : 'resumed'}`, entityType: entity(kind), entityId: teamId, metadata: { userId } });
  await notify(tx, userId, paused
    ? { title: 'Your team access is paused', body: `${actor.name} paused your access to ${teamName}. Your account is unaffected; ask them if you need access again.`, link: '/account' }
    : { title: 'Your team access is back', body: `${actor.name} gave you access to ${teamName} again.`, link: kind === 'store' ? '/seller' : '/business' });
  return updated;
}

/**
 * Ends the invitations a person sent and nobody has answered yet, when they can no longer manage the team. Otherwise
 * someone on the way out could invite a second address of their own and come back.
 */
export async function withdrawInvitationsBy(tx, { kind, teamId, userId, actorId }) {
  const team = kind === 'store' ? { storeId: teamId } : { organizationId: teamId };
  const open = await tx.teamInvitation.findMany({ where: { ...team, invitedBy: userId, status: 'PENDING' }, select: { id: true } });
  for (const { id } of open) {
    const { count } = await tx.teamInvitation.updateMany({ where: { id, status: 'PENDING' }, data: { status: 'REVOKED', respondedAt: new Date(), tokenHash: null } });
    if (count) await audit(tx, { actorId, action: `${kind}.invitation-revoked`, entityType: entity(kind), entityId: teamId, metadata: { invitationId: id }, ...team });
  }
}

/** Removes a member (never the owner). Their sessions stop working in the team at once; they are told. */
export async function remove(tx, { kind, teamId, teamName, userId, actor, actorRole = 'OWNER' }) {
  if (userId === actor.id) throw new DomainError('You can’t remove yourself. The owner stays with the team.', 409);
  const member = await table(tx, kind).findUnique({ where: where(kind, teamId, userId) });
  if (member && member.role !== 'OWNER') assertMayActOn(kind, actorRole, member);
  const { count } = await table(tx, kind).deleteMany({ where: { ...(kind === 'store' ? { storeId: teamId } : { organizationId: teamId }), userId, role: { not: 'OWNER' } } });
  if (!count) throw new DomainError('Team member not found', 404);
  await withdrawInvitationsBy(tx, { kind, teamId, userId, actorId: actor.id });
  await leaveActiveTeam(tx, { kind, teamId, userId });
  await audit(tx, { actorId: actor.id, action: kind === 'store' ? 'seller.staff-removed' : 'organization.member-removed', entityType: entity(kind), entityId: teamId, metadata: { userId } });
  await notify(tx, userId, { title: 'You were removed from a team', body: `${actor.name} removed you from ${teamName}. Your own IBazzzar account stays as it is.`, link: '/account' });
}

/** Sessions that were working in the team switch away from it. */
async function leaveActiveTeam(tx, { kind, teamId, userId }) {
  await tx.session.updateMany({ where: { userId, ...(kind === 'store' ? { activeStoreId: teamId } : { activeOrganizationId: teamId }) }, data: kind === 'store' ? { activeStoreId: null } : { activeOrganizationId: null } });
}
