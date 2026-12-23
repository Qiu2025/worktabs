import { findDoor } from "./door.js";
import { icon } from "./icons.js";
import { addedBox, addedComputer, requestBoxes, spaced } from "./pairing.js";
import { ask, draw as put, errorText, isArmed, label, matchVersions, prepare, pressTwice, t } from "./ui.js";

const $ = (id) => document.getElementById(id);
let byPassphrase = false; // chosen instead of waiting to be let in
let problem = null; // of what was pressed last
let joins = false; // this computer is being added to others, seen on this page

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

// Returns whether it worked, and shows how things are now.
async function attempt(act) {
  problem = null;
  await act().catch((error) => { problem = error.message; });
  const worked = !problem;
  await render();
  return worked;
}

const act = (type, values) => attempt(() => ask(type, values));

async function draw() {
  const { account, joining, refused, state } =
    await chrome.storage.local.get(["account", "joining", "refused", "state"]);
  const { index, door } = await chrome.storage.sync.get(["index", "door"]);
  // The others have a key that this computer does not know.
  const broken = Boolean(account) && state?.error === "passphrase";
  const connected = Boolean(account) && !broken;
  // Those with an older version cannot let anyone in.
  const canWait = Boolean(index) && Boolean(await findDoor(door));
  if (!index || connected) byPassphrase = false;
  const secret = Boolean(index) && (byPassphrase || !canWait || Boolean($("passphrase").value));
  const waiting = Boolean(joining) && !connected && !secret;

  // What just happened is told once; after that the page helps to add another.
  if (waiting) joins = true;
  if (!index) joins = false; // it is the first one now
  const requests = connected ? requestBoxes(state, act, render) : [];
  const added = connected && !joins ? addedComputer(state) : null;
  const success = connected && !requests.length && (joins || added?.done);
  put("asking", (state?.asking || []).map(({ id }) => id),
    added && !added.done ? [...requests, addedBox(added)] : requests);
  $("asking").hidden = !$("asking").childElementCount;
  $("success").hidden = !success;
  $("connected").hidden = !connected || success || Boolean(requests.length || added);
  $("title").textContent = success ? added ? t("addedDone", added.name) : t("successTitle")
    : connected ? t("addTitle") : waiting ? t("waitingTitle") : t(index ? "connectTitle" : "setupTitle");
  $("apart").hidden = Boolean(Object.keys(state?.others || {}).length);
  $("pin").hidden = (await chrome.action.getUserSettings()).isOnToolbar;
  $("waiting").hidden = !waiting;
  $("form").hidden = connected || waiting;
  $("secret").hidden = $("startOver").hidden = !secret;
  $("passphrase").required = secret;
  // One that has been connected before asks again by itself.
  $("cancel").hidden = connected || !(waiting ? !account : byPassphrase);
  if (joining) $("code").textContent = spaced(joining.code);
  $("name").value ||= joining?.name || account?.name || "";

  const text = problem || (!connected && !waiting && (index && refused === index ? t("turnedAway")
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
    await (passphrase ? ask("connect", { name, passphrase }) : ask("askIn", { name }));
    if (passphrase) joins = true;
    $("passphrase").value = "";
  });
  if (worked) reveal(false);
  setBusy(false);
};

$("usePassphrase").onclick = async () => {
  byPassphrase = true;
  await render();
  $("passphrase").focus();
};
$("cancel").onclick = () => {
  $("passphrase").value = "";
  const back = byPassphrase;
  byPassphrase = false;
  return attempt(async () => { if (!back) await ask("stopAsking"); });
};
$("done").onclick = () => window.close();
$("syncSettings").onclick = () => chrome.tabs.create({ url: "chrome://settings/syncSetup" });
askTwice($("startOver"), t("startOver"), t("startOverSure"), async () => {
  await ask("startOver");
  $("passphrase").value = "";
});

chrome.storage.onChanged.addListener(render);
await render();
if (!$("form").hidden) $("name").focus();
