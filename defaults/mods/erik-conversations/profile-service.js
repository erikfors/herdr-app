import { spaces, machines, panes, knownAgents, exec } from "herdr";
import { workspaceLaunchFolder } from "./workspace-actions.js";
import { createLaunchProfileHost } from "./launch-profile-host.js";
import { createLaunchProfileService } from "./launch-profiles.js";

// Storage supplies the one state reader here in #33; no store is opened by #35.
export function createNativeLaunchProfileService({ readState } = {}) {
  return createLaunchProfileService(createLaunchProfileHost({
    spaces, machines, panes, knownAgents, exec, workspaceLaunchFolder, readState,
  }));
}

const service = createNativeLaunchProfileService();
export const describeLaunchProfile = request => service.describeLaunchProfile(request);
export const prepareProfileLaunch = request => service.prepareProfileLaunch(request);
