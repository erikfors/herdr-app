import { shared, setShared } from "herdr";
import { createNativeLaunchProfileService } from "./profile-service.js";
import { createChatProfileBinding } from "./chat-profile-binding.js";
import { configureChatLauncher, hasLaunchProfileAdapter, verifyNativeProfileLaunch } from "./chat-launcher.js";
import { configureChatTitles } from "./chat-titles.js";
import { configureWorkspaceTerminals } from "./workspace-terminal.js";

// The model and reasoning each agent last started a chat with, across projects.
const lastPickKey = "erik-conversations.last-model.v1";
const valid = pick => typeof pick?.model?.id === "string" &&
  (pick.model.provider === null || typeof pick.model.provider === "string") &&
  (pick.reasoning === null || typeof pick.reasoning === "string");
export const lastPick = {
  read(preset) {
    const pick = shared(lastPickKey)?.[preset];
    return valid(pick) ? pick : null;
  },
  write(preset, pick) {
    const all = shared(lastPickKey);
    setShared(lastPickKey, { ...(all && typeof all === "object" && !Array.isArray(all) ? all : {}),
      [preset]: { model: { id: pick.model.id, provider: pick.model.provider ?? null }, reasoning: pick.reasoning ?? null } });
  },
};

export function initializeNativeChatLauncher() {
  if (hasLaunchProfileAdapter()) return;
  const binding = createChatProfileBinding(createNativeLaunchProfileService({
    verifyNativeCreation: verifyNativeProfileLaunch,
  }), { lastPick });
  configureChatLauncher(binding, { settingsBinding: binding, nativeDispatch: true });
  configureChatTitles(true);
  configureWorkspaceTerminals(true);
}
