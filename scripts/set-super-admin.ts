/**
 * Makes a staff login a super admin (keeps the Masters, approves others' Masters and client-group changes), or stops it.
 * There is no screen for this on purpose: nobody can make themselves one from the portal.
 *   GOOGLE_CLOUD_QUOTA_PROJECT=infominer-dev-fdbfa npx tsx scripts/set-super-admin.ts <username, email or mobile> [--off]
 * Runs as you (gcloud auth application-default login). Takes effect on the person's next click.
 * On the droplet, inside the running portal (uses its key and secrets):
 *   cd /opt/portal/app && docker compose exec app node_modules/.bin/tsx scripts/set-super-admin.ts <username>
 */
const { loadSecretsIntoEnv, useKeyFromEnv } = await import('../server/firestore/secrets.ts');
useKeyFromEnv();
await loadSecretsIntoEnv();
await import('../server/config.ts'); // loads .env
const { db, projectId } = await import('../server/firestore/client.ts');
const { findUserByIdentifier } = await import('../server/firestore/users.ts');
const { audit } = await import('../server/firestore/audit.ts');
const { now } = await import('../server/firestore/store.ts');
const { C } = await import('../server/firestore/types.ts');

const who = process.argv[2];
const on = !process.argv.includes('--off');
if (!who || who.startsWith('--')) throw new Error('Usage: npx tsx scripts/set-super-admin.ts <username, email or mobile> [--off]');
const u = await findUserByIdentifier(who);
if (!u) throw new Error(`No single login found for ${who}. Use the username.`);
if (u.role === 'client') throw new Error(`${u.name} is a client login; only staff can be super admins.`);
// A super admin is a director with the Masters; taking it away leaves them a director.
await db.collection(C.users).doc(u.id).update({ super_admin: on, ...(on && { role: 'director', rights: null }), updated_at: now() });
await audit({ action: on ? 'user.super_admin_given' : 'user.super_admin_removed', objectType: 'user', objectId: u.id, details: { name: u.name, by: 'scripts/set-super-admin.ts' } });
console.log(`Project ${projectId}: ${u.name} (${u.username ?? u.email}, ${u.role}) is ${on ? 'now' : 'no longer'} a super admin.`);
process.exit(0);
