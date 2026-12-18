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

export const formatProfileError = result =>
  `${result.field ? `${result.field}: ` : ""}${result.message}${result.remedy ? ` ${result.remedy}` : ""}`;
