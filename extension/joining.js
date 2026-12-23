// Connects this computer to the user's other computers, and collects the requests of
// new ones. The messages they exchange are described in approval.js.
import * as cloud from "./cloud.js";
import { checkProof, deriveKey, newPair } from "./crypto.js";
import { codeOf, findJoinKey, makeJoinKey, makeRequest, openJoinKey, readReply, readRequest } from "./approval.js";
import { SyncError } from "./errors.js";
import { isRemoved } from "./notices.js";
import { oneAtATime } from "./queue.js";
import { freshState, inTurn } from "./state.js";

const REQUEST_EXPIRY_MS = 24 * 60 * 60 * 1000; // join requests expire after this
const MAX_REQUESTS = 5;

function parseIndex(index) {
  try {
    return Object(JSON.parse(index));
  } catch {
    return {};
  }
}

// Returns the key, or null if the passphrase is wrong.
export async function unlock(index, passphrase) {
  const { salt, proof } = parseIndex(index);
  try {
    const key = await deriveKey(passphrase, salt);
    return (await checkProof(key, proof)) ? key : null;
  } catch {
    throw new SyncError("unreadable");
  }
}

// Creates the join key if needed and collects pending join requests. See approval.js.
export async function updateRequests(state, { key }, { joinKey: text, messages }) {
  let joinKey = await openJoinKey(key, text);
  if (!joinKey) {
    const made = await makeJoinKey(key);
    await cloud.writeJoinKey(made);
    joinKey = await openJoinKey(key, made);
  }
  // Measure their age from when they were first seen here, because the other
  // computer's clock may be wrong.
  const now = Date.now();
  state.firstSeen = Object.fromEntries(Object.keys(messages)
    .map((name) => [name, Math.min(state.firstSeen[name] ?? now, now)]));
  const old = Object.keys(messages).filter((name) => now - state.firstSeen[name] > REQUEST_EXPIRY_MS);
  if (old.length) await cloud.removeMessages(old);
  for (const name of old) delete state.firstSeen[name];

  const joinRequests = [];
  const names = Object.keys(state.firstSeen).sort((a, b) => state.firstSeen[b] - state.firstSeen[a]);
  for (const name of names) {
    const id = name.slice("request-".length);
    if (!name.startsWith("request-") || messages[`reply-${id}`] !== undefined) continue;
    if (joinRequests.length === MAX_REQUESTS) break;
    const request = await readRequest(joinKey, id, messages[name]);
    if (!request) continue;
    const known = state.joinRequests.find((one) => one.id === id && one.pub === request.pub && one.joinKey === joinKey.pub);
    joinRequests.push(known || { ...request, id, code: await codeOf(joinKey.pub, request.pub), joinKey: joinKey.pub });
  }
  state.joinRequests = joinRequests;
}

// Tasks in here may wait for `inTurn`, but tasks in `inTurn` must never wait for this.
export const whileJoining = oneAtATime();

const writeRequest = async (joining) => cloud.writeMessage(`request-${joining.id}`, await makeRequest(joining));

export async function sendJoinRequest(name, joinKey) {
  const pair = await newPair();
  const code = await codeOf(joinKey, pair.pub);
  const joining = { id: crypto.randomUUID(), name, code, at: Date.now(), joinKey, ...pair };
  await chrome.storage.local.remove("declinedBy");
  await chrome.storage.local.set({ joining });
  await writeRequest(joining);
}

export async function cancelJoining() {
  const { joining } = await chrome.storage.local.get("joining");
  if (!joining) return;
  await chrome.storage.local.remove("joining");
  await cloud.removeMessages([`request-${joining.id}`, `reply-${joining.id}`]);
}

// Continues joining from wherever it stopped, since approval may take days. If two
// computers are set up before they see each other's data, they end up with different
// keys and only one key survives. The other computer then sends a join request
// automatically. Returns whether this computer was approved.
export const continueJoining = () => whileJoining(async () => {
  const { account, joining, declinedBy } = await chrome.storage.local.get(["account", "joining", "declinedBy"]);
  if (!account && !joining) return false;
  const { index, joinKey: text, messages, notices } = await cloud.read();
  if (!index || account?.index === index ||
      (account && await isRemoved(account.key, account.computerId, notices[account.computerId]))) {
    await cancelJoining();
    return false;
  }
  const joinKey = await findJoinKey(text);
  if (!joining) {
    if (joinKey && declinedBy !== index) await sendJoinRequest(account.name, joinKey);
    return false;
  }
  if (!account && Math.abs(Date.now() - joining.at) > REQUEST_EXPIRY_MS) {
    await cancelJoining();
    return false;
  }
  const [request, reply] = [`request-${joining.id}`, `reply-${joining.id}`];
  if (messages[reply] !== undefined) {
    const answer = await readReply(joining, messages[reply]);
    if (!answer) {
      await cloud.removeMessages([reply]); // so that they can reply again
    } else if (!answer.key) {
      await chrome.storage.local.set({ declinedBy: index });
      await cancelJoining();
      return false;
    } else if (await checkProof(answer.key, parseIndex(index).proof)) {
      await connectWith({ ...answer, index, name: joining.name });
      return true;
    }
  }
  if (joinKey && joinKey !== joining.joinKey) {
    await cancelJoining();
    await sendJoinRequest(joining.name, joinKey);
  } else if (messages[request] === undefined) {
    await writeRequest(joining);
  }
  return false;
});

// Connects this computer to the ones that use this key.
export async function connectWith({ key, index, name, passphrase }) {
  const { account } = await chrome.storage.local.get("account");
  const { notices } = await cloud.read();
  let computerId = account?.computerId;
  if (!computerId || notices[computerId]) computerId = crypto.randomUUID();
  // Its old file may be encrypted with a different key.
  await cloud.remove(computerId);
  await inTurn(async () => {
    const { state } = await chrome.storage.local.get("state");
    await chrome.storage.local.set({
      account: { key, name, index, computerId, passphrase },
      state: {
        ...freshState(), ...state, others: {}, unreadable: [], joinRequests: [], firstSeen: {}, sent: null, error: null,
      },
    });
  });
  await chrome.storage.local.remove("declinedBy");
  await cancelJoining();
}
