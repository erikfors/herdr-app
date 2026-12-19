import { createNativeLaunchProfileService } from "./profile-service.js";
import { createChatProfileBinding } from "./chat-profile-binding.js";
import { configureChatLauncher, hasLaunchProfileAdapter, verifyNativeProfileLaunch } from "./chat-launcher.js";
import { configureChatTitles } from "./chat-titles.js";
import { configureWorkspaceTerminals } from "./workspace-terminal.js";
import { lastPick } from "./shared-state.js";

export function initializeNativeChatLauncher() {
  if (hasLaunchProfileAdapter()) return;
  const binding = createChatProfileBinding(createNativeLaunchProfileService({
    verifyNativeCreation: verifyNativeProfileLaunch,
  }), { lastPick });
  configureChatLauncher(binding, { settingsBinding: binding, nativeDispatch: true });
  configureChatTitles(true);
  configureWorkspaceTerminals(true);
}
