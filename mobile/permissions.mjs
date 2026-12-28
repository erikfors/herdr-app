import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

function launchGrants(argv) {
  if (/^(?:.*[\\/])?(?:pwsh|powershell)(?:\.exe)?$/i.test(argv[0]) || argv[0]?.startsWith("& '")) {
    const command = argv.at(-1).replace(/^& '[^']+powershell\.exe' .*?; & /i, "& ");
    const args = command.startsWith("& ''") ? command.replaceAll("''", "'") : command;
    argv = [...args.matchAll(/'((?:[^']|'')*)'|([^\s']+)/g)].map(m => m[1] ?? m[2]);
  }
  const grants = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") break;
    if (/^(?:-i|--interactive|-p|--prompt)$/.test(arg)) {
      i++;
      continue;
    }
    if (/^--(?:allow-all(?:-tools)?|allow-tool|yolo|assisted-approval)(?:=|$)/.test(arg)) {
      grants.push(arg);
      if (arg === "--allow-tool") grants.push(argv[++i]);
    }
  }
  return grants;
}

export async function savedPermissions(home) {
  const config = await readFile(join(home, "permissions-config.json"), "utf8").then(JSON.parse, error => {
    if (error.code === "ENOENT") return {};
    throw error;
  });
  if (!config || typeof config !== "object" || Array.isArray(config)) throw Error("Invalid permission settings.");
  const rules = JSON.stringify(config);
  if (rules === "{}" || rules === '{"locations":{}}') return null;
  return createHash("sha256").update(rules).digest("hex");
}

export function providerPermissions(events, footer, argv, saved, previous) {
  const resume = events.findLastIndex(e => !e.agentId && e.type === "session.resume");
  const change = events.findLast((e, i) => i > resume && !e.agentId && e.type === "session.permissions_changed");
  const data = change?.data;
  const legacy = { on: "allow-all", auto: "assisted", off: "manual" }[data?.allowAllPermissionMode];
  const visible = footer?.match(/· (Manual Approval|Allow All|Assisted Approval|Assisted Permissions) · /)?.[1];
  const shown = { "Manual Approval": "manual", "Allow All": "allow-all",
    "Assisted Approval": "assisted", "Assisted Permissions": "assisted" }[visible];
  const mode = data?.mode ?? legacy ?? (data?.allowAllPermissions === true ? "allow-all" : undefined);
  if ((data?.allowAllPermissionMode !== undefined && (!legacy || legacy !== mode)) ||
      (change && !mode && !shown) || (shown && mode && shown !== mode) ||
      (typeof data?.allowAllPermissions === "boolean" && data.allowAllPermissions !== ((mode ?? shown) === "allow-all")))
    return { mode: "unknown" };
  const resumed = events[resume]?.id;
  const working = /\bctrl\+c interrupt\b/.test(footer) && previous?.resumed === resumed;
  const current = shown ?? mode ?? (working ? previous?.providerMode : undefined);
  if (!["manual", "allow-all", "assisted"].includes(current)) return { mode: "unknown" };
  const launch = launchGrants(argv);
  const grant = events.findLast(e => !e.agentId && e.type === "permission.completed" &&
    ["approved-for-session", "approved-for-location"].includes(e.data.result?.kind));
  return {
    providerMode: current, resumed,
    mode: current === "manual" && !launch.length && !grant && !saved ? "manual" : "broad",
    scope: createHash("sha256").update(JSON.stringify([current, resumed, change?.id, grant?.id, launch, saved])).digest("hex"),
  };
}

export function sameScope(a, b) {
  return !!a?.scope && a.mode === b?.mode && a.scope === b.scope;
}

export async function confirmOnDesktop(workspace, target) {
  const prompt = `Allow mobile messages to this preapproved Copilot session?\n\n` +
    `${workspace.name} / ${target.title}\n${target.address}   ${target.session}\n\n` +
    "This agent may run commands without asking. The workspace lead's restrictions do not apply. " +
    "This allows messages for this permission scope until the PC service stops. It changes no tool permissions.";
  const script = `Add-Type -AssemblyName PresentationFramework
    [System.Windows.MessageBox]::Show($env:HERDR_CONFIRM, 'Herdr Mobile', 'YesNo', 'Warning', 'No').ToString()`;
  const { stdout } = await run("pwsh.exe", ["-NoProfile", "-NonInteractive", "-Command", script],
    { env: { ...process.env, HERDR_CONFIRM: prompt }, windowsHide: true, timeout: 120000 });
  return stdout.trim() === "Yes";
}
