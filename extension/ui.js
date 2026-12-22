export const t = (key, ...values) => chrome.i18n.getMessage(key, values.map(String));

export function translate(root = document) {
  document.documentElement.lang = chrome.i18n.getUILanguage();
  for (const element of root.querySelectorAll("[data-t]")) {
    element.textContent = t(element.dataset.t);
  }
}

// Asks the background to do something. Throws an error whose message can be
// shown as it is.
export async function ask(type, values = {}) {
  const { error } = await chrome.runtime.sendMessage({ type, ...values });
  if (error) throw new Error(errorText(error));
}

export const errorText = (code) => t(`error_${code}`) || t("error_internal");

export function ago(time) {
  const seconds = Math.round((time - Date.now()) / 1000);
  if (seconds > -60) return t("justNow");
  const format = new Intl.RelativeTimeFormat(chrome.i18n.getUILanguage());
  if (seconds > -3600) return format.format(Math.round(seconds / 60), "minute");
  if (seconds > -86400) return format.format(Math.round(seconds / 3600), "hour");
  return format.format(Math.round(seconds / 86400), "day");
}
