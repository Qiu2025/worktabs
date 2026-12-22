import { icon } from "./icons.js";
import { ask, errorText, label, prepare, t } from "./ui.js";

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
  const broken = account && ["token", "missing"].includes(state?.error);
  $("connected").hidden = !account || broken;
  $("form").hidden = Boolean(account) && !broken;
  showProblem(broken && errorText(state.error));
  if (account) $("rename").value = account.name;
  $("name").value ||= account?.name || SYSTEMS[(await chrome.runtime.getPlatformInfo()).os] || "";
  askTwice(false);
}

prepare();
setBusy(false);

$("passphrase").oninput = () => { $("length").value = $("passphrase").value.length; };
$("show").onclick = () => {
  const visible = $("passphrase").type === "password";
  $("passphrase").type = visible ? "text" : "password";
  $("show").setAttribute("aria-pressed", visible);
  label($("show"), t(visible ? "hide" : "show"));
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

$("disconnect").onclick = async () => {
  if (!$("disconnect").classList.contains("bad")) return askTwice(true);
  await ask("disconnect");
  await render();
};

await render();
