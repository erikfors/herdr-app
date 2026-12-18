import { spaces, machines, panes, knownAgents, exec, shared, setShared } from "herdr";
import { workspaceLaunchFolder } from "./workspace-actions.js";
import { createLaunchProfileHost } from "./launch-profile-host.js";
import { createStoredLaunchProfileService } from "./stored-profile-service.js";

export function createNativeLaunchProfileService({ verifyNativeCreation } = {}) {
  return createStoredLaunchProfileService({ ...createLaunchProfileHost({
    spaces, machines, panes, knownAgents, exec, workspaceLaunchFolder,
  }), shared, setShared, verifyNativeCreation });
}

const service = createNativeLaunchProfileService();
export const describeLaunchProfile = request => service.describeLaunchProfile(request);
export const prepareProfileLaunch = request => service.prepareProfileLaunch(request);
export const saveLaunchDefaults = request => service.saveLaunchDefaults(request);
export const setRememberLastSetup = request => service.setRememberLastSetup(request);
export const recordSuccessfulProfileLaunch = request => service.recordSuccessfulProfileLaunch(request);
