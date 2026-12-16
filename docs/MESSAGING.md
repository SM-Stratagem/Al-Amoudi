# Messages and one-time codes

Email does not reach this business's staff. So sign-in codes, password-reset codes, phone checks and
ordinary notifications go out another way:

1. **App notifications.** These go to a phone or computer where the person opened or installed the app
   and allowed notifications. They are free.
2. **WhatsApp.** These go through Meta's WhatsApp Cloud API or through Twilio.
3. **SMS.** These go through Twilio.

All of it is set up by the platform administrator in **/admin → Messages**. Codes try the ways in the
order set there. If one way is not ready, has nowhere to send, or fails, the next one is tried.

## Start with test mode

Switch **test mode** on in /admin → Messages before you have any account. While it is on:

- nothing is sent to anyone;
- every message is written to the message log on the same page, with the code showing;
- every way in the order counts as ready, so you can walk the whole sign-in or reset flow.

Switch it off before people rely on it. While it is on, a person who asks for a code does not get one.

## App notifications

1. In /admin → Messages, press **Make keys**. Do this once. New keys later stop notifications on every
   device, and each person has to switch them on again.
2. Fill in **App notifications: contact** with a `mailto:` address or an `https:` link. The push services
   (Google, Apple, Mozilla, Microsoft) use it if they need to reach you.
3. Each person switches notifications on from their account page ("Notifications on this device").
   On an iPhone or iPad the app must first be added to the home screen (Share → Add to Home Screen)
   and opened from there. iOS 16.4 or later is needed.

Every notification the app already makes (a task assigned, leave decided, a visa running out) also
goes to the person's devices once they have switched notifications on.

## Connecting WhatsApp and SMS

### WhatsApp through Meta (WhatsApp Cloud API)

You need:

- **A WhatsApp Business account** in Meta Business Manager, with a phone number added to it. That number
  cannot be in use in the ordinary WhatsApp app at the same time.
- **The phone number ID.** Find it in WhatsApp Manager → API setup. It is a long number, not the phone
  number itself.
- **A permanent access token.** Make a *system user* in Business settings, give it the app and the
  WhatsApp account, and generate a token with `whatsapp_business_messaging` (and
  `whatsapp_business_management`) that never expires. Tokens from the API setup page last 24 hours only.
- **An approved Authentication template** for codes. Choose the *Authentication* category with a
  *Copy code* button. Its name goes in **Meta: code template**. The code is sent as the body variable
  and as the button's parameter.
- **A message template** (optional), for messages that are not codes, such as a set-up link. This is a
  *Utility* template whose body is just `{{1}}`. Its name goes in **Meta: message template**. Without it,
  such messages skip WhatsApp and go by the next way in the order.
- **The template language**, such as `en` or `en_US`, exactly as the templates were approved.

A business may only start a WhatsApp conversation with an approved template. Free text works only in
the 24 hours after the person last wrote to the business, and a code or a set-up link never comes then.

### WhatsApp and SMS through Twilio

You need:

- **The account SID** (starts with `AC`) and **auth token**, from the Twilio console. Both are shared by
  WhatsApp and SMS.
- **For SMS: a sender.** This is a Twilio number such as `+14155550123`, or an alphanumeric sender ID
  such as `ALAMOUDI`. **In the UAE a sender ID must be registered with the operators first**, through
  Twilio, which takes a few weeks. SMS from an unregistered sender ID or an international number is
  often blocked.
- **For WhatsApp: a WhatsApp sender.** This is a number registered as a WhatsApp sender in Twilio.
  It goes in **Twilio: WhatsApp from**.
- **For WhatsApp: approved content templates.** Use an authentication template for codes, with the code as
  variable `1`. Put its Content SID (`HX…`) in **Twilio: code template SID**. Optionally, add a template
  with one variable for other messages, in **Twilio: message template SID**.

### Checking it works

1. Switch test mode off.
2. In **Send a test**, enter your own phone number and choose WhatsApp or SMS.
3. The result shows at once, and the message log shows each try. If a try failed, the log shows the
   provider's reason, such as a template that is not approved or a sender that is blocked.

Tokens are encrypted at rest with `PF_SECRET_KEY`. If that key changes, saved tokens cannot be read.
The Messages page then says so, and they must be saved again.

## For developers

- `server/webpush.ts`: VAPID keys and Web Push encryption (RFC 8291, RFC 8292), using `node:crypto` only.
- `server/messaging.ts`: `channels`, `sendCode`, `sendText`, `notifyUser`, `pushPending`, `pushToUser`.
- `server/otp.ts`: `issueCode`, `checkCode`.
- Routes are in `server/modules/messaging.ts`. Settings are in the `messaging` group of
  `server/settings-defaults.ts`. Only `platform.admin` can change them.
- `message_log` never holds a code, except as `preview` on test-mode rows. Numbers are masked.
  `otp_codes` holds only an HMAC of each code.
