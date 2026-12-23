// Shows the progress of adding a computer on one that is already connected. Used in
// the popup and on the setup page.
import { icon } from "./icons.js";
import { ask, element, t } from "./ui.js";

const ADDING_MS = 10 * 60 * 1000;
const answering = new Set(); // ids of requests that are being answered
let added = null; // kept here because `state.approved` is cleared once shown

const box = (title, ...rest) => element("section", {}, element("p", { textContent: title }), ...rest);

export const spaced = (code) => `${code.slice(0, 3)} ${code.slice(3)}`;

// The computer that was approved last, and whether it has connected yet.
export function addedComputer({ approved, others }) {
  if (approved && Math.abs(Date.now() - approved.t) < ADDING_MS) added = approved;
  if (!added) return null;
  const done = Object.keys(others).some((id) => !added.known.includes(id));
  if (done && approved) ask("dismissApproved").catch(console.warn);
  return { name: added.name, done };
}

// One box for each computer that wants to connect. `act` sends the answer.
export function requestBoxes({ joinRequests = [] }, act, render) {
  return joinRequests.map(({ id, name, code }) => {
    const button = (type, className, textContent) => element("button", {
      type: "button", className, textContent, disabled: answering.has(id),
      onclick: () => {
        answering.add(id);
        act(type, { id }).finally(() => {
          answering.delete(id);
          render();
        });
      },
    });
    return box(t("joinRequest", name),
      element("strong", { textContent: spaced(code) }),
      element("small", { textContent: t("compareCode") }),
      element("div", { className: "actions" },
        button("decline", "secondary", t("decline")), button("approve", "primary", t("approve"))));
  });
}

export const waitingBox = (code, onPassphrase) => box(t("waitingTitle"),
  element("strong", { textContent: spaced(code) }),
  element("small", { textContent: t("waitingNote") }),
  element("div", { className: "actions" }, element("button", {
    type: "button", className: "secondary", textContent: t("usePassphrase"), onclick: onPassphrase,
  })));

export const addedBox = ({ name, done }) => element("section", { className: done ? "added done" : "added busy" },
  element("p", {}, icon(done ? "check" : "sync"),
    element("span", { textContent: t(done ? "addedDone" : "adding", name) })));
