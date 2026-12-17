/** One way to send a one-time code by SMS or WhatsApp. MSG91 first; add another
 *  driver (Alibaba Cloud SMS) by adding a case to `sender()` — nothing else changes. */
export type Channel = "sms" | "whatsapp";

export interface OtpSender { send(channel: Channel, phone: string, code: string): Promise<void> }

const env = (k: string) => process.env[k] ?? "";

/** E.164 digits only, no "+", which is what MSG91 wants. */
const digits = (phone: string) => phone.replace(/\D/g, "");

const msg91: OtpSender = {
  async send(channel, phone, code) {
    const authkey = env("MSG91_AUTH_KEY");
    if (!authkey) throw new Error("MSG91_AUTH_KEY is not set");
    let res: Response;
    if (channel === "sms") {
      const q = new URLSearchParams({
        template_id: env("MSG91_SMS_TEMPLATE_ID"), mobile: digits(phone), otp: code, authkey,
      });
      res = await fetch(`https://control.msg91.com/api/v5/otp?${q}`, {
        method: "POST", headers: { "content-type": "application/json", authkey }, body: "{}",
      });
    } else {
      res = await fetch("https://control.msg91.com/api/v5/whatsapp/whatsapp-outbound-message/bulk/", {
        method: "POST", headers: { "content-type": "application/json", authkey },
        body: JSON.stringify({
          integrated_number: env("MSG91_WA_NUMBER"),
          content_type: "template",
          payload: {
            messaging_product: "whatsapp", type: "template",
            template: {
              name: env("MSG91_WA_TEMPLATE"), language: { code: env("MSG91_WA_LANG") || "en", policy: "deterministic" },
              namespace: env("MSG91_WA_NAMESPACE"),
              to_and_components: [{
                to: [digits(phone)],
                components: { body_1: { type: "text", value: code }, button_1: { subtype: "url", type: "text", value: code } },
              }],
            },
          },
        }),
      });
    }
    if (!res.ok) throw new Error(`MSG91 ${channel} send failed: ${res.status}`);
  },
};

/** Local and test use: the code goes to the server log, never over the network. */
const consoleSender: OtpSender = {
  async send(channel, phone, code) { console.log(`[otp] ${channel} to ${phone}: ${code}`); },
};

export function sender(): OtpSender {
  const which = env("PF_OTP_PROVIDER") || (process.env.NODE_ENV === "production" ? "msg91" : "console");
  if (which === "msg91") return msg91;
  if (which === "console") {
    if (process.env.NODE_ENV === "production") throw new Error("PF_OTP_PROVIDER=console is not allowed in production");
    return consoleSender;
  }
  throw new Error(`Unknown PF_OTP_PROVIDER: ${which}`);
}

/** Which channel the next code for a number should use. Single process, short-lived. */
const wanted = new Map<string, { channel: Channel; at: number }>();
export function wantChannel(phone: string, channel: Channel) { wanted.set(phone, { channel, at: Date.now() }); }
export function takeChannel(phone: string): Channel {
  const w = wanted.get(phone); wanted.delete(phone);
  return w && Date.now() - w.at < 60_000 ? w.channel : "sms";
}

/** Normalise to +digits; null if it cannot be a phone number. */
export function normalisePhone(raw: string): string | null {
  const d = raw.replace(/[\s()-]/g, "");
  return /^\+?[1-9]\d{7,14}$/.test(d) ? (d.startsWith("+") ? d : `+${d}`) : null;
}
