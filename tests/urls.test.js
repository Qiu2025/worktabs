import assert from "node:assert/strict";
import { test } from "node:test";
import "./chrome.js";

const { describeTab } = await import("../extension/urls.js");
const address = (url) => describeTab({ url }).url;

test("a check whether someone is a robot stands for the page behind it", () => {
  const page = "https://www.example.com/watch?v=1&t=2";
  const check = (host, target) => `https://${host}/sorry/index?continue=${encodeURIComponent(target)}&q=abc`;
  assert.equal(address(check("www.google.com", page)), page);
  assert.equal(address(check("google.co.uk", page)), page);
  for (const other of [check("notgoogle.com", page), check("google.com.example.com", page),
    check("www.google.com", "javascript:alert(1)"), "https://www.google.com/search?continue=x"]) {
    assert.equal(address(other), other);
  }
});

test("a name and password in an address stay here, also behind a check", () => {
  assert.equal(address("https://me:secret@example.com/a"), "https://example.com/a");
  assert.equal(address(`https://www.google.com/sorry/index?continue=${encodeURIComponent("https://me:secret@example.com/a")}`),
    "https://example.com/a");
});
