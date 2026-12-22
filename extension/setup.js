import { isCode } from "./crypto.js";
import { icon } from "./icons.js";
import { generate, STRONG, strength } from "./passphrase.js";
import { ask, errorText, label, matchVersions, prepare, t } from "./ui.js";

const $ = (id) => document.getElementById(id);
const SYSTEMS = { win: "Windows", mac: "Mac", linux: "Linux", cros: "ChromeOS" };

function showProblem(text) {
  $("problem").hidden = !text;
  $("problem").textContent = text || "";
}

function setBusy(busy) {
  $("connect").disabled = busy;
  $("connect").classList.toggle("busy", busy);
  $("connect").replaceChildren(...(busy ? [icon("sync")] : []), t("connect"));
}

function askTwice(sure) {
  $("disconnect").classList.toggle("bad", sure);
  $("disconnect").querySelector("span").textContent = t(sure ? "disconnectSure" : "disconnect");
}

async function render() {
  const { account, state } = await chrome.storage.local.get(["account", "state"]);
  // A token that stopped working, or a deleted gist, is mended by connecting again.
  const broken = account && ["token", "missing", "passphrase"].includes(state?.error);
  $("connected").hidden = !account || broken;
  $("disconnect").hidden = !account;
  $("form").hidden = Boolean(account) && !broken;
  showProblem(broken && errorText(state.error));
  if (account) $("rename").value = account.name;
  $("name").value ||= account?.name || SYSTEMS[(await chrome.runtime.getPlatformInfo()).os] || "";
  askTwice(false);
  showInvite(false);
}

function showInvite(copied) {
  $("invite").replaceChildren(icon(copied ? "check" : "copy"), t(copied ? "copied" : "invite"));
}

await matchVersions();
prepare();
setBusy(false);
$("passphrase").setCustomValidity(t("tooWeak"));

$("passphrase").oninput = () => {
  const value = strength($("passphrase").value);
  $("length").value = value;
  $("passphrase").setCustomValidity(value < STRONG ? t("tooWeak") : "");
};
// A code brings the token along, and the passphrase exists already.
$("token").oninput = () => {
  const joining = isCode($("token").value.trim());
  $("form").classList.toggle("joining", joining);
  // A new one is typed only once, so let a slip be seen.
  reveal(Boolean($("token").value) && !joining);
};
function reveal(visible) {
  $("passphrase").type = visible ? "text" : "password";
  $("show").setAttribute("aria-pressed", visible);
  label($("show"), t(visible ? "hide" : "show"));
}
$("show").onclick = () => reveal($("passphrase").type === "password");
$("generate").onclick = () => {
  $("passphrase").value = generate();
  $("passphrase").oninput();
  reveal(true);
  $("passphrase").select();
};

$("form").onsubmit = async (event) => {
  event.preventDefault();
  showProblem("");
  setBusy(true);
  try {
    await ask("connect", {
      token: $("token").value.trim(),
      passphrase: $("passphrase").value,
      name: $("name").value.trim(),
    });
    $("form").reset();
    $("passphrase").oninput();
    $("token").oninput();
    reveal(false);
    await render();
  } catch (error) {
    showProblem(error.message);
  }
  setBusy(false);
};

$("rename").onchange = async () => {
  const name = $("rename").value.trim();
  if (name) await ask("rename", { name });
  await render();
};

$("invite").onclick = async () => {
  try {
    await navigator.clipboard.writeText(await ask("invite"));
    showInvite(true);
  } catch (error) {
    showProblem(error.message);
  }
};

$("disconnect").onclick = async (event) => {
  if (event.detail > 1) return; // a double-click is one press
  if (!$("disconnect").classList.contains("bad")) return askTwice(true);
  const left = await ask("disconnect");
  await render();
  if (left) showProblem(t("leftBehind"));
};

await render();
