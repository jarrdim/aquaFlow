export const MOBILE_APP_LAUNCH_NOTIFICATION_TYPE = "MOBILE_APP_LAUNCH";
export const MOBILE_APP_PLAY_STORE_URL = "https://play.google.com/store/apps/details?id=com.samdamte.app";

export const MOBILE_APP_LAUNCH_SMS_TEMPLATE = `SAMDAMTE WATER SERVICES
OFFICIAL ANNOUNCEMENT – NEW MOBILE APP

Dear Valued Customer,

We are pleased to announce the launch of the Samdamte Mobile App! You can now conveniently view your water bills, check your account balance, make payments and submit complaints directly from your smartphone.

DOWNLOAD THE APP FROM GOOGLE PLAY:
${MOBILE_APP_PLAY_STORE_URL}

YOUR LOGIN DETAILS:
Username: [Username]
Password: [Password]

IMPORTANT: After your first login, please navigate to Security & Privacy and change your password to ensure the security of your account.

We encourage all our customers to embrace this convenient platform for easier access to our services and improved communication with us.

Thank you for your continued trust and for choosing Samdamte Water Services.

Committed to Serving You Better.`;

export function mobileAppPasswordAccountPart(accountNumber: string) {
  const digits = accountNumber.replace(/\D/g, "");
  const withoutLeadingZeros = digits.replace(/^0+/, "");
  if (!withoutLeadingZeros) throw new Error("The account number must contain a non-zero digit");
  return withoutLeadingZeros;
}

export function mobileAppInitialPassword(name: string, accountNumber: string) {
  const namePart = name.trim().replace(/\s+/g, "");
  const accountPart = mobileAppPasswordAccountPart(accountNumber);
  if (!namePart) throw new Error("A surname or organization name is required");
  return `${namePart}${accountPart}`;
}

export function renderMobileAppLaunchSms(username: string, password: string) {
  return MOBILE_APP_LAUNCH_SMS_TEMPLATE
    .replace("[Username]", username)
    .replace("[Password]", password);
}
