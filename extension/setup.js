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

// Turns red at the first press and acts at the second.
function askTwice(button, text, textSure, act) {
  const show = (sure) => {
    button.classList.toggle("bad", sure);
    button.querySelector("span").textContent = sure ? textSure : text;
  };
  show(false);
  button.onclick = async (event) => {
    if (event.detail > 1) return; // a double-click is one press
    if (!button.classList.contains("bad")) return show(true);
    show(false);
    button.disabled = true;
    button.classList.add("busy");
    await act().catch((error) => showProblem(error.message));
    button.classList.remove("busy");
    button.disabled = false;
  };
}

async function render() {
  const { account, state } = await chrome.storage.local.get(["account", "state"]);
  // Other computers were set up anew with another passphrase.
  const broken = account && state?.error === "passphrase";
  $("connected").hidden = !account || broken;
  $("disconnect").hidden = !account;
  $("form").hidden = Boolean(account) && !broken;
  showProblem(broken && errorText(state.error));
  if (account) $("rename").value = account.name;
  $("name").value ||= account?.name || SYSTEMS[(await chrome.runtime.getPlatformInfo()).os] || "";
  $("more").open = !Object.keys(state?.others || {}).length;
}

// Once a computer is set up, the others need the same passphrase, not a new one.
async function renderHint() {
  const { index } = await chrome.storage.sync.get("index");
  $("form").classList.toggle("joining", Boolean(index));
  $("hint").textContent = t(index ? "passphraseJoin" : "passphraseNote");
  // A new one is typed only once, so let a slip be seen.
  reveal(!index);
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
      passphrase: $("passphrase").value,
      name: $("name").value.trim(),
    });
    $("form").reset();
    $("passphrase").oninput();
    await renderHint();
    await render();
  } catch (error) {
    showProblem(error.message);
  }
  setBusy(false);
};

$("rename").onkeydown = (event) => event.key === "Enter" && $("rename").blur();
$("rename").onchange = async () => {
  const name = $("rename").value.trim();
  if (name) await ask("rename", { name });
  await render();
  const sign = $("rename").nextElementSibling;
  sign.replaceChildren(icon("check"));
  setTimeout(() => sign.replaceChildren(icon("edit")), 1_500);
};
for (const id of ["name", "rename"]) $(id).onfocus = () => $(id).select();

$("syncSettings").onclick = () => chrome.tabs.create({ url: "chrome://settings/syncSetup" });

askTwice($("disconnect"), t("disconnect"), t("disconnectSure"), async () => {
  await ask("disconnect");
  await renderHint();
  await render();
});
askTwice($("startOver"), t("startOver"), t("startOverSure"), async () => {
  await ask("startOver");
  showProblem("");
  await renderHint();
});

chrome.storage.sync.onChanged.addListener(renderHint);
chrome.storage.local.onChanged.addListener(({ state }) => {
  if (!state?.newValue) return;
  const count = (value) => Object.keys(value?.others || {}).length;
  if (count(state.newValue) !== count(state.oldValue)) $("more").open = !count(state.newValue);
  if (state.newValue.error !== state.oldValue?.error && !$("connect").disabled) render();
});
await renderHint();
await render();
