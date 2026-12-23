// Notices that tell a computer it was removed, so that it disconnects itself.
import * as cloud from "./cloud.js";
import { decrypt, encrypt } from "./crypto.js";

const MAX_NOTICES = 20; // removal notices for computers that haven't read theirs yet

const noticeName = (id) => `removed-${id}`;

// Anyone with access to the storage could write a removal notice, so it only counts
// if it was encrypted with the key.
export const isRemoved = async (key, id, text) => text !== undefined &&
  Boolean(await decrypt(key, noticeName(id), text).catch(() => false));

// A computer that never comes back never clears its removal notice, so limit how
// many are kept. Drop notices from an earlier passphrase first, then the oldest.
async function pruneNotices(key, id) {
  const { notices } = await cloud.read();
  delete notices[id];
  const removed = await Promise.all(Object.entries(notices).map(async ([other, text]) =>
    [other, Number((await decrypt(key, noticeName(other), text).catch(() => null))?.removed) || 0]));
  await cloud.removeNotices(removed.sort(([, a], [, b]) => b - a).slice(MAX_NOTICES - 1).map(([other]) => other));
}

// The removed computer disconnects itself when it reads this.
export async function notify(key, id) {
  await pruneNotices(key, id);
  await cloud.writeNotice(id, await encrypt(key, noticeName(id), { removed: Date.now() }));
}
