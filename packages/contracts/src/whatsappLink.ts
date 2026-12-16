import * as Schema from "effect/Schema";

import { IsoDateTime, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * A thread linked to a WhatsApp group created through the WhatsApp Inbox app on the server's
 * machine. The agent writes to the group with `t3_whatsapp_send`, and the group's replies come
 * back into the thread. The Inbox token is read from its own file per call and never stored here.
 */
export const WHATSAPP_GROUP_NAME_MAX_LENGTH = 100;
export const WHATSAPP_MESSAGE_MAX_LENGTH = 4_000;

export const WhatsAppParticipant = Schema.Struct({
  jid: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
});
export type WhatsAppParticipant = typeof WhatsAppParticipant.Type;

export const ThreadWhatsAppLink = Schema.Struct({
  accountId: TrimmedNonEmptyString,
  accountName: Schema.String,
  groupJid: TrimmedNonEmptyString,
  groupName: TrimmedNonEmptyString,
  participants: Schema.Array(WhatsAppParticipant),
  linkedAt: IsoDateTime,
  /** False once the owner unlinks: the server stops listening and the agent can no longer send. */
  active: Schema.Boolean,
});
export type ThreadWhatsAppLink = typeof ThreadWhatsAppLink.Type;

export const WhatsAppInboxAccount = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: Schema.String,
  connected: Schema.Boolean,
});
export type WhatsAppInboxAccount = typeof WhatsAppInboxAccount.Type;

export const WhatsAppInboxContact = Schema.Struct({
  jid: TrimmedNonEmptyString,
  name: Schema.String,
  phone: Schema.String,
});
export type WhatsAppInboxContact = typeof WhatsAppInboxContact.Type;

export const WhatsAppListAccountsResult = Schema.Struct({
  accounts: Schema.Array(WhatsAppInboxAccount),
});
export type WhatsAppListAccountsResult = typeof WhatsAppListAccountsResult.Type;

export const WhatsAppListContactsInput = Schema.Struct({
  accountId: TrimmedNonEmptyString,
});
export type WhatsAppListContactsInput = typeof WhatsAppListContactsInput.Type;

export const WhatsAppListContactsResult = Schema.Struct({
  contacts: Schema.Array(WhatsAppInboxContact),
});
export type WhatsAppListContactsResult = typeof WhatsAppListContactsResult.Type;

export const WhatsAppLinkInput = Schema.Struct({
  threadId: ThreadId,
  accountId: TrimmedNonEmptyString,
  groupName: TrimmedNonEmptyString.check(Schema.isMaxLength(WHATSAPP_GROUP_NAME_MAX_LENGTH)),
  participants: Schema.Array(WhatsAppParticipant).check(Schema.isMinLength(1)),
});
export type WhatsAppLinkInput = typeof WhatsAppLinkInput.Type;

export const WhatsAppLinkResult = Schema.Struct({
  link: ThreadWhatsAppLink,
});
export type WhatsAppLinkResult = typeof WhatsAppLinkResult.Type;

export const WhatsAppUnlinkInput = Schema.Struct({
  threadId: ThreadId,
});
export type WhatsAppUnlinkInput = typeof WhatsAppUnlinkInput.Type;

const WHATSAPP_INBOX_MESSAGES = {
  inbox_closed: "WhatsApp Inbox is not open on this machine.",
  account_unknown: "This WhatsApp Inbox account no longer exists.",
  account_disconnected: "This WhatsApp account is disconnected in WhatsApp Inbox.",
  already_linked: "This thread is already linked to a WhatsApp group.",
  no_link: "This thread is not linked to a WhatsApp group.",
  thread_unavailable: "This thread cannot be linked to WhatsApp.",
  request_failed: "WhatsApp Inbox did not complete the request.",
} as const;

export class WhatsAppInboxError extends Schema.TaggedError<WhatsAppInboxError>()(
  "WhatsAppInboxError",
  {
    reason: Schema.Literals([
      "inbox_closed",
      "account_unknown",
      "account_disconnected",
      "already_linked",
      "no_link",
      "thread_unavailable",
      "request_failed",
    ]),
    /** What WhatsApp Inbox answered, when it explained a refusal. */
    detail: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    const message = WHATSAPP_INBOX_MESSAGES[this.reason];
    return this.detail === undefined ? message : `${message} ${this.detail}`;
  }
}
