import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const src = readFileSync("src/lib/roomJoinHelper.ts", "utf8");

test("epilod://add friend deep links ask for confirmation before sending a request", () => {
  const friendBranchStart = src.indexOf("if (friendCode) {");
  assert.ok(friendBranchStart > 0, "friend deep-link branch must exist");
  const sendIdx = src.indexOf("sendFriendRequest({ code: friendCode })", friendBranchStart);
  const confirmIdx = src.indexOf("window.confirm(", friendBranchStart);
  assert.ok(sendIdx > 0, "friend request must still be sent after confirmation");
  assert.ok(confirmIdx > 0, "friend deep link must call window.confirm");
  assert.ok(
    confirmIdx < sendIdx,
    "confirmation must happen before sendFriendRequest is invoked",
  );
  const branchHead = src.slice(friendBranchStart, sendIdx);
  assert.ok(
    branchHead.includes("options?.requireConfirm"),
    "confirmation must be gated on requireConfirm so in-app pastes stay one-step",
  );
});

test("external deep-link dispatcher passes requireConfirm for every link kind", () => {
  assert.match(src, /applyDeepLinkInvite\(invite,\s*\{\s*requireConfirm:\s*true\s*\}\)/);
});
