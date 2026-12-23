import { findJoinKey } from "./approval.js";
import { icon } from "./icons.js";
import { addedBox, addedComputer, requestBoxes, spaced } from "./pairing.js";
import { ask, draw as put, errorText, isArmed, label, matchVersions, prepare, pressTwice, t } from "./ui.js";

const $ = (id) => document.getElementById(id);
let usingPassphrase = false; // the user chose to enter the passphrase instead of waiting for approval
let problem = null; // the error from the last action
let joins = false; // this computer is being connected to others while this page is open

function setBusy(busy) {
  $("connect").disabled = busy;
  $("connect").classList.toggle("busy", busy);
  $("connect").replaceChildren(...(busy ? [icon("sync")] : []), t("connect"));
}

function askTwice(button, text, textSure, act) {
  const show = () => {
    button.classList.toggle("armed", isArmed(button));
    button.querySelector("span").textContent = isArmed(button) ? textSure : text;
  };
  show();
  button.onclick = (event) => pressTwice(event, button, show, async () => {
    button.disabled = true;
    button.classList.add("busy");
    const worked = await attempt(act);
    button.classList.remove("busy");
    button.disabled = false;
    return worked;
  });
}

// Returns whether it succeeded, and updates the page.
async function attempt(act) {
  problem = null;
  await act().catch((error) => { problem = error.message; });
  const worked = !problem;
  await render();
  return worked;
}

const act = (type, values) => attempt(() => ask(type, values));

async function draw() {
  const { account, joining, declinedBy, state } =
    await chrome.storage.local.get(["account", "joining", "declinedBy", "state"]);
  const { index, joinKey } = await chrome.storage.sync.get(["index", "joinKey"]);
  // The other computers use a key that this one doesn't have.
  const broken = Boolean(account) && state?.error === "passphrase";
  const connected = Boolean(account) && !broken;
  // Without the join key, there is no way to ask for approval.
  const canWait = Boolean(index) && Boolean(await findJoinKey(joinKey));
  if (!index || connected) usingPassphrase = false;
  const secret = Boolean(index) && (usingPassphrase || !canWait || Boolean($("passphrase").value));
  const waiting = Boolean(joining) && !connected && !secret;

  // Show the success message once. After that, the page explains how to add another
  // computer.
  if (waiting) joins = true;
  if (!index) joins = false; // this is now the first computer
  const requests = connected ? requestBoxes(state, act, render) : [];
  const added = connected && !joins ? addedComputer(state) : null;
  const success = connected && !requests.length && (joins || added?.done);
  put("joinRequests", (state?.joinRequests || []).map(({ id }) => id),
    added && !added.done ? [...requests, addedBox(added)] : requests);
  $("joinRequests").hidden = !$("joinRequests").childElementCount;
  $("success").hidden = !success;
  $("connected").hidden = !connected || success || Boolean(requests.length || added);
  $("title").textContent = success ? added ? t("addedDone", added.name) : t("successTitle")
    : connected ? t("addTitle") : waiting ? t("waitingTitle") : t(index ? "connectTitle" : "setupTitle");
  $("alreadySetUp").hidden = Boolean(Object.keys(state?.others || {}).length);
  $("pin").hidden = (await chrome.action.getUserSettings()).isOnToolbar;
  $("waiting").hidden = !waiting;
  $("form").hidden = connected || waiting;
  $("secret").hidden = $("reset").hidden = !secret;
  $("passphrase").required = secret;
  // A computer that was connected before sends its request again automatically, so
  // there is nothing to cancel.
  $("cancel").hidden = connected || !(waiting ? !account : usingPassphrase);
  if (joining) $("code").textContent = spaced(joining.code);
  $("name").value ||= joining?.name || account?.name || "";

  const text = problem || (!connected && !waiting && (index && declinedBy === index ? t("declined")
    : broken && errorText(state.error)));
  $("problem").hidden = !text;
  $("problem").textContent = text || "";
}

let drawing = Promise.resolve();
const render = () => (drawing = drawing.then(draw, draw));

function reveal(visible) {
  $("passphrase").type = visible ? "text" : "password";
  $("show").setAttribute("aria-pressed", visible);
  label($("show"), t(visible ? "hide" : "show"));
}

await matchVersions();
prepare();
$("name").placeholder = t("nameHint");
setBusy(false);

$("show").onclick = () => reveal($("passphrase").type === "password");

$("form").onsubmit = async (event) => {
  event.preventDefault();
  const name = $("name").value = $("name").value.trim();
  if (!$("form").reportValidity()) return;
  const passphrase = $("secret").hidden ? null : $("passphrase").value;
  setBusy(true);
  const worked = await attempt(async () => {
    await (passphrase ? ask("connect", { name, passphrase }) : ask("requestToJoin", { name }));
    if (passphrase) joins = true;
    $("passphrase").value = "";
  });
  if (worked) reveal(false);
  setBusy(false);
};

$("usePassphrase").onclick = async () => {
  usingPassphrase = true;
  await render();
  $("passphrase").focus();
};
$("cancel").onclick = () => {
  $("passphrase").value = "";
  const back = usingPassphrase;
  usingPassphrase = false;
  return attempt(async () => { if (!back) await ask("cancelJoining"); });
};
$("done").onclick = () => window.close();
$("syncSettings").onclick = () => chrome.tabs.create({ url: "chrome://settings/syncSetup" });
askTwice($("reset"), t("reset"), t("resetConfirm"), async () => {
  await ask("reset");
  $("passphrase").value = "";
});

chrome.storage.onChanged.addListener(render);
await render();
if (!$("form").hidden) $("name").focus();
