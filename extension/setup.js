import { ask, errorText, t, translate } from "./ui.js";

const $ = (id) => document.getElementById(id);
const SYSTEMS = { win: "Windows", mac: "Mac", linux: "Linux", cros: "ChromeOS" };

async function render() {
  const { account, state } = await chrome.storage.local.get(["account", "state"]);
  // A token that stopped working, or a deleted gist, is mended by connecting again.
  const broken = account && ["token", "missing"].includes(state?.error);
  $("connected").hidden = !account || broken;
  $("form").hidden = Boolean(account) && !broken;
  $("problem").hidden = !broken;
  if (broken) $("problem").textContent = errorText(state.error);
  if (account) $("connectedAs").textContent = t("connectedAs", account.name);
  if (!$("name").value) {
    $("name").value = account?.name || SYSTEMS[(await chrome.runtime.getPlatformInfo()).os] || "";
  }
  $("disconnect").textContent = t("disconnect");
  $("disconnectNote").hidden = true;
}

translate();
$("show").onchange = () => { $("passphrase").type = $("show").checked ? "text" : "password"; };

$("form").onsubmit = async (event) => {
  event.preventDefault();
  $("error").textContent = "";
  $("connect").disabled = true;
  $("connect").textContent = t("connecting");
  try {
    await ask("connect", {
      token: $("token").value.trim(),
      passphrase: $("passphrase").value,
      name: $("name").value.trim(),
    });
    $("form").reset();
  } catch (error) {
    $("error").textContent = error.message;
  }
  $("connect").disabled = false;
  $("connect").textContent = t("connect");
  await render();
};

$("disconnect").onclick = async () => {
  if ($("disconnectNote").hidden) {
    $("disconnectNote").hidden = false;
    $("disconnect").textContent = t("disconnectSure");
    return;
  }
  await ask("disconnect");
  await render();
};

await render();
