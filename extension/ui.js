import { icon } from "./icons.js";
import { VERSION } from "./update.js";

export const t = (key, ...values) => chrome.i18n.getMessage(key, values.map(String));

// `data-t` sets the visible text, `data-label` the accessible name of elements
// without text, and `data-icon` the icon.
export function prepare() {
  document.documentElement.lang = t("language");
  for (const node of document.querySelectorAll("[data-t]")) node.textContent = t(node.dataset.t);
  for (const node of document.querySelectorAll("[data-label]")) label(node, t(node.dataset.label));
  for (const node of document.querySelectorAll("[data-icon]")) node.prepend(icon(node.dataset.icon));
}

export function label(node, text) {
  node.title = text;
  if (node.localName === "input") node.placeholder = text;
  node.setAttribute("aria-label", text);
}

export function element(tag, properties = {}, ...children) {
  const node = Object.assign(document.createElement(tag), properties);
  node.append(...children);
  return node;
}

// Only redraws what changed, because replacing a button while it is being pressed
// would lose the click. The key covers data that handlers use but the page doesn't
// show.
const drawn = new Map();
export function draw(id, key, nodes) {
  const now = JSON.stringify([key, nodes.map((node) => node.outerHTML ?? node)]);
  if (drawn.get(id) === now) return;
  drawn.set(id, now);
  document.getElementById(id).replaceChildren(...nodes);
}
export const redraw = (id) => drawn.delete(id); // forces the next draw

export function iconButton(name, text, onclick) {
  const button = element("button", { type: "button", className: "bare", onclick }, icon(name));
  label(button, text);
  return button;
}

// Destructive actions need a second click. The first click arms the button, and
// anything other than a second click disarms it. `show` redraws the button. If `act`
// returns false, it failed and the button stays armed. With `quick`, a double-click
// counts as two clicks.
let armed = null;
export const isArmed = (id) => armed?.id === id;

function arm(next) {
  const { show } = next || armed;
  armed = next;
  show();
}

export async function pressTwice(event, id, show, act, quick = false) {
  if (event.detail > 1 && !quick) return; // a double-click counts as one click
  if (!isArmed(id)) return arm({ id, show });
  arm(null);
  if (await act() === false) arm({ id, show });
}

for (const type of ["click", "focusin", "keydown", "blur"]) {
  addEventListener(type, (event) => {
    if (!armed) return;
    if (type === "keydown") {
      if (event.key !== "Escape") return;
      event.preventDefault(); // would close the popup
    } else if (type === "blur" ? event.target !== window : event.target.closest?.(".armed")) return;
    arm(null);
  }, true);
}

// Sends a request to the background. If it fails, throws an error with a message
// that can be shown to the user.
export async function ask(type, values = {}) {
  const { value, error } = await chrome.runtime.sendMessage({ type, ...values });
  if (error) throw new Error(errorText(error));
  return value;
}

// Reloads the extension if its background is running a different version.
export async function matchVersions() {
  let reply;
  try {
    reply = await chrome.runtime.sendMessage({ type: "version" });
  } catch {
    return; // the background isn't running, so there is nothing to compare
  }
  if (reply?.value !== VERSION) chrome.runtime.reload();
}

export const errorText = (code) => t(`error_${code}`) || t("error_internal");

export function sizeOf(bytes) {
  const step = [["gigabyte", 1e9], ["megabyte", 1e6], ["kilobyte", 0]].find(([, least]) => bytes >= least);
  return new Intl.NumberFormat(t("language"), {
    style: "unit", unit: step[0], unitDisplay: "short", maximumSignificantDigits: 3,
  }).format(step[1] ? bytes / step[1] : Math.ceil(bytes / 1e3));
}

// The day as a heading: "Today", "Yesterday" or the date.
export function dayOf(time) {
  const midnight = (value) => new Date(value).setHours(0, 0, 0, 0);
  const days = Math.min(0, Math.round((midnight(time) - midnight(Date.now())) / 86_400_000));
  const text = days > -2
    ? new Intl.RelativeTimeFormat(t("language"), { numeric: "auto" }).format(days, "day")
    : new Intl.DateTimeFormat(t("language"), { weekday: "long", day: "numeric", month: "long" }).format(time);
  return text[0].toUpperCase() + text.slice(1);
}

export function ago(time) {
  const seconds = Math.round((time - Date.now()) / 1000);
  if (seconds > -60) return t("justNow");
  const format = new Intl.RelativeTimeFormat(t("language"), { style: "narrow" });
  if (seconds > -3600) return format.format(Math.round(seconds / 60), "minute");
  if (seconds > -86400) return format.format(Math.round(seconds / 3600), "hour");
  return format.format(Math.round(seconds / 86400), "day");
}
