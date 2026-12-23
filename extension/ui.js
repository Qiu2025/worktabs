import { icon } from "./icons.js";
import { VERSION } from "./update.js";

export const t = (key, ...values) => chrome.i18n.getMessage(key, values.map(String));

// data-t is visible text, data-label a name for what shows only a picture, and
// data-icon the picture.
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

// Draws only what changed: replacing a button that is being pressed would lose
// the click. The key stands for what a handler knows and the page does not show.
const drawn = new Map();
export function draw(id, key, nodes) {
  const now = JSON.stringify([key, nodes.map((node) => node.outerHTML ?? node)]);
  if (drawn.get(id) === now) return;
  drawn.set(id, now);
  document.getElementById(id).replaceChildren(...nodes);
}
export const redraw = (id) => drawn.delete(id); // whatever it shows

export function iconButton(name, text, onclick) {
  const button = element("button", { type: "button", className: "bare", onclick }, icon(name));
  label(button, text);
  return button;
}

// What removes something is pressed twice: the first press arms it, and anything
// but a second one disarms it. `show` draws the change, `act` returns false if
// it failed, which leaves it armed. With `quick` a double-click is two presses.
let armed = null;
export const isArmed = (id) => armed?.id === id;

function arm(next) {
  const { show } = next || armed;
  armed = next;
  show();
}

export async function pressTwice(event, id, show, act, quick = false) {
  if (event.detail > 1 && !quick) return; // a double-click is one press
  if (!isArmed(id)) return arm({ id, show });
  arm(null);
  if (await act() === false) arm({ id, show });
}

for (const type of ["click", "focusin", "keydown", "blur"]) {
  addEventListener(type, (event) => {
    if (!armed) return;
    if (type === "keydown") {
      if (event.key !== "Escape") return;
      event.preventDefault(); // it would close the popup
    } else if (type === "blur" ? event.target !== window : event.target.closest?.(".armed")) return;
    arm(null);
  }, true);
}

// Asks the background to do something. Throws an error whose message can be
// shown as it is.
export async function ask(type, values = {}) {
  const { value, error } = await chrome.runtime.sendMessage({ type, ...values });
  if (error) throw new Error(errorText(error));
  return value;
}

// Starts the extension anew if its background is of another version.
export async function matchVersions() {
  let reply;
  try {
    reply = await chrome.runtime.sendMessage({ type: "version" });
  } catch {
    return; // nothing is running that could be compared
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

// The day as a heading: "Today", "Yesterday", or its date.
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
