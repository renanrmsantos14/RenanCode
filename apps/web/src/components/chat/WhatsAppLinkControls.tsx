import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  WHATSAPP_GROUP_NAME_MAX_LENGTH,
  WhatsAppInboxError,
  type ThreadWhatsAppLink,
  type WhatsAppInboxAccount,
  type WhatsAppInboxContact,
  type WhatsAppParticipant,
} from "@t3tools/contracts/whatsappLink";
import { msg, useGT, useMessages } from "gt-react";
import { MessageCircleIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";

import { serverEnvironment } from "~/state/server";
import { environmentThreadDetails } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { DialogWindow } from "../DialogWindow";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { whatsAppLinkDialog } from "./whatsappLinkState";

const NO_THREAD = Atom.make(null);

function useThreadWhatsAppLink(threadRef: ScopedThreadRef | null): ThreadWhatsAppLink | null {
  return useAtomValue(
    threadRef === null ? NO_THREAD : environmentThreadDetails.quietThreadAtom(threadRef),
    (thread) => thread?.projection.thread.whatsappLink ?? null,
  );
}

export function WhatsAppLinkDialogHost() {
  const request = useAtomValue(whatsAppLinkDialog.atom);
  if (request === null) return null;
  const close = () => whatsAppLinkDialog.close(request);
  return (
    <DialogWindow key={request.id} onWindowClosed={close}>
      <WhatsAppLinkDialog threadRef={request.threadRef} onClose={close} />
    </DialogWindow>
  );
}

const INBOX_REASON_MESSAGES = {
  inbox_closed: msg("WhatsApp Inbox is not open on this machine."),
  account_unknown: msg("This WhatsApp account no longer exists in WhatsApp Inbox."),
  account_disconnected: msg("This WhatsApp account is disconnected in WhatsApp Inbox."),
  already_linked: msg("This thread is already linked to a WhatsApp group."),
  no_link: msg("This thread is not linked to a WhatsApp group."),
  thread_unavailable: msg("This thread cannot be linked to WhatsApp."),
  request_failed: msg("WhatsApp Inbox did not complete the request."),
} as const;

function foldText(text: string) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

const MAX_VISIBLE_CONTACTS = 200;

type AccountsState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly accounts: ReadonlyArray<WhatsAppInboxAccount> }
  | { readonly status: "closed" }
  | { readonly status: "failed"; readonly message: string };

const isWhatsAppInboxError = Schema.is(WhatsAppInboxError);

type LoadedContacts =
  | {
      readonly status: "ready";
      readonly accountId: string;
      readonly contacts: ReadonlyArray<WhatsAppInboxContact>;
    }
  | { readonly status: "failed"; readonly accountId: string; readonly message: string };

type ContactsState = { readonly status: "idle" } | { readonly status: "loading" } | LoadedContacts;

