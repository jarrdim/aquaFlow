import assert from "node:assert/strict";
import test from "node:test";
import {
  mobileAppInitialPassword,
  renderMobileAppLaunchSms,
} from "./mobileAppLaunch";

test("mobile app initial password removes only leading account-number zeros", () => {
  assert.equal(mobileAppInitialPassword("Kamau", "00060"), "Kamau60");
  assert.equal(mobileAppInitialPassword("Kamau", "08765"), "Kamau8765");
  assert.equal(mobileAppInitialPassword("Kamau", "001020"), "Kamau1020");
  assert.equal(mobileAppInitialPassword("Omenta", "ACC-08407"), "Omenta8407");
  assert.equal(mobileAppInitialPassword("Gem", "ACC-00004"), "Gem4");
});

test("mobile app announcement inserts the generated login details", () => {
  const message = renderMobileAppLaunchSms("CUST-3129", "Kamau3129");
  assert.match(message, /Username: CUST-3129/);
  assert.match(message, /Password: Kamau3129/);
  assert.doesNotMatch(message, /\[Username\]|\[Password\]/);
});
