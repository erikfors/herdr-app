export const deepFreeze = value => {
  if (value && typeof value === "object") {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
};

export const hasPresetFlag = (argv, names) => argv.slice(1).some(arg => names.some(name =>
  arg === name || arg.startsWith(name + "=")));

export const hasConnectionPreset = argv => hasPresetFlag(argv, [
  "--config-dir", "--plugin-dir", "--additional-mcp-config",
  "--enable-mcp-server", "--disable-mcp-server", "--disable-builtin-mcps",
]);

export function pstackLoader(argv, { allowMode = false } = {}) {
  if (argv.length !== 6 || !/^(?:pwsh|powershell)(?:\.exe)?$/i.test(argv[0].split(/[\\/]/).at(-1)) ||
      argv[1] !== "-NoLogo" || argv[2] !== "-NoProfile" || argv[3] !== "-NoExit" || argv[4] !== "-Command")
    return null;
  const line = argv[5];
  if (typeof line !== "string" || /[\r\n\u2018-\u201b]/.test(line)) return null;
  const [home, budget, skills, session, command, extra] = line.split("; ");
  if (!command || extra !== undefined || !/^\$env:COPILOT_HOME = '[a-z]:\\[^']+'$/i.test(home) ||
      !/^\$env:SKILL_CHAR_BUDGET = '\d+'$/.test(budget) ||
      skills !== "Remove-Item Env:\\COPILOT_SKILLS_DIRS -ErrorAction SilentlyContinue" ||
      session !== "Remove-Item Env:\\COPILOT_AGENT_SESSION_ID -ErrorAction SilentlyContinue") return null;
  const paths = /^& '([a-z]:\\[^']+\\node\.exe)' '([a-z]:\\[^']+\\node_modules\\@github\\copilot\\npm-loader\.js)' /i.exec(command);
  if (!paths) return null;
  const args = command.slice(paths[0].length);
  if (!/^--no-auto-update --agent [\w.-]+ --model [\w.-]+ --reasoning-effort \w+ --add-dir '[a-z]:\\[^']+'$/i
    .test(allowMode ? args.replace(/ --mode (?:autopilot|interactive)$/, "") : args)) return null;
  return { node: paths[1], loader: paths[2] };
}

export const formatProfileError = result =>
  `${result.field ? `${result.field}: ` : ""}${result.message}${result.remedy ? ` ${result.remedy}` : ""}`;