function WhatsAppLinkDialog({
  threadRef,
  onClose,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const threadTitle = useAtomValue(
    environmentThreadDetails.quietThreadAtom(threadRef),
    (thread) => thread?.projection.thread.title ?? "",
  );
  const listAccounts = useAtomCommand(serverEnvironment.listWhatsAppAccounts, {
    reportFailure: false,
  });
  const listContacts = useAtomCommand(serverEnvironment.listWhatsAppContacts, {
    reportFailure: false,
  });
  const linkWhatsApp = useAtomCommand(serverEnvironment.linkWhatsApp, { reportFailure: false });
  const canLink = useAtomValue(
    serverEnvironment.linkWhatsApp.permissionAtom(threadRef.environmentId),
  );

  const [accounts, setAccounts] = useState<AccountsState>({ status: "loading" });
  const [accountId, setAccountId] = useState<string | null>(null);
  const [loadedContacts, setContacts] = useState<LoadedContacts | null>(null);
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<ReadonlyArray<WhatsAppParticipant>>([]);
  // Null until the owner edits it, so a title that loads after the dialog opens still fills it.
  const [editedGroupName, setGroupName] = useState<string | null>(null);
  const groupName = editedGroupName ?? threadTitle.slice(0, WHATSAPP_GROUP_NAME_MAX_LENGTH);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const describeFailure = (cause: unknown, fallback: string) => {
    if (isWhatsAppInboxError(cause)) {
      const base = m(INBOX_REASON_MESSAGES[cause.reason]);
      return cause.detail === undefined ? base : `${base} ${cause.detail}`;
    }
    return cause instanceof Error ? cause.message : fallback;
  };

  const contacts: ContactsState =
    accountId === null
      ? { status: "idle" }
      : loadedContacts?.accountId === accountId
        ? loadedContacts
        : { status: "loading" };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks WhatsApp Inbox (an external app on the server's machine) for its accounts when the dialog opens
  useEffect(() => {
    let cancelled = false;
    void listAccounts({ environmentId: threadRef.environmentId, input: {} }).then((result) => {
      if (cancelled) return;
      if (result._tag === "Success") {
        const list = result.value.accounts;
        setAccounts({ status: "ready", accounts: list });
        setAccountId((current) => current ?? list.find((account) => account.connected)?.id ?? null);
        return;
      }
      if (isAtomCommandInterrupted(result)) return;
      const failure = squashAtomCommandFailure(result);
      if (isWhatsAppInboxError(failure) && failure.reason === "inbox_closed") {
        setAccounts({ status: "closed" });
        return;
      }
      setAccounts({
        status: "failed",
        message: describeFailure(failure, gt`Could not reach WhatsApp Inbox.`),
      });
    });
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the command handles and gt change each render
  }, [threadRef.environmentId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the chosen account's contacts from WhatsApp Inbox whenever the account changes
  useEffect(() => {
    if (accountId === null) return;
    let cancelled = false;
    void listContacts({ environmentId: threadRef.environmentId, input: { accountId } }).then(
      (result) => {
        if (cancelled) return;
        if (result._tag === "Success") {
          setContacts({ status: "ready", accountId, contacts: result.value.contacts });
          return;
        }
        if (isAtomCommandInterrupted(result)) return;
        setContacts({
          status: "failed",
          accountId,
          message: describeFailure(
            squashAtomCommandFailure(result),
            gt`Could not load the contacts.`,
          ),
        });
      },
    );
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the command handles and gt change each render
  }, [accountId, threadRef.environmentId]);

  const connectedAccounts =
    accounts.status === "ready" ? accounts.accounts.filter((account) => account.connected) : [];
  const unavailable =
    accounts.status === "closed" || (accounts.status === "ready" && connectedAccounts.length === 0);
  const selectedJids = new Set(selected.map((participant) => participant.jid));
  const trimmedName = groupName.trim();
  const canCreate =
    canLink &&
    !creating &&
    accountId !== null &&
    selected.length > 0 &&
    trimmedName.length > 0 &&
    trimmedName.length <= WHATSAPP_GROUP_NAME_MAX_LENGTH;

  const visibleContacts = (() => {
    if (contacts.status !== "ready") return [];
    const query = foldText(search.trim());
    const matches =
      query === ""
        ? contacts.contacts
        : contacts.contacts.filter(
            (contact) =>
              foldText(contact.name).includes(query) || foldText(contact.phone).includes(query),
          );
    return matches.slice(0, MAX_VISIBLE_CONTACTS);
  })();

  const toggle = (contact: WhatsAppInboxContact, checked: boolean) => {
    setSelected((current) =>
      checked
        ? current.some((participant) => participant.jid === contact.jid)
          ? current
          : [
              ...current,
              { jid: contact.jid, name: contact.name.trim() || contact.phone || contact.jid },
            ]
        : current.filter((participant) => participant.jid !== contact.jid),
    );
  };

  const create = async () => {
    if (accountId === null) return;
    setCreating(true);
    setError(null);
    const result = await linkWhatsApp({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        accountId,
        groupName: trimmedName,
        participants: selected,
      },
    });
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: gt`WhatsApp group created`,
        description: result.value.link.groupName,
      });
      onClose();
      return;
    }
    setCreating(false);
    if (isAtomCommandInterrupted(result)) return;
    setError(describeFailure(squashAtomCommandFailure(result), gt`Could not create the group.`));
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !creating) onClose();
      }}
    >
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{gt`Ask via WhatsApp`}</DialogTitle>
          <DialogDescription>
            {gt`Creates a WhatsApp group for this thread. The agent asks its questions there and the answers come back into the thread.`}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {accounts.status === "loading" ? (
            <div className="flex items-center gap-2 text-muted-foreground text-sm">
              <Spinner className="size-3.5" />
              {gt`Reaching WhatsApp Inbox...`}
            </div>
          ) : unavailable ? (
            <div role="status" className="flex flex-col gap-1 text-sm">
              <span>
                {accounts.status === "closed"
                  ? gt`WhatsApp Inbox is not open on this machine.`
                  : gt`No WhatsApp account is connected.`}
              </span>
              <span className="text-muted-foreground text-xs">
                {gt`Open WhatsApp Inbox on this machine and connect an account, then try again.`}
              </span>
            </div>
          ) : accounts.status === "failed" ? (
            <p role="alert" className="text-destructive text-xs">
              {accounts.message}
            </p>
          ) : (
            <div className="flex flex-col gap-3">
              <label className="flex flex-col gap-1 text-sm">
                <span>{gt`Account`}</span>
                <Select
                  value={accountId}
                  onValueChange={(value) => {
                    if (value === null) return;
                    setAccountId(value);
                    setSelected([]);
                  }}
                  disabled={creating}
                >
                  <SelectTrigger aria-label={gt`WhatsApp account`}>
                    <SelectValue>
                      {(value: string | null) =>
                        accounts.status === "ready"
                          ? (accounts.accounts.find((account) => account.id === value)?.name ??
                            gt`Choose an account`)
                          : ""
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {accounts.status === "ready"
                      ? accounts.accounts.map((account) => (
                          <SelectItem
                            key={account.id}
                            value={account.id}
                            disabled={!account.connected}
                          >
                            {account.connected
                              ? account.name
                              : gt`${{ name: account.name }} · disconnected`}
                          </SelectItem>
                        ))
                      : null}
                  </SelectPopup>
                </Select>
              </label>
              <label className="flex flex-col gap-1 text-sm">
                <span>{gt`Group name`}</span>
                <Input
                  value={groupName}
                  maxLength={WHATSAPP_GROUP_NAME_MAX_LENGTH}
                  disabled={creating}
                  onChange={(event) => setGroupName(event.target.value)}
                />
              </label>
              <div className="flex flex-col gap-1.5 text-sm">
                <span>{gt`Participants`}</span>
                {selected.length > 0 ? (
                  <ul className="flex flex-wrap gap-1" aria-label={gt`Selected participants`}>
                    {selected.map((participant) => (
                      <li key={participant.jid}>
                        <Badge variant="secondary" size="control">
                          <span className="max-w-40 truncate">{participant.name}</span>
                          <button
                            type="button"
                            className="-me-0.5 inline-flex cursor-pointer items-center rounded-sm"
                            aria-label={gt`Remove ${{ name: participant.name }}`}
                            disabled={creating}
                            onClick={() =>
                              setSelected((current) =>
                                current.filter((item) => item.jid !== participant.jid),
                              )
                            }
                          >
                            <XIcon />
                          </button>
                        </Badge>
                      </li>
                    ))}
                  </ul>
                ) : null}
                <Input
                  type="search"
                  value={search}
                  aria-label={gt`Search contacts`}
                  placeholder={gt`Search by name or number`}
                  onChange={(event) => setSearch(event.target.value)}
                />
                <div className="max-h-56 overflow-y-auto rounded-md border">
                  {contacts.status === "loading" ? (
                    <div className="flex items-center gap-2 p-3 text-muted-foreground text-xs">
                      <Spinner className="size-3.5" />
                      {gt`Loading contacts...`}
                    </div>
                  ) : contacts.status === "failed" ? (
                    <p role="alert" className="p-3 text-destructive text-xs">
                      {contacts.message}
                    </p>
                  ) : visibleContacts.length === 0 ? (
                    <p className="p-3 text-muted-foreground text-xs">{gt`No contacts found.`}</p>
                  ) : (
                    visibleContacts.map((contact) => (
                      <label
                        key={contact.jid}
                        className="flex cursor-pointer items-center gap-2 px-2.5 py-1.5 text-sm not-last:border-b has-disabled:cursor-not-allowed has-disabled:opacity-64"
                      >
                        <Checkbox
                          checked={selectedJids.has(contact.jid)}
                          disabled={creating}
                          onCheckedChange={(checked) => toggle(contact, checked === true)}
                        />
                        <span className="min-w-0 flex-1 truncate">
                          {contact.name.trim() || contact.phone}
                        </span>
                        {contact.name.trim() && contact.phone ? (
                          <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
                            {contact.phone}
                          </span>
                        ) : null}
                      </label>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
          {error !== null ? (
            <p role="alert" className="mt-3 text-destructive text-xs">
              {error}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose} disabled={creating}>
            {gt`Cancel`}
          </Button>
          <Button size="sm" onClick={() => void create()} disabled={!canCreate || unavailable}>
            {creating ? gt`Creating...` : gt`Create group`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/** Header chip for a thread linked to a WhatsApp group, with its participants and the way to disconnect. */
export function WhatsAppLinkIndicator({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const link = useThreadWhatsAppLink(threadRef);
  const unlinkWhatsApp = useAtomCommand(serverEnvironment.unlinkWhatsApp, {
    label: "disconnect whatsapp group",
  });
  const canUnlink = useAtomValue(
    serverEnvironment.unlinkWhatsApp.permissionAtom(threadRef.environmentId),
  );
  const [disconnecting, setDisconnecting] = useState(false);
  if (link === null || !link.active) return null;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            size="xs"
            variant="ghost-muted"
            className="shrink-0"
            aria-label={gt`WhatsApp group ${{ group: link.groupName }}`}
          />
        }
      >
        <MessageCircleIcon aria-hidden className="size-3.5" />
        <span className="max-w-40 truncate">{gt`WhatsApp · ${{ group: link.groupName }}`}</span>
      </PopoverTrigger>
      <PopoverPopup align="end" width="md">
        <div className="flex flex-col gap-2 text-sm">
          <div className="font-medium">{link.groupName}</div>
          <div className="text-muted-foreground text-xs">{link.accountName}</div>
          <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto">
            {link.participants.map((participant) => (
              <li key={participant.jid} className="truncate">
                {participant.name}
              </li>
            ))}
          </ul>
          <Button
            size="sm"
            variant="outline"
            disabled={disconnecting || !canUnlink}
            onClick={async () => {
              setDisconnecting(true);
              await unlinkWhatsApp({
                environmentId: threadRef.environmentId,
                input: { threadId: threadRef.threadId },
              });
              setDisconnecting(false);
            }}
          >
            {gt`Disconnect`}
          </Button>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
