import { memo } from "react";
import { DirectMessagePeekToast } from "./DirectMessagePeekToast";
import { DiscordLinkPromptToast } from "./DiscordLinkPromptToast";
import { PartyInviteToast } from "./PartyInviteToast";
import { StreamRequestToast } from "./StreamRequestToast";
import { useI18n } from "../../i18n";

/**
 * Unified top-right notification stack (344px, 8px gap) uniting ephemeral
 * Watch Party invites, DM party invites, knocks, friend requests, and DMs.
 */
export const SocialToastStack = memo(function SocialToastStack() {
  const { dir } = useI18n();
  return (
    <div
      aria-live="polite"
      dir={dir}
      style={{ right: "calc(16px + var(--ep-right-dock-offset, 0px))" }}
      className="pointer-events-none fixed top-14 z-[139] flex flex-col items-end gap-2 w-[344px] max-w-[calc(100vw-24px)] transition-[right] duration-250 ease-out"
    >
      <PartyInviteToast />
      <StreamRequestToast />
      <DirectMessagePeekToast />
      <DiscordLinkPromptToast />
    </div>
  );
});
