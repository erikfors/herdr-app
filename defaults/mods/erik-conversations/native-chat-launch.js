import { createNativeLaunchProfileService } from "./profile-service.js";
import { createChatProfileBinding } from "./chat-profile-binding.js";
import { configureChatLauncher, hasLaunchProfileAdapter, verifyNativeProfileLaunch } from "./chat-launcher.js";

export function initializeNativeChatLauncher() {
  if (hasLaunchProfileAdapter()) return;
  const binding = createChatProfileBinding(createNativeLaunchProfileService({
    verifyNativeCreation: verifyNativeProfileLaunch,
  }));
  configureChatLauncher(binding, { settingsBinding: binding, nativeDispatch: true });
}
