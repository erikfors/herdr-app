import { View, div } from "gpui-kit";
import * as profiles from "../../defaults/mods/erik-conversations/profile-service.js";

for (const name of ["describeLaunchProfile", "prepareProfileLaunch", "saveLaunchDefaults",
  "setRememberLastSetup", "recordSuccessfulProfileLaunch"]) {
  if (typeof profiles[name] !== "function") throw Error("Profile operation import failed.");
}

export default class ProfileNativeCheck extends View {
  render() { return div(); }
}
